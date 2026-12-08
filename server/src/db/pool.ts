import { Pool } from 'pg';
import type { AppConfig } from '../config.js';
import { createRdsPasswordProvider } from './rds-password-provider.js';

export type Database = Pool;

export function createDatabase(config: AppConfig): Database | null {
  if (!config.DATABASE_URL) {
    return null;
  }

  return new Pool({
    connectionString: config.DATABASE_URL,
    ...(config.DATABASE_SECRET_ARN
      ? { password: createRdsPasswordProvider(config.DATABASE_SECRET_ARN) }
      : {}),
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}
