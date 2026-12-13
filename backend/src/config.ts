import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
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

/**
 * An IPv4/IPv6 address or CIDR block: what may be named as a trusted proxy
 * (TRUST_PROXY). Hop counts, `true` and range names are refused on purpose.
 */
export function isAddressOrCidr(value: string): boolean {
  const [address, prefix, ...rest] = value.split('/');
  if (rest.length > 0 || !address) return false;
  const family = isIP(address);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

// Development-only fallbacks, accepted solely when NODE_ENV is explicitly
// `development` or `test` (see the boot check below).
const DEV_JWT_SECRET = 'dev-only-secret-change-me';
const DEV_DATA_KEY_SECRET = 'dev-only-data-key-change-me';

const EnvSchema = z.object({
  // Unset means production: a server started without NODE_ENV must never fall
  // back to development behaviour (public dev JWT secret, open researcher
  // sign-up, error details in 500 responses, non-Secure cookies).
  // backend/.env.example and scripts/dev.sh set `development` explicitly.
  NODE_ENV: z.preprocess(emptyAsUndefined, z.enum(['development', 'test', 'production']).default('production')),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  // PostgreSQL in every environment; Prisma reads the variable itself, so it is
  // required rather than defaulted. Development: backend/.env points at the
  // docker-compose.dev.yml database (scripts/setup-dev.sh starts it).
  DATABASE_URL: z
    .string({ error: (issue) => issue.input === undefined ? 'is required (see backend/.env.example)' : undefined })
    .trim()
    .regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// URL (see backend/.env.example)')
    .refine((value) => URL.canParse(value), 'must be a valid URL (percent-encode special characters in the password)'),
  // Prisma connection pool of THIS process (one API replica): appended to
  // DATABASE_URL as `connection_limit` / `pool_timeout` unless the URL already
  // carries them. Size PostgreSQL's max_connections for replicas x pool size
  // plus the migrate service and maintenance sessions.
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(200).default(10),
  // Seconds a query waits for a free pooled connection before failing.
  DATABASE_POOL_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(120).default(10),
  JWT_SECRET: z.string().default(DEV_JWT_SECRET),
  // The key of every keyed identifier the platform stores or publishes:
  // server-derived participant ids, shared-dataset pseudonyms and row order,
  // and anonymous view de-duplication keys. Separate from JWT_SECRET so a
  // session-key rotation (after a leak) changes no stored id, and so a leaked
  // JWT_SECRET does not let anyone recompute participant ids. Never rotate it
  // once data exists: ids of later joins and every shared pseudonym would
  // change (OPERATIONS.md "Secrets").
  DATA_KEY_SECRET: z.preprocess(emptyAsUndefined, z.string().default(DEV_DATA_KEY_SECRET)),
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
  // Refresh cookie `Secure` flag; defaults to on in production and whenever
  // PUBLIC_APP_URL is https (see below), and can never be off for an https
  // PUBLIC_APP_URL.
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
  // Video uploads (POST /videos) are off unless the operator turns them on:
  // hosting media is an operational commitment (disk, quotas, moderation),
  // so an open-source install does not accept any by default. Disabled, the
  // upload route answers 403 UPLOADS_DISABLED before reading the body and
  // GET /capabilities tells the web app to hide Upload; videos already stored
  // stay playable and manageable ("Your videos": edit, make private, delete).
  // scripts/dev.sh turns it on for development.
  VIDEO_UPLOADS_ENABLED: BoolEnv,
  UPLOAD_DIR: z.string().default('./uploads'),
  // Video.fileSize is a Prisma Int (PostgreSQL integer, signed 32-bit). Keep one upload
  // below that boundary so a successfully stored file can never fail only when
  // its database row is created.
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(2047).default(500),
  USER_QUOTA_MB: z.coerce.number().int().min(1).default(2048),
  // Uploads are a researcher feature; participant accounts (open self
  // registration) may upload only when this is explicitly enabled.
  ALLOW_PARTICIPANT_UPLOADS: BoolEnv,
  // Platform-wide cap on accounted media bytes (every user's reserved
  // uploads), enforced atomically across replicas: 507 STORAGE_FULL beyond it.
  MEDIA_TOTAL_MAX_GB: z.coerce.number().positive().max(1_000_000).default(50),
  // Uploads are refused (507 STORAGE_FULL) when they would leave less than
  // this much free space on the media filesystem (shared with PostgreSQL on a
  // single-host install). 0 disables the check.
  MEDIA_MIN_FREE_GB: z.coerce.number().min(0).max(1_000_000).default(5),
  // Abandoned upload spool files (a crash mid-upload) untouched for this long
  // are deleted at startup and hourly.
  UPLOAD_TMP_MAX_AGE_HOURS: z.coerce.number().int().min(1).max(720).default(6),
  // Statement timeout of one search query (503 SEARCH_TIMEOUT beyond it).
  SEARCH_TIMEOUT_MS: z.coerce.number().int().min(50).max(60_000).default(2_000),
  // View counts are buffered per replica and written in one statement per
  // interval (and on shutdown); counters lag by at most this long.
  VIEW_FLUSH_INTERVAL_MS: z.coerce.number().int().min(1_000).max(60_000).default(5_000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  // Only the ingress proxy may supply forwarded client details: loopback by
  // default (Vite dev proxy); Compose adds nginx's fixed `edge` subnet. Never
  // trust whole private ranges — internal peers (the recommender sandbox) must
  // not be able to forge X-Forwarded-For. Numeric hop-count trust (and `true`)
  // is refused because paths to the API can have different lengths: only
  // addresses and CIDR blocks, comma separated.
  TRUST_PROXY: z.preprocess(
    emptyAsUndefined,
    z
      .string()
      .default('127.0.0.1,::1')
      .transform((value) => value.split(',').map((entry) => entry.trim()).filter(Boolean))
      .refine(
        (entries) => entries.length > 0 && entries.every(isAddressOrCidr),
        'must list the proxies as IP addresses or CIDR blocks, comma separated (hop counts and `true` are refused)',
      ),
  ),
  RECOMMENDER_URL: z.string().trim().default(''),
  RECOMMENDER_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(3000),
  // Ordinary feed calls keep the short fail-fast deadline above (3s) so a slow
  // recommender never stalls browsing; research validation/ranking calls run
  // researcher Python in the sandbox and tolerate its larger execution budget.
  RESEARCH_PYTHON_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
  VIDEO_ENRICHMENT_INTERVAL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(15 * 60 * 1000),
  VIDEO_ENRICHMENT_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(25),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:5173'),
  // Email delivery (Resend): invitations, password reset and email
  // confirmation links. Without a key, development and test servers print the
  // account links on the API's standard output (marked dev-only) instead of
  // sending them; a production server sends nothing — password reset and
  // email confirmation are then unavailable (OPERATIONS.md "Email").
  RESEND_API_KEY: z.string().trim().default(''),
  EMAIL_FROM: z.string().trim().default('YourExperimentHub <studies@example.com>'),
  // Researchers confirm their email address (a link sent at registration)
  // before they create or publish studies, send invitations, upload videos or
  // build Python environments: 403 EMAIL_NOT_VERIFIED until then. false: every
  // researcher counts as confirmed — the operator's choice for a server
  // without email delivery (README.md "Email confirmation"). Participants are
  // never blocked.
  EMAIL_VERIFICATION_REQUIRED: BoolEnv,
  // Research
  INVITATION_TTL_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  // Invitation emails one researcher may hand to the email provider per UTC
  // day (contract C16); a send that would exceed it is 409
  // INVITATION_QUOTA_EXCEEDED. Links returned without delivery are not counted.
  RESEARCH_MAX_INVITATION_EMAILS_PER_DAY: z.coerce.number().int().min(0).max(1_000_000).default(500),
  // Concurrent Python ranking calls per experiment per API replica.
  RESEARCH_PYTHON_MAX_CONCURRENCY_PER_EXPERIMENT: z.coerce.number().int().min(1).max(64).default(2),
  // Study saves over 4 MiB parsed at once per replica (sync-body-gate.ts):
  // a maximum-size save (~27 MiB) peaks at ~0.86 GB of API memory, two at
  // once at ~1.6 GB. 1 on a small host (OPERATIONS.md "Sizing"); a second
  // large save then waits for the first (<= 30 s) instead of doubling the peak.
  RESEARCH_MAX_CONCURRENT_LARGE_SAVES: z.coerce.number().int().min(1).max(16).default(2),
  // Sandbox executor for full Python projects (contract P4/P5). An empty URL
  // disables the feature cleanly: capabilities report pythonProjects=false and
  // the project/environment routes answer 400 VALIDATION.
  EXECUTOR_URL: z.string().trim().default(''),
  EXECUTOR_TOKEN: z.string().trim().default(''),
  // In production the API refuses to run researcher projects on an executor
  // whose /readyz reports insecureRuntime (runc: no kernel isolation, or a
  // runtime that failed the gVisor canary): capabilities report
  // pythonProjects=false and the project/environment routes answer 400.
  // Set true only for a deliberately insecure staging deployment.
  ALLOW_INSECURE_EXECUTOR: BoolEnv,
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
  // Privacy notice (GET /capabilities, the web app's /privacy page): who runs
  // this installation (the data controller) and how to reach them about
  // personal data. A production server without them warns at startup.
  // PRIVACY_POLICY_URL optionally points to the operator's own full privacy
  // policy, which the notice then links.
  PRIVACY_OPERATOR_NAME: z.preprocess(emptyAsUndefined, z.string().trim().max(200).optional()),
  PRIVACY_CONTACT_EMAIL: z.preprocess(emptyAsUndefined, z.string().trim().email().max(254).optional()),
  PRIVACY_POLICY_URL: z.preprocess(
    emptyAsUndefined,
    z.string().trim().max(2_000).url().refine((value) => /^https?:\/\//i.test(value), 'must be an http(s) URL').optional(),
  ),
  // How long backups keep data, stated by the privacy notice (deletions reach
  // backups only when they expire). It must cover the backup retention
  // (scripts/backup.sh: max(BACKUP_KEEP_DAILY, 7 x BACKUP_KEEP_WEEKLY) days + one
  // daily run — 29 with the defaults) and any longer off-site retention;
  // OPERATIONS.md "Retention and GDPR". backup.sh warns when it does not.
  PRIVACY_BACKUP_RETENTION_DAYS: z.preprocess(emptyAsUndefined, z.coerce.number().int().min(1).max(3_650).default(30)),
  // How long server logs (the web server's access log with IP addresses, the
  // services' logs) are kept, stated by the privacy notice. Unset: the notice
  // says "a limited time, according to the operator's rules" — size-based
  // rotation (Docker's `local` driver) bounds disk, not time. Set it once the
  // host deletes logs after that many days (LOG_DRIVER=journald with
  // journald's MaxRetentionSec, OPERATIONS.md "Logs").
  PRIVACY_LOG_RETENTION_DAYS: z.preprocess(emptyAsUndefined, z.coerce.number().int().min(1).max(3_650).optional()),
  // Terms of Use (GET /capabilities, the web app's /terms page): the law that
  // governs them and the courts with jurisdiction, as the operator wants them
  // named (e.g. "Belgium" and "the courts of Brussels"). Unset, the page says
  // the law of the country where the operator is established and the courts
  // competent under the applicable rules. Have the terms reviewed by a lawyer
  // (README.md "Terms of Use").
  TERMS_GOVERNING_LAW: z.preprocess(emptyAsUndefined, z.string().trim().max(200).optional()),
  TERMS_JURISDICTION: z.preprocess(emptyAsUndefined, z.string().trim().max(200).optional()),
  // Optional Google services, both OFF unless configured (README.md "Optional
  // Google services"). Off, nothing of Google is loaded, contacted or allowed
  // by the CSP; on, the privacy notice and the Terms of Use say so, and the
  // Terms' version in force carries the service (every account accepts the
  // terms again, modules/account/terms.ts).
  //
  // reCAPTCHA v3 (invisible, score-based) on registration and "Forgot your
  // password?": both keys or neither (a boot error otherwise). The site key
  // is public (GET /capabilities); the secret only ever goes to Google's
  // siteverify and is never logged. A token scoring below RECAPTCHA_MIN_SCORE
  // (0 = most likely a bot, 1 = most likely a person) is refused.
  RECAPTCHA_SITE_KEY: z.preprocess(
    emptyAsUndefined,
    z.string().trim().regex(/^[A-Za-z0-9_-]{20,100}$/, 'must be a reCAPTCHA v3 site key').optional(),
  ),
  RECAPTCHA_SECRET_KEY: z.preprocess(
    emptyAsUndefined,
    z.string().trim().regex(/^[A-Za-z0-9_-]{20,100}$/, 'must be a reCAPTCHA v3 secret key').optional(),
  ),
  RECAPTCHA_MIN_SCORE: z.preprocess(emptyAsUndefined, z.coerce.number().min(0).max(1).default(0.5)),
  // Google Analytics 4 (G-XXXXXXXXXX) on the public and researcher pages, only
  // after a visitor's explicit consent, never in studies or for participants.
  GA_MEASUREMENT_ID: z.preprocess(
    emptyAsUndefined,
    z.string().trim().regex(/^G-[A-Z0-9]{4,20}$/, 'must be a Google Analytics 4 measurement ID such as G-AB12CD34EF').optional(),
  ),
  // The Compose stack's container log driver (docker-compose.yml passes its
  // LOG_DRIVER); only read to warn when the notice promises a log retention
  // that size-based rotation cannot guarantee. Unset outside Compose.
  LOG_DRIVER: z.preprocess(emptyAsUndefined, z.string().trim().max(64).optional()),
});

// Paid or quota-bound third-party APIs (OpenRouter, YouTube Data API) are used
// only with the researcher's own key, sent per request and never stored; the
// platform has no key of its own for them.
const RETIRED_PLATFORM_KEYS = ['OPENROUTER_API_KEY', 'YOUTUBE_API_KEY', 'ALLOW_PLATFORM_OPENROUTER_KEY'];

function isHttpsUrl(value: string): boolean {
  return /^https:\/\//i.test(value);
}

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

/**
 * `url` with Prisma's pool parameters appended (`connection_limit`,
 * `pool_timeout`). Parameters the URL already carries win, so an operator (or
 * TEST_DATABASE_URL) can still set them explicitly; the rest of the URL is
 * kept byte for byte.
 */
export function withPoolParameters(url: string, poolSize: number, poolTimeoutSeconds: number): string {
  const present = new URL(url).searchParams;
  const extra: string[] = [];
  if (!present.has('connection_limit')) extra.push(`connection_limit=${poolSize}`);
  if (!present.has('pool_timeout')) extra.push(`pool_timeout=${poolTimeoutSeconds}`);
  if (extra.length === 0) return url;
  const separator = !url.includes('?') ? '?' : /[?&]$/.test(url) ? '' : '&';
  return `${url}${separator}${extra.join('&')}`;
}

export const config = {
  ...parsed.data,
  // What PrismaClient connects with (src/lib/prisma.ts): the configured URL
  // plus this replica's pool size.
  DATABASE_URL: withPoolParameters(
    parsed.data.DATABASE_URL,
    parsed.data.DATABASE_POOL_SIZE,
    parsed.data.DATABASE_POOL_TIMEOUT_SECONDS,
  ),
  // Local development runs over plain HTTP; production, and any installation
  // whose public address is https, must not send the refresh cookie in clear.
  COOKIE_SECURE: parsed.data.COOKIE_SECURE ?? (parsed.data.NODE_ENV === 'production' || isHttpsUrl(parsed.data.PUBLIC_APP_URL)),
  ALLOW_OPEN_RESEARCHER_SIGNUP: parsed.data.ALLOW_OPEN_RESEARCHER_SIGNUP ?? false,
  VIDEO_UPLOADS_ENABLED: parsed.data.VIDEO_UPLOADS_ENABLED ?? false,
  ALLOW_PARTICIPANT_UPLOADS: parsed.data.ALLOW_PARTICIPANT_UPLOADS ?? false,
  ALLOW_INSECURE_EXECUTOR: parsed.data.ALLOW_INSECURE_EXECUTOR ?? false,
  EMAIL_VERIFICATION_REQUIRED: parsed.data.EMAIL_VERIFICATION_REQUIRED ?? true,
  PRIVACY_OPERATOR_NAME: parsed.data.PRIVACY_OPERATOR_NAME ?? '',
  PRIVACY_CONTACT_EMAIL: parsed.data.PRIVACY_CONTACT_EMAIL ?? '',
  PRIVACY_POLICY_URL: parsed.data.PRIVACY_POLICY_URL ?? '',
  PRIVACY_LOG_RETENTION_DAYS: parsed.data.PRIVACY_LOG_RETENTION_DAYS ?? null,
  TERMS_GOVERNING_LAW: parsed.data.TERMS_GOVERNING_LAW ?? '',
  TERMS_JURISDICTION: parsed.data.TERMS_JURISDICTION ?? '',
  RECAPTCHA_SITE_KEY: parsed.data.RECAPTCHA_SITE_KEY ?? '',
  RECAPTCHA_SECRET_KEY: parsed.data.RECAPTCHA_SECRET_KEY ?? '',
  GA_MEASUREMENT_ID: parsed.data.GA_MEASUREMENT_ID ?? '',
  LOG_DRIVER: parsed.data.LOG_DRIVER ?? '',
};

// reCAPTCHA needs its two keys: a site key alone would show the widget to
// every visitor and refuse every registration; a secret alone checks nothing.
if (Boolean(config.RECAPTCHA_SITE_KEY) !== Boolean(config.RECAPTCHA_SECRET_KEY)) {
  console.error(
    'FATAL: set both RECAPTCHA_SITE_KEY and RECAPTCHA_SECRET_KEY (reCAPTCHA v3 keys of the same site, '
      + 'https://www.google.com/recaptcha/admin), or neither (README.md "Optional Google services").',
  );
  process.exit(1);
}

// Fail closed: the public development secret (or any short one) is accepted
// only when NODE_ENV is explicitly `development` or `test`. An unset NODE_ENV
// is production (schema default above), so a forgotten variable refuses to
// boot instead of signing tokens with a secret anyone can read on GitHub.
if (config.NODE_ENV !== 'development' && config.NODE_ENV !== 'test') {
  if (config.JWT_SECRET === DEV_JWT_SECRET || config.JWT_SECRET.length < 32) {
    console.error(
      'FATAL: JWT_SECRET must be set to a strong value (>= 32 chars; openssl rand -hex 48). ' +
        `NODE_ENV is "${config.NODE_ENV}"${process.env.NODE_ENV?.trim() ? '' : ' (the default when unset)'}; ` +
        'the development secret is only accepted with NODE_ENV=development or NODE_ENV=test.',
    );
    process.exit(1);
  }
  if (
    config.DATA_KEY_SECRET === DEV_DATA_KEY_SECRET
    || config.DATA_KEY_SECRET.length < 32
    || config.DATA_KEY_SECRET === config.JWT_SECRET
  ) {
    console.error(
      'FATAL: DATA_KEY_SECRET must be set to a strong value (>= 32 chars; openssl rand -hex 48) that differs from '
        + 'JWT_SECRET. It keys participant ids and shared-dataset pseudonyms: generate it once, back it up with the '
        + '.env, and never change it once data exists (OPERATIONS.md "Secrets").',
    );
    process.exit(1);
  }
}

// An https installation whose refresh cookie lacks `Secure` would hand the
// session to anyone on the path of a single plain-HTTP request (a typed
// http:// address before the redirect): refuse the combination everywhere.
if (isHttpsUrl(config.PUBLIC_APP_URL) && !config.COOKIE_SECURE) {
  console.error(
    'FATAL: COOKIE_SECURE=false while PUBLIC_APP_URL is an https address. Remove COOKIE_SECURE '
      + '(it defaults to true) — the refresh cookie of an https site must be Secure.',
  );
  process.exit(1);
}

for (const name of RETIRED_PLATFORM_KEYS) {
  if (process.env[name]?.trim()) {
    console.warn(`${name} is ignored: researchers supply their own OpenRouter and YouTube keys.`);
  }
}

export const isProd = config.NODE_ENV === 'production';
export const isTest = config.NODE_ENV === 'test';

/**
 * The operator settings the privacy notice needs but does not have: the
 * operator's name and contact address (both), unless the notice links the
 * operator's own policy (PRIVACY_POLICY_URL), which then names them.
 */
export function missingPrivacyOperatorSettings(
  settings: Pick<typeof config, 'PRIVACY_OPERATOR_NAME' | 'PRIVACY_CONTACT_EMAIL' | 'PRIVACY_POLICY_URL'> = config,
): string[] {
  if (settings.PRIVACY_POLICY_URL) return [];
  return [
    ...(settings.PRIVACY_OPERATOR_NAME ? [] : ['PRIVACY_OPERATOR_NAME']),
    ...(settings.PRIVACY_CONTACT_EMAIL ? [] : ['PRIVACY_CONTACT_EMAIL']),
  ];
}

/**
 * Why the notice's log retention (PRIVACY_LOG_RETENTION_DAYS) may not hold:
 * Docker's size-based log drivers delete old lines only when newer ones need
 * the room, so on a quiet server they are kept longer than any number of
 * days. Only a time-based store (journald with MaxRetentionSec) can keep the
 * promise; null when nothing contradicts it (no promise, journald, or not
 * run by Compose).
 */
export function logRetentionMismatch(
  settings: Pick<typeof config, 'PRIVACY_LOG_RETENTION_DAYS' | 'LOG_DRIVER'> = config,
): string | null {
  if (settings.PRIVACY_LOG_RETENTION_DAYS === null || !settings.LOG_DRIVER || settings.LOG_DRIVER === 'journald') return null;
  return `The privacy notice says server logs are kept at most ${settings.PRIVACY_LOG_RETENTION_DAYS} days, but LOG_DRIVER=`
    + `${settings.LOG_DRIVER} rotates container logs by size, not by age: on a quiet server they stay longer. Use `
    + 'LOG_DRIVER=journald with a journald retention of that many days, or remove PRIVACY_LOG_RETENTION_DAYS '
    + '(OPERATIONS.md "Logs").';
}

/**
 * What a production server without email delivery cannot do, said loudly at
 * startup (null when email delivery is configured, or outside production,
 * where account links are printed instead).
 */
export function emailDeliveryWarning(
  settings: Pick<typeof config, 'NODE_ENV' | 'RESEND_API_KEY' | 'EMAIL_VERIFICATION_REQUIRED'> = config,
): string | null {
  if (settings.NODE_ENV !== 'production' || settings.RESEND_API_KEY) return null;
  const common = 'EMAIL DELIVERY IS NOT CONFIGURED (RESEND_API_KEY is empty): no password reset, no email confirmation '
    + 'and no invitation email can be sent.';
  return settings.EMAIL_VERIFICATION_REQUIRED
    ? `${common} Researchers cannot confirm their email address, so they cannot create or publish studies, send `
      + 'invitations, upload videos or build Python environments. Configure RESEND_API_KEY and EMAIL_FROM, or set '
      + 'EMAIL_VERIFICATION_REQUIRED=false to let researchers work without a confirmed address; an operator can '
      + 'also issue a link by hand: node dist/cli/account-links.js (OPERATIONS.md "Email").'
    : `${common} EMAIL_VERIFICATION_REQUIRED=false: researchers work without a confirmed address (OPERATIONS.md "Email").`;
}

// The platform stores personal data (accounts, research participation): in
// production the privacy notice must say who is responsible for it.
if (isProd) {
  const emailWarning = emailDeliveryWarning();
  if (emailWarning) console.warn(`WARNING: ${emailWarning}`);
  const logMismatch = logRetentionMismatch();
  if (logMismatch) console.warn(logMismatch);
  const missing = missingPrivacyOperatorSettings();
  if (missing.length > 0) {
    console.warn(
      `Privacy notice incomplete: ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not set. `
        + 'The /privacy page cannot name the operator (the data controller) or how to reach them; set them '
        + '(or PRIVACY_POLICY_URL to your own policy) — see README.md "Privacy / GDPR".',
    );
  }
  if (!config.TERMS_GOVERNING_LAW || !config.TERMS_JURISDICTION) {
    console.warn(
      'Terms of Use incomplete: set TERMS_GOVERNING_LAW and TERMS_JURISDICTION (the /terms page names the governing '
        + 'law and the competent courts), and have the terms reviewed by a lawyer — see README.md "Terms of Use".',
    );
  }
}
