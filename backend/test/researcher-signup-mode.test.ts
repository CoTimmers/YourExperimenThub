import { afterEach, describe, expect, it, vi } from 'vitest';

process.env.BCRYPT_ROUNDS ??= '4';

type ConfigModule = typeof import('../src/config.js');

async function modeWith(overrides: { isProd?: boolean; config?: Partial<ConfigModule['config']> }) {
  vi.resetModules();
  vi.doMock('../src/config.js', async (importOriginal) => {
    const actual = await importOriginal<ConfigModule>();
    return {
      ...actual,
      isProd: overrides.isProd ?? actual.isProd,
      config: { ...actual.config, ...(overrides.config ?? {}) },
    };
  });
  const { researcherSignupMode } = await import('../src/modules/auth/routes.js');
  return researcherSignupMode();
}

describe('researcherSignupMode', () => {
  afterEach(() => {
    vi.doUnmock('../src/config.js');
    vi.resetModules();
  });

  it('is open outside production when no code is configured', async () => {
    await expect(modeWith({ isProd: false })).resolves.toBe('open');
  });

  it('is closed in production by default', async () => {
    await expect(modeWith({ isProd: true })).resolves.toBe('closed');
  });

  it('is open in production when ALLOW_OPEN_RESEARCHER_SIGNUP is set', async () => {
    await expect(modeWith({ isProd: true, config: { ALLOW_OPEN_RESEARCHER_SIGNUP: true } })).resolves.toBe('open');
  });

  it('is code whenever RESEARCHER_SIGNUP_CODE is configured', async () => {
    await expect(modeWith({ isProd: false, config: { RESEARCHER_SIGNUP_CODE: 'a-long-enough-code' } })).resolves.toBe('code');
    await expect(
      modeWith({ isProd: true, config: { RESEARCHER_SIGNUP_CODE: 'a-long-enough-code', ALLOW_OPEN_RESEARCHER_SIGNUP: true } }),
    ).resolves.toBe('code');
  });
});
