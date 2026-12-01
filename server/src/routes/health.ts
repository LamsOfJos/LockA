import type { FastifyPluginAsync } from 'fastify';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/health', async () => ({
    status: 'ok',
    service: 'locka-api',
    network: 'pi-mainnet',
    database: app.db ? 'configured' : 'not_configured',
    uptimeSeconds: Math.round(process.uptime()),
  }));
};
