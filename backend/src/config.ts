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

// `KEY=` in a .env file means "unset", not an empty value.
const emptyAsUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

// Boolean flags arrive as strings; accept the usual spellings.
const BoolEnv = z.preprocess(
  emptyAsUndefined,
  z
    .enum(['true', 'false', '1', '0', 'yes', 'no'])
    .transform((value) => value === 'true' || value === '1' || value === 'yes')
    .optional(),
);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  // PostgreSQL in every environment; Prisma reads the variable itself, so it is
  // required rather than defaulted. Development: backend/.env points at the
  // docker-compose.dev.yml database (scripts/setup-dev.sh starts it).
  DATABASE_URL: z
    .string({ required_error: 'is required (see backend/.env.example)' })
    .trim()
    .regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// URL (SQLite is no longer supported; see backend/.env.example)'),
  JWT_SECRET: z.string().default('dev-only-secret-change-me'),
  // jsonwebtoken `expiresIn`: seconds, or a duration such as 15m / 1h / 30d.
  // Validated here so a typo fails at boot instead of at the first login. A
  // bare number becomes a numeric value because jsonwebtoken reads a unitless
  // *string* as milliseconds ("900" would mean 0.9 s).
  ACCESS_TOKEN_TTL: z.preprocess(
    emptyAsUndefined,
    z
      .string()
      .trim()
      .regex(/^[1-9]\d*\s*(ms|s|m|h|d)?$/, 'expected a duration such as 15m, 1h or 900')
      .default('15m')
      .transform((value) => (/^\d+$/.test(value) ? Number(value) : value)),
  ),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
  // Refresh cookie `Secure` flag; defaults to on in production (see below).
  COOKIE_SECURE: BoolEnv,
  // Researcher self-registration gate (API-CONTRACT.md): a code of at least
  // 12 characters enables `code` mode; unset means `open` outside production
  // and `closed` in production unless ALLOW_OPEN_RESEARCHER_SIGNUP is true.
  RESEARCHER_SIGNUP_CODE: z
    .string()
    .trim()
    .refine((value) => value.length === 0 || value.length >= 12, 'must be at least 12 characters')
    .default(''),
  ALLOW_OPEN_RESEARCHER_SIGNUP: BoolEnv,
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  UPLOAD_DIR: z.string().default('./uploads'),
  // Video.fileSize is a Prisma Int (PostgreSQL integer, signed 32-bit). Keep one upload
  // below that boundary so a successfully stored file can never fail only when
  // its database row is created.
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(2047).default(500),
  USER_QUOTA_MB: z.coerce.number().int().min(1).default(2048),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  // Only the ingress proxy may supply forwarded client details: loopback by
  // default (Vite dev proxy); Compose adds nginx's fixed `edge` subnet. Never
  // trust whole private ranges — internal peers (the recommender sandbox) must
  // not be able to forge X-Forwarded-For. Numeric hop-count trust is avoided
  // because paths to the API can have different lengths.
  TRUST_PROXY: z.string().trim().default('127.0.0.1,::1'),
  RECOMMENDER_URL: z.string().trim().default(''),
  RECOMMENDER_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(3000),
  // Ordinary feed calls keep the short fail-fast deadline above (3s) so a slow
  // recommender never stalls browsing; research validation/ranking calls run
  // researcher Python in the sandbox and tolerate its larger execution budget.
  RESEARCH_PYTHON_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
  VIDEO_ENRICHMENT_INTERVAL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(15 * 60 * 1000),
  VIDEO_ENRICHMENT_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(25),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:5173'),
  RESEND_API_KEY: z.string().trim().default(''),
  EMAIL_FROM: z.string().trim().default('YourExperimentHub <studies@example.com>'),
  // Research
  INVITATION_TTL_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  // Concurrent Python ranking calls per experiment per API replica.
  RESEARCH_PYTHON_MAX_CONCURRENCY_PER_EXPERIMENT: z.coerce.number().int().min(1).max(64).default(2),
  // Sandbox executor for full Python projects (contract P4/P5). An empty URL
  // disables the feature cleanly: capabilities report pythonProjects=false and
  // the project/environment routes answer 400 VALIDATION.
  EXECUTOR_URL: z.string().trim().default(''),
  EXECUTOR_TOKEN: z.string().trim().default(''),
  // Warm ranking calls and control-plane calls (bases, builds, images).
  EXECUTOR_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(8_000),
  // A ranking call that resends files + dataset starts a sandbox (load, init
  // and an optional fit) before ranking; participants wait at most this long.
  EXECUTOR_COLD_RANK_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(45_000),
  // Project validation runs load + init + fit + rank end to end.
  EXECUTOR_VALIDATE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),
  // Per-researcher environment quotas (contract P3).
  RESEARCH_MAX_ENVIRONMENTS: z.coerce.number().int().min(0).max(1_000).default(3),
  RESEARCH_MAX_ENVIRONMENT_TOTAL_MB: z.coerce.number().int().min(1).max(1_000_000).default(1024),
  // Reported to clients as the per-environment size cap; the executor enforces
  // it (ENV_MAX_MB) on the build tmpfs.
  RESEARCH_MAX_ENVIRONMENT_MB: z.coerce.number().int().min(1).max(1_000_000).default(500),
  // Daily CPU-second budget per researcher for validations, fits, builds and
  // synthetic project ranking. Participant ranking is never charged.
  RESEARCH_DAILY_COMPUTE_SECONDS: z.coerce.number().int().min(0).max(10_000_000).default(7_200),
});

// Paid or quota-bound third-party APIs (OpenRouter, YouTube Data API) are used
// only with the researcher's own key, sent per request and never stored; the
// platform has no key of its own for them.
const RETIRED_PLATFORM_KEYS = ['OPENROUTER_API_KEY', 'YOUTUBE_API_KEY', 'ALLOW_PLATFORM_OPENROUTER_KEY'];

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = {
  ...parsed.data,
  // Local development runs over plain HTTP; production must not send the
  // refresh cookie in clear.
  COOKIE_SECURE: parsed.data.COOKIE_SECURE ?? parsed.data.NODE_ENV === 'production',
  ALLOW_OPEN_RESEARCHER_SIGNUP: parsed.data.ALLOW_OPEN_RESEARCHER_SIGNUP ?? false,
};

// Fail fast rather than boot a production server with development secrets.
if (config.NODE_ENV === 'production') {
  if (config.JWT_SECRET === 'dev-only-secret-change-me' || config.JWT_SECRET.length < 32) {
    console.error('FATAL: JWT_SECRET must be set to a strong value (>= 32 chars) in production.');
    process.exit(1);
  }
}

for (const name of RETIRED_PLATFORM_KEYS) {
  if (process.env[name]?.trim()) {
    console.warn(`${name} is ignored: researchers supply their own OpenRouter and YouTube keys.`);
  }
}

export const isProd = config.NODE_ENV === 'production';
export const isTest = config.NODE_ENV === 'test';
