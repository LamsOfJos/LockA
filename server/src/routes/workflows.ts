import { createHash, randomBytes } from 'node:crypto';
import { basename, extname } from 'node:path';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MalwareDetectedError } from '../services/security/virus-scanner.js';

const providerApplicationSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  institution: z.string().trim().min(2).max(200),
  profession: z.string().trim().min(2).max(160),
  licenseNumber: z.string().trim().max(100).optional(),
  country: z.string().trim().max(100).optional(),
});
const accessRequestSchema = z.object({
  discoveryToken: z.string().min(32).max(256),
  purpose: z.string().trim().min(5).max(500),
  categories: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  canWrite: z.boolean().default(false),
});
const recordSchema = z.object({
  patientAccountId: z.string().uuid().optional(),
  category: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  content: z.string().min(1).max(5_000_000),
  contentType: z.string().trim().min(1).max(120).default('text/plain'),
  amendmentReason: z.string().trim().max(500).optional(),
});
const reportFieldsSchema = z.object({
  patientAccountId: z.string().uuid().optional(),
  category: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  tags: z.array(z.string().trim().min(1).max(50)).min(1).max(20),
  testName: z.string().trim().max(160).optional(),
  result: z.string().trim().max(500).optional(),
  observedAt: z.string().date().optional(),
  notes: z.string().trim().max(2000).optional(),
});
const adminInviteSchema = z.object({ piUid: z.string().trim().min(1).max(200) });
const reviewSchema = z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(500).optional() });

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeFilename(value: string): string {
  return basename(value.replaceAll('\\', '/')).replace(/[\u0000-\u001f\u007f"<>:|?*]/g, '_').slice(0, 180) || 'medical-report';
}

function filenameForType(value: string, contentType: string): string {
  const extensions: Record<string, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' };
  const expected = extensions[contentType] || '';
  const cleaned = safeFilename(value);
  const extension = extname(cleaned).toLowerCase();
  const compatible = contentType === 'image/jpeg' && extension === '.jpeg';
  if (extension === expected || compatible) return cleaned;
  const stem = extension ? cleaned.slice(0, -extension.length) : cleaned;
  return `${stem || 'medical-report'}${expected}`;
}

function validFileSignature(contentType: string, bytes: Buffer): boolean {
  if (contentType === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (contentType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return false;
}

async function extractReportUpload(request: FastifyRequest) {
  const fields: Record<string, string> = {};
  let upload: { filename: string; contentType: string; bytes: Buffer } | undefined;
  for await (const part of request.parts()) {
    if (part.type === 'file') {
      if (upload) throw new Error('only_one_file_allowed');
      upload = { filename: filenameForType(part.filename, part.mimetype), contentType: part.mimetype, bytes: await part.toBuffer() };
    } else {
      fields[part.fieldname] = String(part.value ?? '');
    }
  }
  if (!upload) throw new Error('report_file_required');
  let tags: unknown;
  try { tags = JSON.parse(fields.tags || '[]'); } catch { throw new Error('invalid_tags'); }
  const parsed = reportFieldsSchema.safeParse({ ...fields, tags });
  if (!parsed.success) throw new Error('invalid_report_metadata');
  if (!['application/pdf', 'image/jpeg', 'image/png'].includes(upload.contentType) || !validFileSignature(upload.contentType, upload.bytes)) {
    throw new Error('unsupported_or_invalid_file');
  }
  if (upload.bytes.length === 0) throw new Error('report_file_empty');
  return { metadata: parsed.data, upload, tags: [...new Set(parsed.data.tags.map((tag) => tag.trim().toLowerCase()))] };
}

function accountId(request: FastifyRequest): string {
  return String(request.user.sub);
}

async function isAdmin(app: Parameters<FastifyPluginAsync>[0], id: string): Promise<boolean> {
  if (!app.db) return false;
  const result = await app.db.query(`SELECT 1 FROM admin_memberships WHERE account_id = $1 AND status = 'active'`, [id]);
  return Boolean(result.rowCount);
}

async function providerIsApproved(app: Parameters<FastifyPluginAsync>[0], id: string): Promise<boolean> {
  if (!app.db) return false;
  const result = await app.db.query(`SELECT 1 FROM provider_applications WHERE account_id = $1 AND status = 'approved'`, [id]);
  return Boolean(result.rowCount);
}

async function hasAccess(app: Parameters<FastifyPluginAsync>[0], patientId: string, providerId: string, category: string, write: boolean): Promise<boolean> {
  if (!app.db) return false;
  const result = await app.db.query(
    `SELECT 1 FROM patient_access_requests
     WHERE patient_account_id = $1 AND provider_account_id = $2 AND status = 'approved'
       AND expires_at > now() AND record_categories @> ARRAY[$3]::text[] AND ($4 = false OR can_write = true)
     LIMIT 1`,
    [patientId, providerId, category, write],
  );
  return Boolean(result.rowCount);
}

async function scanReport(app: Parameters<FastifyPluginAsync>[0], request: FastifyRequest, reply: FastifyReply, bytes: Buffer): Promise<boolean> {
  try {
    await app.services.virusScanner.scan(bytes);
    return true;
  } catch (error) {
    if (error instanceof MalwareDetectedError) {
      request.log.warn({ actorId: request.user.sub }, 'Rejected a report upload detected as malicious');
      reply.code(422).send({ error: 'malware_detected' });
      return false;
    }
    request.log.error({ err: error }, 'ClamAV scan failed; refusing report upload');
    reply.code(503).send({ error: 'virus_scanner_unavailable' });
    return false;
  }
}

export const workflowRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', async (_request, reply) => {
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
  });

  app.post('/v1/providers/applications', { preHandler: [app.authenticate] }, async (request, reply) => {
    const input = providerApplicationSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_request' });
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    const applicant = accountId(request);
    const prior = await app.db.query(`SELECT status FROM provider_applications WHERE account_id = $1`, [applicant]);
    if (prior.rows[0]?.status === 'approved') return reply.code(409).send({ error: 'provider_already_approved' });
    await app.db.query(
      `INSERT INTO provider_applications (account_id, full_name, institution, profession, license_number, country)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (account_id) DO UPDATE SET full_name = EXCLUDED.full_name, institution = EXCLUDED.institution,
         profession = EXCLUDED.profession, license_number = EXCLUDED.license_number, country = EXCLUDED.country,
         status = 'pending', review_note = NULL, reviewed_by = NULL, reviewed_at = NULL, updated_at = now()`,
      [applicant, input.data.fullName, input.data.institution, input.data.profession, input.data.licenseNumber ?? null, input.data.country ?? null],
    );
    await app.db.query(`UPDATE accounts SET full_name = $2, updated_at = now() WHERE id = $1`, [applicant, input.data.fullName]);
    return reply.code(201).send({ status: 'pending' });
  });

  app.get('/v1/providers/me', { preHandler: [app.authenticate] }, async (request, reply) => {
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    const result = await app.db.query(
      `SELECT id, full_name AS "fullName", institution, profession, license_number AS "licenseNumber", country,
        status, review_note AS "reviewNote", created_at AS "createdAt"
       FROM provider_applications WHERE account_id = $1`, [accountId(request)],
    );
    return { application: result.rows[0] ?? null };
  });

  app.get('/v1/admin/providers', { preHandler: [app.authenticate] }, async (request, reply) => {
    if (!await isAdmin(app, accountId(request))) return reply.code(403).send({ error: 'admin_required' });
    const result = await app.db!.query(
      `SELECT p.id, p.account_id AS "accountId", a.pi_uid AS "piUid", p.full_name AS "fullName",
        p.institution, p.profession, p.license_number AS "licenseNumber", p.country, p.status,
        p.created_at AS "createdAt", p.review_note AS "reviewNote"
       FROM provider_applications p JOIN accounts a ON a.id = p.account_id ORDER BY p.created_at DESC`,
    );
    return { applications: result.rows };
  });

  app.patch('/v1/admin/providers/:id', { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = reviewSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
    if (!await isAdmin(app, accountId(request))) return reply.code(403).send({ error: 'admin_required' });
    const { rows } = await app.db!.query(
      `UPDATE provider_applications SET status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now(), updated_at = now()
       WHERE id = $1 RETURNING account_id`,
      [(request.params as { id: string }).id, body.data.decision, body.data.note ?? null, accountId(request)],
    );
    if (!rows[0]) return reply.code(404).send({ error: 'application_not_found' });
    if (body.data.decision === 'approved') {
      await app.db!.query(`UPDATE accounts SET role = 'provider' WHERE id = $1`, [rows[0].account_id]);
    }
    await app.db!.query(
      `INSERT INTO user_notifications (account_id, kind, title, body, resource_id) VALUES ($1, 'provider_review', $2, $3, $4)`,
      [rows[0].account_id, body.data.decision === 'approved' ? 'Provider application approved' : 'Provider application reviewed', body.data.note || `Your provider application was ${body.data.decision}.`, (request.params as { id: string }).id],
    );
    return { status: body.data.decision };
  });

  app.post('/v1/admin/admins', { preHandler: [app.authenticate] }, async (request, reply) => {
    if (!await isAdmin(app, accountId(request))) return reply.code(403).send({ error: 'admin_required' });
    const input = adminInviteSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_request' });
    const { rows } = await app.db!.query(
      `INSERT INTO accounts (pi_uid) VALUES ($1) ON CONFLICT (pi_uid) DO UPDATE SET updated_at = now() RETURNING id`,
      [input.data.piUid],
    );
    const invite = await app.db!.query(
      `INSERT INTO admin_memberships (account_id, status, invited_by) VALUES ($1, 'pending', $2)
       ON CONFLICT (account_id) DO UPDATE SET status = 'pending', invited_by = EXCLUDED.invited_by, approved_by = NULL, approved_at = NULL
       WHERE admin_memberships.status = 'revoked' RETURNING account_id`,
      [rows[0].id, accountId(request)],
    );
    if (!invite.rowCount) return reply.code(409).send({ error: 'admin_invitation_already_exists' });
    await app.db!.query(
      `INSERT INTO user_notifications (account_id, kind, title, body) VALUES ($1, 'admin_invitation', 'LockA admin invitation', 'A LockA administrator invited this Pi account. The initial admin must approve the invitation.')`,
      [rows[0].id],
    );
    return reply.code(202).send({ status: 'pending_pi_address_confirmation' });
  });

  app.get('/v1/admin/admins', { preHandler: [app.authenticate] }, async (request, reply) => {
    if (!await isAdmin(app, accountId(request))) return reply.code(403).send({ error: 'admin_required' });
    const { rows } = await app.db!.query(
      `SELECT a.id, a.pi_uid AS "piUid", a.username, m.status, m.created_at AS "createdAt"
       FROM admin_memberships m JOIN accounts a ON a.id = m.account_id ORDER BY m.created_at DESC`,
    );
    return { admins: rows };
  });

  app.post('/v1/admin/admins/:id/approve', { preHandler: [app.authenticate] }, async (request, reply) => {
    const approverId = accountId(request);
    if (!await isAdmin(app, approverId)) return reply.code(403).send({ error: 'admin_required' });
    const id = (request.params as { id: string }).id;
    const approver = await app.db!.query(`SELECT pi_uid FROM accounts WHERE id = $1`, [approverId]);
    if (approver.rows[0]?.pi_uid !== app.config.BOOTSTRAP_ADMIN_PI_UID) return reply.code(403).send({ error: 'initial_admin_approval_required' });
    const changed = await app.db!.query(
      `UPDATE admin_memberships SET status = 'active', approved_by = $2, approved_at = now() WHERE account_id = $1 AND status = 'pending' RETURNING account_id`,
      [id, approverId],
    );
    if (!changed.rowCount) return reply.code(404).send({ error: 'pending_admin_not_found' });
    await app.db!.query(`UPDATE accounts SET role = 'admin' WHERE id = $1`, [id]);
    return { status: 'active' };
  });

  app.post('/v1/patient/discovery-token', { preHandler: [app.authenticate] }, async (request, reply) => {
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    const patientId = accountId(request);
    await app.db.query(`INSERT INTO patient_passports (patient_account_id) VALUES ($1) ON CONFLICT (patient_account_id) DO NOTHING`, [patientId]);
    await app.db.query(`DELETE FROM patient_discovery_tokens WHERE expires_at < now() - interval '1 day' OR revoked_at IS NOT NULL`);
    const token = randomBytes(32).toString('base64url');
    await app.db.query(`INSERT INTO patient_discovery_tokens (patient_account_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '5 minutes')`, [patientId, digest(token)]);
    return { token, expiresIn: 300, format: `locka:discover:${token}` };
  });

  app.post('/v1/access-requests', { preHandler: [app.authenticate], config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (request, reply) => {
    const input = accessRequestSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_request' });
    const providerId = accountId(request);
    if (!await providerIsApproved(app, providerId)) return reply.code(403).send({ error: 'approved_provider_required' });
    const { rows } = await app.db!.query(
      `SELECT patient_account_id FROM patient_discovery_tokens
       WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
      [digest(input.data.discoveryToken)],
    );
    const patientId = rows[0]?.patient_account_id;
    if (!patientId || patientId === providerId) return reply.code(404).send({ error: 'patient_code_invalid_or_expired' });
    const pending = await app.db!.query(`SELECT 1 FROM patient_access_requests WHERE patient_account_id = $1 AND provider_account_id = $2 AND status = 'pending' LIMIT 1`, [patientId, providerId]);
    if (pending.rowCount) return reply.code(409).send({ error: 'access_request_already_pending' });
    const inserted = await app.db!.query(
      `INSERT INTO patient_access_requests (patient_account_id, provider_account_id, purpose, record_categories, can_write, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '30 days') RETURNING id`,
      [patientId, providerId, input.data.purpose, input.data.categories, input.data.canWrite],
    );
    await app.db!.query(
      `INSERT INTO user_notifications (account_id, kind, title, body, resource_id)
       VALUES ($1, 'access_request', 'Provider access request', 'A healthcare provider is requesting access to selected record categories.', $2)`,
      [patientId, inserted.rows[0].id],
    );
    return reply.code(201).send({ id: inserted.rows[0].id, status: 'pending' });
  });

  app.get('/v1/access-requests', { preHandler: [app.authenticate] }, async (request, reply) => {
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    const id = accountId(request);
    const { rows } = await app.db.query(
      `SELECT r.id, r.patient_account_id AS "patientAccountId",
        r.provider_account_id AS "providerAccountId", provider.full_name AS "providerName", p.institution,
        r.purpose, r.record_categories AS categories, r.can_write AS "canWrite", r.status,
        r.expires_at AS "expiresAt", r.created_at AS "createdAt"
       FROM patient_access_requests r JOIN accounts patient ON patient.id = r.patient_account_id
       JOIN accounts provider ON provider.id = r.provider_account_id
       LEFT JOIN provider_applications p ON p.account_id = provider.id
       WHERE r.patient_account_id = $1 OR r.provider_account_id = $1 ORDER BY r.created_at DESC`, [id],
    );
    return { requests: rows };
  });

  app.patch('/v1/access-requests/:id', { preHandler: [app.authenticate] }, async (request, reply) => {
    const input = z.object({ decision: z.enum(['approved', 'rejected', 'revoked']) }).safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_request' });
    const patientId = accountId(request);
    const changed = await app.db!.query(
      `UPDATE patient_access_requests SET status = $3, decided_at = now()
       WHERE id = $1 AND patient_account_id = $2 AND
         (($3 IN ('approved', 'rejected') AND status = 'pending') OR ($3 = 'revoked' AND status = 'approved'))
       RETURNING provider_account_id`,
      [(request.params as { id: string }).id, patientId, input.data.decision],
    );
    if (!changed.rowCount) return reply.code(404).send({ error: 'access_request_not_found' });
    await app.db!.query(`INSERT INTO user_notifications (account_id, kind, title, body, resource_id) VALUES ($1, 'access_decision', 'Patient access decision', $2, $3)`, [changed.rows[0].provider_account_id, `A patient ${input.data.decision} your access request.`, (request.params as { id: string }).id]);
    return { status: input.data.decision };
  });

  app.get('/v1/records', { preHandler: [app.authenticate] }, async (request, reply) => {
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    const id = accountId(request);
    const { rows } = await app.db.query(
      `SELECT r.id, r.patient_account_id AS "patientAccountId", r.category, r.title, r.updated_at AS "updatedAt",
        v.version_number AS version, v.content_hash AS "contentHash", v.content_type AS "contentType", v.size_bytes AS "sizeBytes",
        v.metadata_object_key AS "metadataObjectKey"
       FROM medical_records r JOIN LATERAL (SELECT * FROM medical_record_versions WHERE record_id = r.id ORDER BY version_number DESC LIMIT 1) v ON true
       WHERE r.patient_account_id = $1 OR EXISTS (
         SELECT 1 FROM patient_access_requests a WHERE a.patient_account_id = r.patient_account_id
          AND a.provider_account_id = $1 AND a.status = 'approved' AND a.expires_at > now()
          AND a.record_categories @> ARRAY[r.category]::text[]
       ) ORDER BY r.updated_at DESC`, [id],
    );
    const records = await Promise.all(rows.map(async (row) => {
      if (!row.metadataObjectKey) return { ...row, filename: null, tags: [], result: null, testName: null, observedAt: null };
      const metadataObject = await app.services.vault.read(row.metadataObjectKey);
      const metadata = JSON.parse(metadataObject.bytes.toString('utf8')) as { title?: string; filename?: string; tags?: string[]; result?: string; testName?: string; observedAt?: string };
      return {
        ...row,
        title: metadata.title || row.title,
        filename: metadata.filename || null,
        tags: metadata.tags || [],
        result: metadata.result || null,
        testName: metadata.testName || null,
        observedAt: metadata.observedAt || null,
        metadataObjectKey: undefined,
      };
    }));
    return { records };
  });

  app.post('/v1/records', { preHandler: [app.authenticate] }, async (request, reply) => {
    const input = recordSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_request' });
    const authorId = accountId(request);
    const patientId = input.data.patientAccountId ?? authorId;
    if (patientId !== authorId && (!await providerIsApproved(app, authorId) || !await hasAccess(app, patientId, authorId, input.data.category, true))) {
      return reply.code(403).send({ error: 'write_consent_required' });
    }
    if (patientId === authorId && !await app.db!.query(`SELECT 1 FROM patient_passports WHERE patient_account_id = $1`, [patientId]).then((r) => Boolean(r.rowCount))) {
      await app.db!.query(`INSERT INTO patient_passports (patient_account_id) VALUES ($1) ON CONFLICT DO NOTHING`, [patientId]);
    }
    const record = await app.db!.query(
      `INSERT INTO medical_records (patient_account_id, category, title, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
      [patientId, input.data.category, input.data.title, authorId],
    );
    const recordId = record.rows[0].id as string;
    const stored = await app.services.vault.store({ passportId: patientId, recordId, contentType: input.data.contentType, bytes: Buffer.from(input.data.content, 'utf8') });
    await app.db!.query(
      `INSERT INTO medical_record_versions (record_id, version_number, object_key, content_hash, content_type, size_bytes, key_id, authored_by, amendment_reason)
       VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8)`,
      [recordId, stored.objectKey, stored.contentHash, stored.contentType, stored.sizeBytes, stored.keyId, authorId, input.data.amendmentReason ?? null],
    );
    await app.db!.query(`UPDATE medical_records SET updated_at = now() WHERE id = $1`, [recordId]);
    await app.services.audit.record({ actorUid: request.user.sub, action: 'record.created', resourceType: 'medical_record', resourceId: recordId, metadata: { category: input.data.category, patientId } });
    return reply.code(201).send({ id: recordId, version: 1 });
  });

  app.post('/v1/records/files', {
    preHandler: [app.authenticate],
    bodyLimit: 16 * 1024 * 1024,
    config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
  }, async (request, reply) => {
    let parsed: Awaited<ReturnType<typeof extractReportUpload>>;
    try { parsed = await extractReportUpload(request); }
    catch (error) {
      const status = typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 413 ? 413 : 400;
      const reason = error instanceof Error ? error.message : 'invalid_upload';
      return reply.code(status).send({ error: status === 413 ? 'file_too_large' : reason });
    }
    const authorId = accountId(request);
    const patientId = parsed.metadata.patientAccountId ?? authorId;
    if (patientId !== authorId && (!await providerIsApproved(app, authorId) || !await hasAccess(app, patientId, authorId, parsed.metadata.category, true))) {
      return reply.code(403).send({ error: 'write_consent_required' });
    }
    if (!await scanReport(app, request, reply, parsed.upload.bytes)) return reply;
    const metadata = {
      title: parsed.metadata.title,
      filename: parsed.upload.filename,
      tags: parsed.tags,
      testName: parsed.metadata.testName,
      result: parsed.metadata.result,
      observedAt: parsed.metadata.observedAt,
      notes: parsed.metadata.notes,
    };
    const created = await app.db!.query(
      `INSERT INTO medical_records (patient_account_id, category, title, created_by)
       VALUES ($1, $2, 'Medical report', $3) RETURNING id`,
      [patientId, parsed.metadata.category, authorId],
    );
    const recordId = created.rows[0].id as string;
    const stored = await app.services.vault.store({ passportId: patientId, recordId, contentType: parsed.upload.contentType, bytes: parsed.upload.bytes });
    const metadataObject = await app.services.vault.store({ passportId: patientId, recordId, contentType: 'application/json', bytes: Buffer.from(JSON.stringify(metadata), 'utf8') });
    await app.db!.query(
      `INSERT INTO medical_record_versions (record_id, version_number, object_key, content_hash, content_type, size_bytes, key_id,
        metadata_object_key, authored_by)
       VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8)`,
      [recordId, stored.objectKey, stored.contentHash, stored.contentType, stored.sizeBytes, stored.keyId, metadataObject.objectKey, authorId],
    );
    await app.services.audit.record({ actorUid: request.user.sub, action: 'record.file_uploaded', resourceType: 'medical_record', resourceId: recordId, metadata: { contentType: stored.contentType, sizeBytes: stored.sizeBytes, patientId } });
    if (patientId !== authorId) {
      await app.db!.query(`INSERT INTO user_notifications (account_id, kind, title, body, resource_id) VALUES ($1, 'record_file_uploaded', 'Medical report uploaded', 'An authorized healthcare provider uploaded a tagged medical report.', $2)`, [patientId, recordId]);
    }
    return reply.code(201).send({ id: recordId, version: 1, contentType: stored.contentType, sizeBytes: stored.sizeBytes, tags: parsed.tags });
  });

  app.post('/v1/records/:id/files', {
    preHandler: [app.authenticate],
    bodyLimit: 16 * 1024 * 1024,
    config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
  }, async (request, reply) => {
    let parsed: Awaited<ReturnType<typeof extractReportUpload>>;
    try { parsed = await extractReportUpload(request); }
    catch (error) {
      const status = typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 413 ? 413 : 400;
      const reason = error instanceof Error ? error.message : 'invalid_upload';
      return reply.code(status).send({ error: status === 413 ? 'file_too_large' : reason });
    }
    const authorId = accountId(request);
    const recordId = (request.params as { id: string }).id;
    const found = await app.db!.query(`SELECT patient_account_id, category FROM medical_records WHERE id = $1 AND status = 'active' FOR UPDATE`, [recordId]);
    const record = found.rows[0];
    if (!record) return reply.code(404).send({ error: 'record_not_found' });
    if (record.category !== parsed.metadata.category) return reply.code(400).send({ error: 'record_category_mismatch' });
    if (record.patient_account_id !== authorId && (!await providerIsApproved(app, authorId) || !await hasAccess(app, record.patient_account_id, authorId, record.category, true))) {
      return reply.code(403).send({ error: 'write_consent_required' });
    }
    if (!await scanReport(app, request, reply, parsed.upload.bytes)) return reply;
    const latest = await app.db!.query(`SELECT COALESCE(MAX(version_number), 0)::int AS version FROM medical_record_versions WHERE record_id = $1`, [recordId]);
    const version = Number(latest.rows[0].version) + 1;
    const metadata = {
      title: parsed.metadata.title,
      filename: parsed.upload.filename,
      tags: parsed.tags,
      testName: parsed.metadata.testName,
      result: parsed.metadata.result,
      observedAt: parsed.metadata.observedAt,
      notes: parsed.metadata.notes,
    };
    const stored = await app.services.vault.store({ passportId: record.patient_account_id, recordId, contentType: parsed.upload.contentType, bytes: parsed.upload.bytes });
    const metadataObject = await app.services.vault.store({ passportId: record.patient_account_id, recordId, contentType: 'application/json', bytes: Buffer.from(JSON.stringify(metadata), 'utf8') });
    await app.db!.query(
      `INSERT INTO medical_record_versions (record_id, version_number, object_key, content_hash, content_type, size_bytes, key_id,
        metadata_object_key, authored_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [recordId, version, stored.objectKey, stored.contentHash, stored.contentType, stored.sizeBytes, stored.keyId,
        metadataObject.objectKey, authorId],
    );
    await app.db!.query(`UPDATE medical_records SET title = 'Medical report', updated_at = now() WHERE id = $1`, [recordId]);
    await app.services.audit.record({ actorUid: request.user.sub, action: 'record.file_amended', resourceType: 'medical_record', resourceId: recordId, metadata: { version, contentType: stored.contentType, sizeBytes: stored.sizeBytes, patientId: record.patient_account_id } });
    if (record.patient_account_id !== authorId) {
      await app.db!.query(`INSERT INTO user_notifications (account_id, kind, title, body, resource_id) VALUES ($1, 'record_file_amended', 'Medical report updated', 'An authorized healthcare provider added a new report version.', $2)`, [record.patient_account_id, recordId]);
    }
    return reply.code(201).send({ id: recordId, version, contentType: stored.contentType, sizeBytes: stored.sizeBytes, tags: parsed.tags });
  });

  app.post('/v1/records/:id/amendments', { preHandler: [app.authenticate] }, async (request, reply) => {
    const input = recordSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_request' });
    const authorId = accountId(request);
    const recordId = (request.params as { id: string }).id;
    const found = await app.db!.query(`SELECT patient_account_id, category FROM medical_records WHERE id = $1 AND status = 'active'`, [recordId]);
    const record = found.rows[0];
    if (!record) return reply.code(404).send({ error: 'record_not_found' });
    if (record.patient_account_id !== authorId && (!await providerIsApproved(app, authorId) || !await hasAccess(app, record.patient_account_id, authorId, record.category, true))) {
      return reply.code(403).send({ error: 'write_consent_required' });
    }
    const latest = await app.db!.query(`SELECT COALESCE(MAX(version_number), 0)::int AS version FROM medical_record_versions WHERE record_id = $1`, [recordId]);
    const version = Number(latest.rows[0].version) + 1;
    const stored = await app.services.vault.store({ passportId: record.patient_account_id, recordId, contentType: input.data.contentType, bytes: Buffer.from(input.data.content, 'utf8') });
    await app.db!.query(
      `INSERT INTO medical_record_versions (record_id, version_number, object_key, content_hash, content_type, size_bytes, key_id, authored_by, amendment_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [recordId, version, stored.objectKey, stored.contentHash, stored.contentType, stored.sizeBytes, stored.keyId, authorId, input.data.amendmentReason ?? null],
    );
    await app.db!.query(`UPDATE medical_records SET title = $2, updated_at = now() WHERE id = $1`, [recordId, input.data.title]);
    await app.services.audit.record({ actorUid: request.user.sub, action: 'record.amended', resourceType: 'medical_record', resourceId: recordId, metadata: { version, patientId: record.patient_account_id } });
    await app.db!.query(`INSERT INTO user_notifications (account_id, kind, title, body, resource_id) VALUES ($1, 'record_amended', 'Medical record updated', 'An authorized provider added a new record version.', $2)`, [record.patient_account_id, recordId]);
    return reply.code(201).send({ id: recordId, version });
  });

  app.get('/v1/records/:id/content', { preHandler: [app.authenticate] }, async (request, reply) => {
    const recordId = (request.params as { id: string }).id;
    const requesterId = accountId(request);
    const found = await app.db!.query(`SELECT patient_account_id, category FROM medical_records WHERE id = $1`, [recordId]);
    const record = found.rows[0];
    if (!record) return reply.code(404).send({ error: 'record_not_found' });
    if (record.patient_account_id !== requesterId && (!await providerIsApproved(app, requesterId) || !await hasAccess(app, record.patient_account_id, requesterId, record.category, false))) {
      return reply.code(403).send({ error: 'read_consent_required' });
    }
    const version = await app.db!.query(`SELECT object_key, version_number FROM medical_record_versions WHERE record_id = $1 ORDER BY version_number DESC LIMIT 1`, [recordId]);
    if (!version.rows[0]) return reply.code(404).send({ error: 'record_content_not_found' });
    const decrypted = await app.services.vault.read(version.rows[0].object_key);
    await app.services.audit.record({ actorUid: request.user.sub, action: 'record.read', resourceType: 'medical_record', resourceId: recordId, metadata: { version: version.rows[0].version_number } });
    return { content: decrypted.bytes.toString('utf8'), contentType: decrypted.contentType, version: version.rows[0].version_number };
  });

  app.get('/v1/records/:id/file', { preHandler: [app.authenticate] }, async (request, reply) => {
    const recordId = (request.params as { id: string }).id;
    const requesterId = accountId(request);
    const found = await app.db!.query(`SELECT patient_account_id, category FROM medical_records WHERE id = $1`, [recordId]);
    const record = found.rows[0];
    if (!record) return reply.code(404).send({ error: 'record_not_found' });
    if (record.patient_account_id !== requesterId && (!await providerIsApproved(app, requesterId) || !await hasAccess(app, record.patient_account_id, requesterId, record.category, false))) {
      return reply.code(403).send({ error: 'read_consent_required' });
    }
    const version = await app.db!.query(
      `SELECT object_key, content_type, metadata_object_key, version_number FROM medical_record_versions
       WHERE record_id = $1 ORDER BY version_number DESC LIMIT 1`, [recordId],
    );
    const file = version.rows[0];
    if (!file || !['application/pdf', 'image/jpeg', 'image/png'].includes(file.content_type)) return reply.code(404).send({ error: 'report_file_not_found' });
    const decrypted = await app.services.vault.read(file.object_key);
    const reportDetails = await app.services.vault.read(file.metadata_object_key);
    const details = JSON.parse(reportDetails.bytes.toString('utf8')) as { filename?: string };
    const filename = safeFilename(details.filename || 'medical-report');
    await app.services.audit.record({ actorUid: request.user.sub, action: 'record.file_downloaded', resourceType: 'medical_record', resourceId: recordId, metadata: { version: file.version_number, contentType: file.content_type } });
    return reply
      .header('Content-Type', file.content_type)
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .header('X-Content-Type-Options', 'nosniff')
      .send(decrypted.bytes);
  });

  app.get('/v1/notifications', { preHandler: [app.authenticate] }, async (request, reply) => {
    if (!app.db) return reply.code(503).send({ error: 'database_unavailable' });
    const { rows } = await app.db.query(`SELECT id, kind, title, body, resource_id AS "resourceId", read_at AS "readAt", created_at AS "createdAt" FROM user_notifications WHERE account_id = $1 ORDER BY created_at DESC LIMIT 100`, [accountId(request)]);
    return { notifications: rows };
  });

  app.post('/v1/notifications/:id/read', { preHandler: [app.authenticate] }, async (request, reply) => {
    const result = await app.db!.query(`UPDATE user_notifications SET read_at = now() WHERE id = $1 AND account_id = $2`, [(request.params as { id: string }).id, accountId(request)]);
    if (!result.rowCount) return reply.code(404).send({ error: 'notification_not_found' });
    return { read: true };
  });
};
