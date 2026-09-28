import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const backendRoot = resolve(import.meta.dirname, '..');

// config.ts validates at import time and exits the process, so it is exercised
// in a child process (tsx is a dev dependency).
function bootConfig(env: Record<string, string>) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', "import { config } from './src/config.ts'; console.log(JSON.stringify(config))"],
    {
      cwd: backendRoot,
      env: { ...process.env, NODE_ENV: 'test', ...env },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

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

  it('rejects a non-PostgreSQL DATABASE_URL such as the former SQLite file URL', () => {
    const run = bootConfig({ DATABASE_URL: 'file:./dev.db' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('DATABASE_URL');
  });

  it('treats empty values from a copied .env.example as unset', () => {
    const run = bootConfig({ ACCESS_TOKEN_TTL: '', COOKIE_SECURE: '', ALLOW_OPEN_RESEARCHER_SIGNUP: '', RESEARCHER_SIGNUP_CODE: '' });
    expect(run.status).toBe(0);
    const config = JSON.parse(run.stdout.trim().split('\n').pop()!);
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
    const config = JSON.parse(run.stdout.trim().split('\n').pop()!);
    // A bare number is seconds for jsonwebtoken only when it is numeric.
    expect(config).toMatchObject({ ACCESS_TOKEN_TTL: 900, COOKIE_SECURE: true, ALLOW_OPEN_RESEARCHER_SIGNUP: false });
  });
});
