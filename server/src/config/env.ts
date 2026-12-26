import path from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default('0.0.0.0'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  SQLITE_PATH: z.string().default('./data/supplyshield.db'),
  UPLOAD_DIR: z.string().default('./data/uploads'),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(50 * 1024 * 1024),
  JWT_ACCESS_SECRET: z.string().min(16).default('supplyshield-dev-access-secret-change-in-prod-32'),
  JWT_REFRESH_SECRET: z.string().min(16).default('supplyshield-dev-refresh-secret-change-in-prod-32'),
  ENCRYPTION_KEY: z.string().min(16).default('supplyshield-dev-encryption-key-32-bytes'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 24 * 7),
  EMAIL_PROVIDER: z.enum(['simulated', 'smtp']).default('simulated'),
});

export type AppEnv = z.infer<typeof envSchema> & {
  resolvedSqlitePath: string;
  resolvedUploadDir: string;
  corsOrigins: string[];
};

export function loadEnv(overrides: Partial<NodeJS.ProcessEnv> = {}): AppEnv {
  const parsed = envSchema.parse({ ...process.env, ...overrides });
  const resolvedSqlitePath =
    parsed.SQLITE_PATH === ':memory:'
      ? ':memory:'
      : path.resolve(process.cwd(), parsed.SQLITE_PATH);

  if (parsed.NODE_ENV === 'production') {
    if (
      parsed.JWT_ACCESS_SECRET.includes('change-in-prod') ||
      parsed.JWT_REFRESH_SECRET.includes('change-in-prod') ||
      parsed.ENCRYPTION_KEY.includes('dev-encryption-key')
    ) {
      throw new Error('Production environment requires custom JWT and ENCRYPTION_KEY secrets.');
    }
  }

  return {
    ...parsed,
    resolvedSqlitePath,
    resolvedUploadDir: path.resolve(process.cwd(), parsed.UPLOAD_DIR),
    corsOrigins: parsed.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean),
  };
}
