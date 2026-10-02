import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';

// Every test boots config.ts in one or more child processes (node + tsx, a few
// seconds each while the whole suite runs in parallel): up to six in one test,
// more than the suite's 20 s unit-test default allows on a loaded machine.
vi.setConfig({ testTimeout: 90_000 });

const backendRoot = resolve(import.meta.dirname, '..');
// An empty working directory: config.ts loads `.env` from the cwd whenever
// NODE_ENV is not `test`, and a developer's backend/.env must not decide
// these outcomes.
const emptyCwd = mkdtempSync(join(tmpdir(), 'yeh-config-boot-'));
afterAll(() => rmSync(emptyCwd, { recursive: true, force: true }));

const tsxLoader = pathToFileURL(join(backendRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const configModule = pathToFileURL(join(backendRoot, 'src', 'config.ts')).href;
const STRONG_SECRET = 'a'.repeat(48);
const STRONG_DATA_KEY = 'b'.repeat(48);

// config.ts validates at import time and exits the process, so it is exercised
// in a child process (tsx is a dev dependency). `env` values of `undefined`
// remove the variable (e.g. NODE_ENV, to exercise the unset default).
function bootConfig(env: Record<string, string | undefined>) {
  const childEnv: Record<string, string | undefined> = { ...process.env, NODE_ENV: 'test', ...env };
  for (const [key, value] of Object.entries(childEnv)) if (value === undefined) delete childEnv[key];
  const result = spawnSync(
    process.execPath,
    ['--import', tsxLoader, '--input-type=module', '-e', `import { config } from '${configModule}'; console.log(JSON.stringify(config))`],
    {
      cwd: emptyCwd,
      env: childEnv as NodeJS.ProcessEnv,
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const bootedConfig = (run: ReturnType<typeof bootConfig>) => JSON.parse(run.stdout.trim().split('\n').pop()!);

describe('environment validation at boot', () => {
  it('rejects an unparseable ACCESS_TOKEN_TTL', () => {
    const run = bootConfig({ ACCESS_TOKEN_TTL: 'soon' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('ACCESS_TOKEN_TTL');
  });

  it('rejects a RESEARCHER_SIGNUP_CODE shorter than 12 characters', () => {
    const run = bootConfig({ RESEARCHER_SIGNUP_CODE: 'short' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RESEARCHER_SIGNUP_CODE');
  });

  it('bounds the large study saves parsed at once (default 2; 1 on a small host)', () => {
    expect(bootedConfig(bootConfig({})).RESEARCH_MAX_CONCURRENT_LARGE_SAVES).toBe(2);
    expect(bootedConfig(bootConfig({ RESEARCH_MAX_CONCURRENT_LARGE_SAVES: '1' })).RESEARCH_MAX_CONCURRENT_LARGE_SAVES).toBe(1);
    const run = bootConfig({ RESEARCH_MAX_CONCURRENT_LARGE_SAVES: '0' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RESEARCH_MAX_CONCURRENT_LARGE_SAVES');
  });

  it('rejects a non-PostgreSQL DATABASE_URL such as a file URL', () => {
    const run = bootConfig({ DATABASE_URL: 'file:./dev.db' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('DATABASE_URL');
  });

  it('treats empty values from a copied .env.example as unset', () => {
    const run = bootConfig({ ACCESS_TOKEN_TTL: '', COOKIE_SECURE: '', ALLOW_OPEN_RESEARCHER_SIGNUP: '', RESEARCHER_SIGNUP_CODE: '' });
    expect(run.status).toBe(0);
    const config = bootedConfig(run);
    expect(config).toMatchObject({
      ACCESS_TOKEN_TTL: '15m',
      COOKIE_SECURE: false,
      ALLOW_OPEN_RESEARCHER_SIGNUP: false,
      RESEARCHER_SIGNUP_CODE: '',
    });
  });

  it('accepts valid values and derives COOKIE_SECURE from NODE_ENV', () => {
    const run = bootConfig({ ACCESS_TOKEN_TTL: '900', RESEARCHER_SIGNUP_CODE: 'long-enough-code', COOKIE_SECURE: 'yes' });
    expect(run.status).toBe(0);
    const config = bootedConfig(run);
    // A bare number is seconds for jsonwebtoken only when it is numeric.
    expect(config).toMatchObject({ ACCESS_TOKEN_TTL: 900, COOKIE_SECURE: true, ALLOW_OPEN_RESEARCHER_SIGNUP: false });
  });
});

describe('video uploads switch (VIDEO_UPLOADS_ENABLED)', () => {
  it('is off when unset or empty, in every environment', () => {
    for (const [NODE_ENV, VIDEO_UPLOADS_ENABLED] of [['test', undefined], ['development', ''], [undefined, undefined]] as const) {
      const run = bootConfig({ NODE_ENV, VIDEO_UPLOADS_ENABLED, JWT_SECRET: STRONG_SECRET, DATA_KEY_SECRET: STRONG_DATA_KEY });
      expect(run.status, `${NODE_ENV}`).toBe(0);
      expect(bootedConfig(run).VIDEO_UPLOADS_ENABLED).toBe(false);
    }
  });

  it('accepts the usual boolean spellings and refuses anything else', () => {
    expect(bootedConfig(bootConfig({ VIDEO_UPLOADS_ENABLED: 'true' })).VIDEO_UPLOADS_ENABLED).toBe(true);
    expect(bootedConfig(bootConfig({ VIDEO_UPLOADS_ENABLED: '1' })).VIDEO_UPLOADS_ENABLED).toBe(true);
    expect(bootedConfig(bootConfig({ VIDEO_UPLOADS_ENABLED: 'no' })).VIDEO_UPLOADS_ENABLED).toBe(false);
    const run = bootConfig({ VIDEO_UPLOADS_ENABLED: 'enabled' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('VIDEO_UPLOADS_ENABLED');
  });
});

describe('fail-closed defaults (NODE_ENV)', () => {
  it('treats an unset NODE_ENV as production and refuses the development JWT secret', () => {
    const run = bootConfig({ NODE_ENV: undefined, JWT_SECRET: undefined });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('FATAL: JWT_SECRET must be set to a strong value');
    expect(run.stderr).toContain('NODE_ENV is "production" (the default when unset)');
  });

  it('refuses a short JWT secret when NODE_ENV is unset or production', () => {
    for (const NODE_ENV of [undefined, '', 'production']) {
      const run = bootConfig({ NODE_ENV, JWT_SECRET: 'short-secret' });
      expect(run.status, String(NODE_ENV)).toBe(1);
      expect(run.stderr).toContain('JWT_SECRET');
    }
  });

  it('boots with production behaviour when NODE_ENV is unset and the secret is strong', () => {
    const run = bootConfig({ NODE_ENV: undefined, JWT_SECRET: STRONG_SECRET, DATA_KEY_SECRET: STRONG_DATA_KEY, COOKIE_SECURE: undefined });
    expect(run.status).toBe(0);
    // Secure refresh cookie; researcher sign-up and 500 details follow
    // isProd (derived from the same NODE_ENV).
    expect(bootedConfig(run)).toMatchObject({ NODE_ENV: 'production', COOKIE_SECURE: true, ALLOW_OPEN_RESEARCHER_SIGNUP: false });
  });

  it('accepts the development secret only when NODE_ENV is explicitly development or test', () => {
    for (const NODE_ENV of ['development', 'test']) {
      const run = bootConfig({ NODE_ENV, JWT_SECRET: undefined, DATA_KEY_SECRET: undefined });
      expect(run.status, NODE_ENV).toBe(0);
      expect(bootedConfig(run)).toMatchObject({
        NODE_ENV, JWT_SECRET: 'dev-only-secret-change-me', DATA_KEY_SECRET: 'dev-only-data-key-change-me',
      });
    }
  });

  it('requires in production a strong DATA_KEY_SECRET of its own, distinct from JWT_SECRET', () => {
    for (const DATA_KEY_SECRET of [undefined, '', 'dev-only-data-key-change-me', 'short-key', STRONG_SECRET]) {
      const run = bootConfig({ NODE_ENV: 'production', JWT_SECRET: STRONG_SECRET, DATA_KEY_SECRET });
      expect(run.status, String(DATA_KEY_SECRET)).toBe(1);
      expect(run.stderr).toContain('FATAL: DATA_KEY_SECRET must be set to a strong value');
    }
    const run = bootConfig({ NODE_ENV: 'production', JWT_SECRET: STRONG_SECRET, DATA_KEY_SECRET: STRONG_DATA_KEY });
    expect(run.status, run.stderr).toBe(0);
    expect(bootedConfig(run).DATA_KEY_SECRET).toBe(STRONG_DATA_KEY);
  });
});

describe('database pool sizing', () => {
  const url = 'postgresql://yeh:p%40ss@db.internal:5432/yourexperimenthub';

  it('appends connection_limit and pool_timeout (defaults 10 and 10) to DATABASE_URL', () => {
    const run = bootConfig({ DATABASE_URL: url, DATABASE_POOL_SIZE: undefined, DATABASE_POOL_TIMEOUT_SECONDS: undefined });
    expect(run.status).toBe(0);
    expect(bootedConfig(run).DATABASE_URL).toBe(`${url}?connection_limit=10&pool_timeout=10`);
  });

  it('uses DATABASE_POOL_SIZE / DATABASE_POOL_TIMEOUT_SECONDS and keeps existing query parameters', () => {
    const run = bootConfig({ DATABASE_URL: `${url}?schema=public`, DATABASE_POOL_SIZE: '4', DATABASE_POOL_TIMEOUT_SECONDS: '20' });
    expect(run.status).toBe(0);
    expect(bootedConfig(run).DATABASE_URL).toBe(`${url}?schema=public&connection_limit=4&pool_timeout=20`);
  });

  it('lets parameters already in the URL win', () => {
    const run = bootConfig({ DATABASE_URL: `${url}?connection_limit=5`, DATABASE_POOL_SIZE: '4' });
    expect(run.status).toBe(0);
    expect(bootedConfig(run).DATABASE_URL).toBe(`${url}?connection_limit=5&pool_timeout=10`);
    const both = bootConfig({ DATABASE_URL: `${url}?pool_timeout=3&connection_limit=7` });
    expect(bootedConfig(both).DATABASE_URL).toBe(`${url}?pool_timeout=3&connection_limit=7`);
  });

  it('rejects an out-of-range pool size and an unparseable URL', () => {
    expect(bootConfig({ DATABASE_POOL_SIZE: '0' }).status).toBe(1);
    const bad = bootConfig({ DATABASE_URL: 'postgresql://user:pa ss@host:notaport/db' });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('DATABASE_URL');
  });
});

describe('privacy notice operator (PRIVACY_*)', () => {
  const production = { NODE_ENV: 'production', JWT_SECRET: STRONG_SECRET, DATA_KEY_SECRET: STRONG_DATA_KEY };
  const unset = { PRIVACY_OPERATOR_NAME: undefined, PRIVACY_CONTACT_EMAIL: undefined, PRIVACY_POLICY_URL: undefined };

  it('warns at startup in production when the notice cannot name the operator', () => {
    const run = bootConfig({ ...production, ...unset });
    expect(run.status).toBe(0);
    expect(run.stderr).toContain('Privacy notice incomplete: PRIVACY_OPERATOR_NAME and PRIVACY_CONTACT_EMAIL are not set');
    const nameOnly = bootConfig({ ...production, ...unset, PRIVACY_OPERATOR_NAME: 'Example University' });
    expect(nameOnly.stderr).toContain('Privacy notice incomplete: PRIVACY_CONTACT_EMAIL is not set');
    // Outside production nobody is told off.
    expect(bootConfig({ ...unset }).stderr).not.toContain('Privacy notice incomplete');
  });

  it('is satisfied by the operator\'s name and contact, or by a link to their own policy', () => {
    const named = bootConfig({ ...production, PRIVACY_OPERATOR_NAME: 'Example University', PRIVACY_CONTACT_EMAIL: 'privacy@example.org' });
    expect(named.status).toBe(0);
    expect(named.stderr).not.toContain('Privacy notice incomplete');
    expect(bootedConfig(named)).toMatchObject({
      PRIVACY_OPERATOR_NAME: 'Example University', PRIVACY_CONTACT_EMAIL: 'privacy@example.org', PRIVACY_POLICY_URL: '',
    });
    const linked = bootConfig({ ...production, ...unset, PRIVACY_POLICY_URL: 'https://example.org/privacy' });
    expect(linked.stderr).not.toContain('Privacy notice incomplete');
    expect(bootedConfig(linked)).toMatchObject({ PRIVACY_OPERATOR_NAME: '', PRIVACY_CONTACT_EMAIL: '', PRIVACY_POLICY_URL: 'https://example.org/privacy' });
  });

  it('names the law and the courts of the Terms of Use as configured, and warns in production while they are unset', () => {
    const terms = { TERMS_GOVERNING_LAW: undefined, TERMS_JURISDICTION: undefined };
    expect(bootConfig({ ...production, ...terms }).stderr).toContain('Terms of Use incomplete: set TERMS_GOVERNING_LAW and TERMS_JURISDICTION');
    expect(bootConfig({ ...terms }).stderr).not.toContain('Terms of Use incomplete');
    const configured = bootConfig({ ...production, TERMS_GOVERNING_LAW: 'Belgium', TERMS_JURISDICTION: 'the courts of Brussels' });
    expect(configured.stderr).not.toContain('Terms of Use incomplete');
    expect(bootedConfig(configured)).toMatchObject({ TERMS_GOVERNING_LAW: 'Belgium', TERMS_JURISDICTION: 'the courts of Brussels' });
    expect(bootConfig({ TERMS_GOVERNING_LAW: 'x'.repeat(201) }).status).toBe(1);
  });

  it('refuses a malformed contact address or policy link', () => {
    const email = bootConfig({ PRIVACY_CONTACT_EMAIL: 'not an email' });
    expect(email.status).toBe(1);
    expect(email.stderr).toContain('PRIVACY_CONTACT_EMAIL');
    const url = bootConfig({ PRIVACY_POLICY_URL: 'javascript:alert(1)' });
    expect(url.status).toBe(1);
    expect(url.stderr).toContain('PRIVACY_POLICY_URL');
    // Empty values from a copied .env.example are unset.
    expect(bootConfig({ PRIVACY_CONTACT_EMAIL: '', PRIVACY_POLICY_URL: '' }).status).toBe(0);
  });

  it('states a backup retention of whole days, 30 unless configured', () => {
    expect(bootedConfig(bootConfig({ PRIVACY_BACKUP_RETENTION_DAYS: undefined })).PRIVACY_BACKUP_RETENTION_DAYS).toBe(30);
    expect(bootedConfig(bootConfig({ PRIVACY_BACKUP_RETENTION_DAYS: '' })).PRIVACY_BACKUP_RETENTION_DAYS).toBe(30);
    expect(bootedConfig(bootConfig({ PRIVACY_BACKUP_RETENTION_DAYS: '90' })).PRIVACY_BACKUP_RETENTION_DAYS).toBe(90);
    for (const value of ['0', '2.5', 'a month', '3651']) {
      const run = bootConfig({ PRIVACY_BACKUP_RETENTION_DAYS: value });
      expect(run.status, value).toBe(1);
      expect(run.stderr, value).toContain('PRIVACY_BACKUP_RETENTION_DAYS');
    }
  });

  it('states a log retention only when configured, and warns when size-based rotation cannot keep it', () => {
    expect(bootedConfig(bootConfig({ PRIVACY_LOG_RETENTION_DAYS: undefined })).PRIVACY_LOG_RETENTION_DAYS).toBeNull();
    expect(bootedConfig(bootConfig({ PRIVACY_LOG_RETENTION_DAYS: '' })).PRIVACY_LOG_RETENTION_DAYS).toBeNull();
    expect(bootedConfig(bootConfig({ PRIVACY_LOG_RETENTION_DAYS: '14' })).PRIVACY_LOG_RETENTION_DAYS).toBe(14);
    for (const value of ['0', '1.5', 'two weeks', '3651']) {
      expect(bootConfig({ PRIVACY_LOG_RETENTION_DAYS: value }).status, value).toBe(1);
    }
    const named = { ...production, PRIVACY_OPERATOR_NAME: 'Example University', PRIVACY_CONTACT_EMAIL: 'privacy@example.org' };
    const sizeBased = bootConfig({ ...named, PRIVACY_LOG_RETENTION_DAYS: '14', LOG_DRIVER: 'local' });
    expect(sizeBased.status).toBe(0);
    expect(sizeBased.stderr).toContain('server logs are kept at most 14 days, but LOG_DRIVER=local rotates container logs by size');
    for (const env of [{ LOG_DRIVER: 'journald' }, { LOG_DRIVER: undefined }, { LOG_DRIVER: 'local', PRIVACY_LOG_RETENTION_DAYS: undefined }]) {
      expect(bootConfig({ ...named, PRIVACY_LOG_RETENTION_DAYS: '14', ...env }).stderr, JSON.stringify(env)).not.toContain('LOG_DRIVER=');
    }
  });
});

describe('HTTPS and forwarded addresses', () => {
  it('makes the refresh cookie Secure for an https PUBLIC_APP_URL, and refuses to turn that off', () => {
    const development = { NODE_ENV: 'development', COOKIE_SECURE: undefined };
    expect(bootedConfig(bootConfig({ ...development, PUBLIC_APP_URL: 'http://localhost:5173' })).COOKIE_SECURE).toBe(false);
    expect(bootedConfig(bootConfig({ ...development, PUBLIC_APP_URL: 'https://yeh.example.org' })).COOKIE_SECURE).toBe(true);
    const refused = bootConfig({ ...development, PUBLIC_APP_URL: 'https://yeh.example.org', COOKIE_SECURE: 'false' });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('FATAL: COOKIE_SECURE=false while PUBLIC_APP_URL is an https address');
    // Plain-HTTP testing on another host name may still turn it off.
    expect(bootedConfig(bootConfig({ PUBLIC_APP_URL: 'http://10.0.0.5:8080', COOKIE_SECURE: 'false' })).COOKIE_SECURE).toBe(false);
  });

  it('trusts X-Forwarded-For only from listed proxy addresses or CIDR blocks', () => {
    expect(bootedConfig(bootConfig({ TRUST_PROXY: undefined })).TRUST_PROXY).toEqual(['127.0.0.1', '::1']);
    expect(bootedConfig(bootConfig({ TRUST_PROXY: ' 127.0.0.1, ::1 ,10.213.0.0/24,fd00::/8 ' })).TRUST_PROXY)
      .toEqual(['127.0.0.1', '::1', '10.213.0.0/24', 'fd00::/8']);
    for (const value of ['true', '1', 'loopback', '10.213.0.0/33', '10.0.0.0/8/1', ',']) {
      const run = bootConfig({ TRUST_PROXY: value });
      expect(run.status, value).toBe(1);
      expect(run.stderr, value).toContain('TRUST_PROXY');
    }
  });
});

describe('email delivery and the email confirmation requirement', () => {
  const production = { NODE_ENV: 'production', JWT_SECRET: STRONG_SECRET, DATA_KEY_SECRET: STRONG_DATA_KEY };

  it('requires confirmed researcher addresses unless explicitly turned off', () => {
    expect(bootedConfig(bootConfig({ EMAIL_VERIFICATION_REQUIRED: undefined })).EMAIL_VERIFICATION_REQUIRED).toBe(true);
    expect(bootedConfig(bootConfig({ EMAIL_VERIFICATION_REQUIRED: '' })).EMAIL_VERIFICATION_REQUIRED).toBe(true);
    expect(bootedConfig(bootConfig({ EMAIL_VERIFICATION_REQUIRED: 'false' })).EMAIL_VERIFICATION_REQUIRED).toBe(false);
    expect(bootConfig({ EMAIL_VERIFICATION_REQUIRED: 'sometimes' }).status).toBe(1);
  });

  it('warns loudly in production without a provider, and says what the operator can choose', () => {
    const required = bootConfig({ ...production, RESEND_API_KEY: undefined, EMAIL_VERIFICATION_REQUIRED: undefined });
    expect(required.status).toBe(0);
    expect(required.stderr).toContain('WARNING: EMAIL DELIVERY IS NOT CONFIGURED');
    expect(required.stderr).toContain('EMAIL_VERIFICATION_REQUIRED=false');
    const optOut = bootConfig({ ...production, RESEND_API_KEY: undefined, EMAIL_VERIFICATION_REQUIRED: 'false' });
    expect(optOut.stderr).toContain('researchers work without a confirmed address');
    const configured = bootConfig({ ...production, RESEND_API_KEY: 're_test_key' });
    expect(configured.stderr).not.toContain('EMAIL DELIVERY IS NOT CONFIGURED');
    // Development prints the links instead: no warning.
    expect(bootConfig({ NODE_ENV: 'development', RESEND_API_KEY: undefined }).stderr).not.toContain('EMAIL DELIVERY');
  });
});

describe('optional Google services', () => {
  const siteKey = 'test-recaptcha-site-key-000000000000';
  const secretKey = 'test-recaptcha-secret-key-00000000000';

  it('are off unless configured; reCAPTCHA needs both keys, Analytics a G- measurement ID', () => {
    expect(bootedConfig(bootConfig({ RECAPTCHA_SITE_KEY: '', RECAPTCHA_SECRET_KEY: '', GA_MEASUREMENT_ID: '' }))).toMatchObject({
      RECAPTCHA_SITE_KEY: '',
      RECAPTCHA_SECRET_KEY: '',
      RECAPTCHA_MIN_SCORE: 0.5,
      GA_MEASUREMENT_ID: '',
    });
    for (const half of [{ RECAPTCHA_SITE_KEY: siteKey }, { RECAPTCHA_SECRET_KEY: secretKey }]) {
      const run = bootConfig({ RECAPTCHA_SITE_KEY: '', RECAPTCHA_SECRET_KEY: '', ...half });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('set both RECAPTCHA_SITE_KEY and RECAPTCHA_SECRET_KEY');
    }
    expect(bootedConfig(bootConfig({ RECAPTCHA_SITE_KEY: siteKey, RECAPTCHA_SECRET_KEY: secretKey, RECAPTCHA_MIN_SCORE: '0.7', GA_MEASUREMENT_ID: 'G-AB12CD34EF' })))
      .toMatchObject({ RECAPTCHA_SITE_KEY: siteKey, RECAPTCHA_MIN_SCORE: 0.7, GA_MEASUREMENT_ID: 'G-AB12CD34EF' });
    for (const [name, value] of [['GA_MEASUREMENT_ID', 'UA-12345-1'], ['RECAPTCHA_MIN_SCORE', '1.5']] as const) {
      const run = bootConfig({ [name]: value });
      expect(run.status, value).toBe(1);
      expect(run.stderr, value).toContain(name);
    }
  });
});
