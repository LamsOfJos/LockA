import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

const verifySchema = z.object({ accessToken: z.string().trim().min(1).max(4096) });

type PiUser = { uid: string; username: string };

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.post('/v1/auth/verify', async (request, reply) => {
    const parsed = verifySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_request' });
    }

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

    if (!piResponse.ok) {
      return reply.code(401).send({ error: 'invalid_pi_access_token' });
    }

    const piUserResult = z
      .object({ uid: z.string().min(1), username: z.string().min(1) })
      .safeParse(await piResponse.json());
    if (!piUserResult.success) {
      request.log.warn('Pi Platform API returned an incomplete user identity');
      return reply.code(502).send({ error: 'invalid_pi_user_response' });
    }
    const piUser: PiUser = piUserResult.data;

    await app.services.audit.record({
      actorUid: piUser.uid,
      action: 'auth.login',
      resourceType: 'account',
      resourceId: piUser.uid,
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
    });

    const token = app.jwt.sign(
      { sub: piUser.uid, username: piUser.username, role: 'patient' },
      { expiresIn: app.config.ACCESS_TOKEN_TTL_SECONDS },
    );

    return {
      token,
      tokenType: 'Bearer',
      expiresIn: app.config.ACCESS_TOKEN_TTL_SECONDS,
      user: { uid: piUser.uid, username: piUser.username },
    };
  });

  app.get(
    '/v1/auth/me',
    { preHandler: [app.authenticate] },
    async (request) => ({ user: request.user }),
  );
};
