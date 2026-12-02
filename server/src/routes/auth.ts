import { createHmac, randomInt } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

const piVerifySchema = z.object({ accessToken: z.string().trim().min(1).max(4096) });
const emailSchema = z.string().trim().email().max(254).transform((value) => value.toLowerCase());
const sendCodeSchema = z.object({ email: emailSchema });
const verifyCodeSchema = z.object({ email: emailSchema, code: z.string().regex(/^\d{6}$/) });
const piUserSchema = z.object({ uid: z.string().min(1).max(200), username: z.string().min(1).max(100) });

function codeDigest(secret: string, email: string, code: string): string {
  return createHmac('sha256', secret).update(`${email}:${code}`).digest('hex');
}

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.post('/v1/auth/verify', async (request, reply) => {
    const parsed = piVerifySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });

    let piResponse: Response;
    try {
      piResponse = await fetch(`${app.config.PI_PLATFORM_API_URL}/me`, {
        headers: { Authorization: `Bearer ${parsed.data.accessToken}` },
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      request.log.warn('Pi Platform API could not be reached during authentication');
      return reply.code(503).send({ error: 'pi_auth_unavailable' });
    }
    if (!piResponse.ok) return reply.code(401).send({ error: 'invalid_pi_access_token' });
    const piUserResult = piUserSchema.safeParse(await piResponse.json());
    if (!piUserResult.success) return reply.code(502).send({ error: 'invalid_pi_user_response' });
    const { uid, username } = piUserResult.data;

    const result = await app.db.query(
      `INSERT INTO accounts (pi_uid, username) VALUES ($1, $2)
       ON CONFLICT (pi_uid) DO UPDATE SET username = EXCLUDED.username, updated_at = now()
       RETURNING id, pi_uid, email, username, role, account_status`,
      [uid, username],
    );
    const account = result.rows[0];
    if (!account || account.account_status !== 'active') return reply.code(403).send({ error: 'account_disabled' });

    if (app.config.BOOTSTRAP_ADMIN_PI_UID === uid) {
      await app.db.query(`UPDATE accounts SET role = 'admin' WHERE id = $1`, [account.id]);
      await app.db.query(
        `INSERT INTO admin_memberships (account_id, status, approved_at)
         VALUES ($1, 'active', now()) ON CONFLICT (account_id) DO UPDATE SET status = 'active', approved_at = COALESCE(admin_memberships.approved_at, now())`,
        [account.id],
      );
      account.role = 'admin';
    }

    await app.services.audit.record({
      actorUid: uid,
      action: 'auth.login.pi',
      resourceType: 'account',
      resourceId: account.id,
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
    });
    const token = app.jwt.sign(
      { sub: account.id, username, role: account.role },
      { expiresIn: app.config.ACCESS_TOKEN_TTL_SECONDS },
    );
    return {
      token,
      tokenType: 'Bearer',
      expiresIn: app.config.ACCESS_TOKEN_TTL_SECONDS,
      user: { id: account.id, uid, email: account.email, username, role: account.role },
    };
  });

  app.post('/v1/auth/email/send-code', {
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    const parsed = sendCodeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    if (!app.db || !app.config.RESEND_API_KEY || !app.config.EMAIL_FROM) {
      return reply.code(503).send({ error: 'email_login_unavailable' });
    }
    const { email } = parsed.data;
    await app.db.query(`DELETE FROM email_login_codes WHERE created_at < now() - interval '24 hours'`);
    const recent = await app.db.query(
      `SELECT 1 FROM email_login_codes WHERE email = $1 AND created_at > now() - interval '60 seconds' LIMIT 1`,
      [email],
    );
    if (recent.rowCount) return reply.code(429).send({ error: 'code_recently_sent' });

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await app.db.query(
      `INSERT INTO email_login_codes (email, code_hash, expires_at)
       VALUES ($1, $2, now() + interval '5 minutes')`,
      [email, codeDigest(app.config.JWT_SECRET, email, code)],
    );
    let sent: Response;
    try {
      sent = await fetch(app.config.RESEND_API_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${app.config.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: app.config.EMAIL_FROM,
          to: [email],
          subject: 'Your LockA sign-in code',
          text: `Your LockA sign-in code is ${code}. It expires in 5 minutes. If you did not request this, ignore this email.`,
        }),
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      request.log.warn('Email delivery provider could not be reached');
      return reply.code(503).send({ error: 'email_delivery_unavailable' });
    }
    if (!sent.ok) {
      request.log.warn({ status: sent.status }, 'Email delivery provider rejected the sign-in message');
      return reply.code(503).send({ error: 'email_delivery_unavailable' });
    }
    return reply.code(202).send({ sent: true, expiresIn: 300 });
  });

  app.post('/v1/auth/email/verify-code', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    const parsed = verifyCodeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    const { email, code } = parsed.data;
    const dbClient = await app.db.connect();
    let account: { id: string; pi_uid: string | null; email: string; username: string | null; role: string; account_status: string } | undefined;
    try {
      await dbClient.query('BEGIN');
      const challenge = await dbClient.query(
        `SELECT id, code_hash, attempts FROM email_login_codes
         WHERE email = $1 AND purpose = 'login' AND account_id IS NULL AND consumed_at IS NULL AND expires_at > now()
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [email],
      );
      const row = challenge.rows[0];
      const actual = codeDigest(app.config.JWT_SECRET, email, code);
      if (!row || row.attempts >= 5 || actual !== row.code_hash) {
        if (row) await dbClient.query(`UPDATE email_login_codes SET attempts = LEAST(attempts + 1, 5) WHERE id = $1`, [row.id]);
        await dbClient.query('COMMIT');
        return reply.code(401).send({ error: 'invalid_or_expired_code' });
      }
      await dbClient.query('UPDATE email_login_codes SET consumed_at = now() WHERE id = $1', [row.id]);
      const result = await dbClient.query(
        `INSERT INTO accounts (email) VALUES ($1)
         ON CONFLICT (lower(email)) WHERE email IS NOT NULL DO UPDATE SET updated_at = now()
         RETURNING id, pi_uid, email, username, role, account_status`,
        [email],
      );
      account = result.rows[0];
      await dbClient.query('COMMIT');
    } catch (error) {
      await dbClient.query('ROLLBACK');
      throw error;
    } finally {
      dbClient.release();
    }
    if (!account || account.account_status !== 'active') return reply.code(403).send({ error: 'account_disabled' });
    const token = app.jwt.sign(
      { sub: account.id, username: account.username ?? undefined, role: account.role },
      { expiresIn: app.config.ACCESS_TOKEN_TTL_SECONDS },
    );
    await app.services.audit.record({ actorUid: typeof account.pi_uid === 'string' ? account.pi_uid : undefined, action: 'auth.login.email', resourceType: 'account', resourceId: String(account.id), ipAddress: request.ip, userAgent: request.headers['user-agent'] });
    return {
      token,
      tokenType: 'Bearer',
      expiresIn: app.config.ACCESS_TOKEN_TTL_SECONDS,
      user: { id: account.id, uid: account.pi_uid, email: account.email, username: account.username, role: account.role },
    };
  });

  app.post('/v1/auth/link/email/send-code', { preHandler: [app.authenticate], config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const parsed = sendCodeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    if (!app.db || !app.config.RESEND_API_KEY || !app.config.EMAIL_FROM) return reply.code(503).send({ error: 'email_login_unavailable' });
    const id = String(request.user.sub);
    const { email } = parsed.data;
    await app.db.query(`DELETE FROM email_login_codes WHERE created_at < now() - interval '24 hours'`);
    const existing = await app.db.query(`SELECT id FROM accounts WHERE lower(email) = $1 AND id <> $2`, [email, id]);
    if (existing.rowCount) return reply.code(409).send({ error: 'email_already_linked' });
    const recent = await app.db.query(`SELECT 1 FROM email_login_codes WHERE email = $1 AND account_id = $2 AND created_at > now() - interval '60 seconds' LIMIT 1`, [email, id]);
    if (recent.rowCount) return reply.code(429).send({ error: 'code_recently_sent' });
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await app.db.query(`INSERT INTO email_login_codes (email, code_hash, expires_at, account_id, purpose) VALUES ($1, $2, now() + interval '5 minutes', $3, 'email_link')`, [email, codeDigest(app.config.JWT_SECRET, email, code), id]);
    let sent: Response;
    try {
      sent = await fetch(app.config.RESEND_API_URL, { method: 'POST', headers: { Authorization: `Bearer ${app.config.RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: app.config.EMAIL_FROM, to: [email], subject: 'Confirm your LockA email', text: `Your LockA email confirmation code is ${code}. It expires in 5 minutes.` }), signal: AbortSignal.timeout(8_000) });
    } catch { return reply.code(503).send({ error: 'email_delivery_unavailable' }); }
    if (!sent.ok) return reply.code(503).send({ error: 'email_delivery_unavailable' });
    return reply.code(202).send({ sent: true, expiresIn: 300 });
  });

  app.post('/v1/auth/link/email/verify-code', { preHandler: [app.authenticate], config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const parsed = verifyCodeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    const id = String(request.user.sub);
    const { email, code } = parsed.data;
    const client = await app.db.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query(`SELECT id, code_hash, attempts FROM email_login_codes WHERE email = $1 AND account_id = $2 AND purpose = 'email_link' AND consumed_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [email, id]);
      const row = found.rows[0];
      if (!row || row.attempts >= 5 || codeDigest(app.config.JWT_SECRET, email, code) !== row.code_hash) {
        if (row) await client.query(`UPDATE email_login_codes SET attempts = LEAST(attempts + 1, 5) WHERE id = $1`, [row.id]);
        await client.query('COMMIT');
        return reply.code(401).send({ error: 'invalid_or_expired_code' });
      }
      await client.query(`UPDATE email_login_codes SET consumed_at = now() WHERE id = $1`, [row.id]);
      const changed = await client.query(`UPDATE accounts SET email = $2, updated_at = now() WHERE id = $1 AND (email IS NULL OR lower(email) = lower($2)) RETURNING id`, [id, email]);
      if (!changed.rowCount) {
        await client.query('ROLLBACK');
        return reply.code(409).send({ error: 'email_already_linked' });
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    return { linked: true };
  });

  app.post('/v1/auth/link/pi', { preHandler: [app.authenticate], config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const parsed = piVerifySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    let response: Response;
    try { response = await fetch(`${app.config.PI_PLATFORM_API_URL}/me`, { headers: { Authorization: `Bearer ${parsed.data.accessToken}` }, signal: AbortSignal.timeout(5_000) }); }
    catch { return reply.code(503).send({ error: 'pi_auth_unavailable' }); }
    if (!response.ok) return reply.code(401).send({ error: 'invalid_pi_access_token' });
    const parsedUser = piUserSchema.safeParse(await response.json());
    if (!parsedUser.success) return reply.code(502).send({ error: 'invalid_pi_user_response' });
    const id = String(request.user.sub);
    const alreadyLinked = await app.db.query(`SELECT id FROM accounts WHERE pi_uid = $1 AND id <> $2`, [parsedUser.data.uid, id]);
    if (alreadyLinked.rowCount) return reply.code(409).send({ error: 'pi_account_already_linked' });
    const changed = await app.db.query(`UPDATE accounts SET pi_uid = $2, username = $3, updated_at = now() WHERE id = $1 AND (pi_uid IS NULL OR pi_uid = $2) RETURNING id`, [id, parsedUser.data.uid, parsedUser.data.username]);
    if (!changed.rowCount) return reply.code(409).send({ error: 'account_already_has_different_pi_identity' });
    return { linked: true };
  });

  app.get('/v1/auth/me', { preHandler: [app.authenticate] }, async (request, reply) => {
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    const { rows } = await app.db.query(
      `SELECT a.id, a.pi_uid AS "piUid", a.email, a.username, a.full_name AS "fullName", a.role,
        COALESCE(p.status, 'none') AS "providerStatus",
        EXISTS (SELECT 1 FROM admin_memberships m WHERE m.account_id = a.id AND m.status = 'active') AS "isAdmin",
        (a.pi_uid = $2) AS "isInitialAdmin"
       FROM accounts a LEFT JOIN provider_applications p ON p.account_id = a.id
       WHERE a.id = $1 AND a.account_status = 'active'`,
      [request.user.sub, app.config.BOOTSTRAP_ADMIN_PI_UID ?? null],
    );
    if (!rows[0]) return reply.code(401).send({ error: 'unauthorized' });
    return { user: rows[0] };
  });
};
