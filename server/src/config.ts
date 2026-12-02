import 'dotenv/config';
import { z } from 'zod';

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value && value.trim().length > 0 ? value : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  DATABASE_URL: optionalString,
  JWT_SECRET: z
    .string()
    .min(32)
    .default('dev-only-secret-change-me-please-32chars'),

  PI_PLATFORM_API_URL: z.string().url().default('https://api.minepi.com/v2'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  BOOTSTRAP_ADMIN_PI_UID: optionalString,
  RESEND_API_KEY: optionalString,
  EMAIL_FROM: optionalString,
  RESEND_API_URL: z.string().url().default('https://api.resend.com/emails'),

  VAULT_LOCAL_PATH: z.string().default('./.data/vault'),
  VAULT_MASTER_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .default('0'.repeat(64)),
}).superRefine((config, context) => {
  if (config.NODE_ENV !== 'production') return;
  const required: Array<[keyof typeof config, string | undefined]> = [
    ['DATABASE_URL', config.DATABASE_URL],
    ['BOOTSTRAP_ADMIN_PI_UID', config.BOOTSTRAP_ADMIN_PI_UID],
    ['RESEND_API_KEY', config.RESEND_API_KEY],
    ['EMAIL_FROM', config.EMAIL_FROM],
  ];
  for (const [key, value] of required) {
    if (!value) context.addIssue({ code: 'custom', path: [key], message: `${key} is required in production` });
  }
  if (config.DATABASE_URL?.includes('locka:locka@localhost')) {
    context.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'Replace the example database URL in production' });
  }
  if (/^(dev-only|replace-|change-|example|placeholder)/i.test(config.JWT_SECRET)) {
    context.addIssue({ code: 'custom', path: ['JWT_SECRET'], message: 'Set a unique JWT_SECRET in production' });
  }
  if (config.VAULT_MASTER_KEY === '0'.repeat(64)) {
    context.addIssue({ code: 'custom', path: ['VAULT_MASTER_KEY'], message: 'Set a unique VAULT_MASTER_KEY in production' });
  }
  if (config.EMAIL_FROM?.includes('.example')) {
    context.addIssue({ code: 'custom', path: ['EMAIL_FROM'], message: 'Use an email sender on a verified production domain' });
  }
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  return schema.parse(source);
}

export function corsOrigins(config: AppConfig): string[] {
  return config.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}
