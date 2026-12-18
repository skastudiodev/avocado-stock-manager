// ============================================================================
// Fastify server bootstrap — registers all routes, middleware, and starts HTTP.
// ============================================================================

import Fastify from 'fastify';
import cors from '@fastify/cors';
import { config } from './config';
import { openDatabase } from './db/database';
import { authRoutes } from './routes/auth';
import { usersRoutes } from './routes/users';
import { mastersRoutes } from './routes/masters';
import { importRoutes } from './routes/import';
import { transferRoutes } from './routes/transfer';
import { poRoutes } from './routes/po';
import { saleRoutes } from './routes/sale';
import { wastageRoutes } from './routes/wastage';
import { dashboardRoutes } from './routes/dashboard';
import { backupRoutes } from './routes/backups';

async function main() {
  // Initialize database
  openDatabase(config.dbPath);
  console.log(`[DB] Connected to ${config.dbPath}`);

  // Create Fastify instance
  const app = Fastify({
    logger: config.nodeEnv !== 'test',
    ajv: { customOptions: { strict: false } },
  });

  // CORS for Vite dev clients on LAN
  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin,
    credentials: true,
  });

  // Make DB available on app instance for routes that need raw queries
  app.decorate('db', openDatabase(config.dbPath));

  // Health check
  app.get('/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

  // Register routes
  await app.register(authRoutes, { prefix: '' });
  await app.register(usersRoutes, { prefix: '' });
  await app.register(mastersRoutes, { prefix: '' });
  await app.register(importRoutes, { prefix: '' });
  await app.register(transferRoutes, { prefix: '' });
  await app.register(poRoutes, { prefix: '' });
  await app.register(saleRoutes, { prefix: '' });
  await app.register(wastageRoutes, { prefix: '' });
  await app.register(dashboardRoutes, { prefix: '' });
  await app.register(backupRoutes, { prefix: '' });

  // Global error handler
  app.setErrorHandler((error, req, reply) => {
    console.error('[ERROR]', error);
    reply.code(500).send({ ok: false, error: 'Internal server error' });
  });

  // Start server
  try {
    await app.listen({ port: config.port, host: config.host });
    console.log(`[API] Server listening on http://${config.host}:${config.port}`);
  } catch (err) {
    console.error('[FATAL] Failed to start server:', err);
    process.exit(1);
  }
}

main();