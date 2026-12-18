// ============================================================================
// Server configuration — all via environment variables with sensible defaults.
// ============================================================================

import 'dotenv/config';

export const config = {
  // Server
  port: Number(process.env.PORT) || 3001,
  host: process.env.HOST || '0.0.0.0',

  // Database
  dbPath: process.env.DB_PATH || './data/avocado-stock.db',

  // Auth
  jwtSecret: process.env.JWT_SECRET || 'dev-secret-change-in-production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '24h',

  // CORS (for Vite dev server on clients)
  corsOrigin: process.env.CORS_ORIGIN || '*',

  // Environment
  nodeEnv: process.env.NODE_ENV || 'development',

  // Backup
  backupDir: process.env.BACKUP_DIR || './data/backups',
  backupRetentionDays: Number(process.env.BACKUP_RETENTION_DAYS) || 30,
} as const;

// Validate required config in production
if (config.nodeEnv === 'production') {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET must be set in production');
  }
  if (config.corsOrigin === '*') {
    console.warn('[WARN] CORS_ORIGIN is "*" in production — restrict to client origins');
  }
}