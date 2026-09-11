import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { z } from 'zod';

// Node does not read .env automatically. Load the documented local file when
// present, while keeping test and explicitly supplied process variables in
// control (loadEnvFile never overwrites existing environment variables).
const localEnvPath = resolve(process.cwd(), '.env');
if (process.env.NODE_ENV !== 'test' && existsSync(localEnvPath)) {
  loadEnvFile(localEnvPath);
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().min(1).default('file:./dev.db'),
  JWT_SECRET: z.string().default('dev-only-secret-change-me'),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  UPLOAD_DIR: z.string().default('./uploads'),
  // Video.fileSize is a portable Prisma Int (signed 32-bit). Keep one upload
  // below that boundary so a successfully stored file can never fail only when
  // its database row is created.
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(2047).default(500),
  USER_QUOTA_MB: z.coerce.number().int().min(1).default(2048),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  // Only addresses belonging to the local/dev proxy or private container
  // networks may supply forwarded client details. Keep this explicit: numeric
  // hop-count trust is vulnerable when paths to the API have different lengths.
  TRUST_PROXY: z.string().trim().default(
    '127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7',
  ),
  RECOMMENDER_URL: z.string().trim().default(''),
  RECOMMENDER_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(3000),
  // Ordinary feed calls keep the short fail-fast deadline above (3s) so a slow
  // recommender never stalls browsing; research validation/ranking calls run
  // researcher Python in the sandbox and tolerate its larger execution budget.
  RESEARCH_PYTHON_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
  YOUTUBE_API_KEY: z.string().trim().default(''),
  VIDEO_ENRICHMENT_INTERVAL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(15 * 60 * 1000),
  VIDEO_ENRICHMENT_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(25),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:5173'),
  RESEND_API_KEY: z.string().trim().default(''),
  EMAIL_FROM: z.string().trim().default('YourExperimentHub <studies@example.com>'),
  OPENROUTER_API_KEY: z.string().trim().default(''),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;

// Fail fast rather than boot a production server with development secrets.
if (config.NODE_ENV === 'production') {
  if (config.JWT_SECRET === 'dev-only-secret-change-me' || config.JWT_SECRET.length < 32) {
    console.error('FATAL: JWT_SECRET must be set to a strong value (>= 32 chars) in production.');
    process.exit(1);
  }
}

export const isProd = config.NODE_ENV === 'production';
export const isTest = config.NODE_ENV === 'test';
