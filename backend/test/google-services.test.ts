import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { normalizePlatformCapabilities } from '../../frontend/src/lib/platformCapabilities.ts';
import { termsVersionFor as frontendTermsVersionFor } from '../../frontend/src/lib/terms.ts';
import { TERMS_VERSION, termsVersionFor } from '../src/modules/account/terms.js';
import { createTestUser } from './helpers/integration.js';
import { buildTestAppWith, registerBody } from './helpers/session.js';

// The optional Google services (README.md "Optional Google services"): off by
// default and inert (no siteverify call, nothing in the capabilities, the
// Terms' plain version); reCAPTCHA v3 on registration and "Forgot your
// password?" when both keys are set, against a mocked siteverify; the version
// of the Terms of Use in force carries the enabled services, so turning one
// on asks every account to accept the terms again.

const SITE_KEY = 'test-recaptcha-site-key-000000000000';
const SECRET_KEY = 'test-recaptcha-secret-key-00000000000';
const GA_ID = 'G-TEST000000';
const TOKEN = 'test-recaptcha-token-from-the-browser';
const SITEVERIFY = 'https://www.google.com/recaptcha/api/siteverify';

type Config = typeof import('../src/config.js')['config'];
type Prisma = typeof import('../src/lib/prisma.js')['prisma'];

let app: FastifyInstance;
let config: Config;
let prisma: Prisma;
const logLines: string[] = [];

beforeAll(async () => {
  app = await buildTestAppWith({
    logStream: new Writable({
      write(chunk, _encoding, done) {
        logLines.push(...String(chunk).split('\n').filter(Boolean));
        done();
      },
    }),
  });
  ({ config } = await import('../src/config.js'));
  ({ prisma } = await import('../src/lib/prisma.js'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  config.RECAPTCHA_SITE_KEY = '';
  config.RECAPTCHA_SECRET_KEY = '';
  config.RECAPTCHA_MIN_SCORE = 0.5;
  config.GA_MEASUREMENT_ID = '';
});

afterAll(async () => {
  await app.close();
  // Whatever happened, neither the secret nor a token reached a log line.
  const logs = logLines.join('\n');
  expect(logs).not.toContain(SECRET_KEY);
  expect(logs).not.toContain(TOKEN);
});

function enableRecaptcha() {
  config.RECAPTCHA_SITE_KEY = SITE_KEY;
  config.RECAPTCHA_SECRET_KEY = SECRET_KEY;
}

/** siteverify answering `answer` (or failing as `answer` says); records the requests. */
function mockSiteverify(answer: Record<string, unknown> | { status: number } | Error) {
  const requests: Array<{ url: string; body: URLSearchParams }> = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: new URLSearchParams(String(init?.body ?? '')) });
    if (answer instanceof Error) throw answer;
    if ('status' in answer && typeof answer.status === 'number') return new Response('oops', { status: answer.status });
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, requests };
}

const human = (action: string) => ({ success: true, score: 0.9, action, hostname: 'localhost', challenge_ts: new Date().toISOString() });

const capabilities = async () => (await app.inject({ method: 'GET', url: '/api/v1/capabilities' })).json() as Record<string, unknown> & { terms: { version: string } };
const register = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/v1/auth/register', payload });
const forgot = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', payload });

describe('off by default', () => {
  it('publishes nothing, asks Google nothing and keeps the plain Terms version', async () => {
    const { fetchMock } = mockSiteverify(human('register'));
    const caps = await capabilities();
    expect(caps).toMatchObject({ recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION } });
    expect(normalizePlatformCapabilities(caps)).toMatchObject({ recaptchaSiteKey: '', gaMeasurementId: '' });

    const created = await register(registerBody() as unknown as Record<string, unknown>);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().user.termsVersion).toBe(TERMS_VERSION);
    expect((await forgot({ email: 'nobody@example.test' })).statusCode).toBe(202);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('reCAPTCHA on registration', () => {
  const recaptchaVersion = `${TERMS_VERSION}+recaptcha`;

  it('publishes the site key (never the secret) and the Terms version with the service', async () => {
    enableRecaptcha();
    const caps = await capabilities();
    expect(caps.recaptchaSiteKey).toBe(SITE_KEY);
    expect(JSON.stringify(caps)).not.toContain(SECRET_KEY);
    expect(caps.terms.version).toBe(recaptchaVersion);
  });

  it('creates the account when Google vouches for a token of this form and this site, without the client address', async () => {
    enableRecaptcha();
    for (const accountType of ['participant', 'researcher'] as const) {
      const { requests } = mockSiteverify(human('register'));
      const body = registerBody({ accountType, termsVersion: recaptchaVersion, captchaToken: TOKEN });
      const created = await register(body as unknown as Record<string, unknown>);
      expect(created.statusCode, created.body).toBe(201);
      expect(created.json().user.termsVersion).toBe(recaptchaVersion);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.url).toBe(SITEVERIFY);
      expect(Object.fromEntries(requests[0]!.body)).toEqual({ secret: SECRET_KEY, response: TOKEN });
    }
  });

  it('refuses a missing token, a refused token, a low score, another form\'s or another site\'s token — before anything else', async () => {
    enableRecaptcha();
    const taken = await createTestUser();
    const cases: Array<[string, Record<string, unknown> | null]> = [
      ['no token', null],
      ['refused', { success: false, 'error-codes': ['invalid-input-response'] }],
      ['low score', { ...human('register'), score: 0.3 }],
      ['no score', { success: true, action: 'register', hostname: 'localhost' }],
      ['another form', human('forgot_password')],
      ['another site', { ...human('register'), hostname: 'evil.example' }],
    ];
    for (const [label, answer] of cases) {
      const { fetchMock } = mockSiteverify(answer ?? human('register'));
      const body = registerBody({ termsVersion: recaptchaVersion, ...(answer ? { captchaToken: TOKEN } : {}) });
      const refused = await register(body as unknown as Record<string, unknown>);
      expect(refused.statusCode, label).toBe(400);
      expect(refused.json().error.code, label).toBe('CAPTCHA_FAILED');
      expect(await prisma.user.count({ where: { email: body.email } }), label).toBe(0);
      if (!answer) expect(fetchMock, label).not.toHaveBeenCalled();
      // Checked first: neither a taken address nor a stale terms version is revealed to a failed check.
      const takenEmail = await register({ ...body, email: taken.email, termsVersion: '2000-01-01' });
      expect(takenEmail.json().error.code, label).toBe('CAPTCHA_FAILED');
    }
    // The threshold is the operator's.
    config.RECAPTCHA_MIN_SCORE = 0.2;
    mockSiteverify({ ...human('register'), score: 0.3 });
    expect((await register(registerBody({ termsVersion: recaptchaVersion, captchaToken: TOKEN }) as unknown as Record<string, unknown>)).statusCode).toBe(201);
  });

  it('fails closed when Google cannot be asked: no answer in time, an error, a refused secret', async () => {
    enableRecaptcha();
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    for (const answer of [timeout, new TypeError('fetch failed'), { status: 500 }, { success: false, 'error-codes': ['invalid-input-secret'] }]) {
      mockSiteverify(answer);
      const body = registerBody({ termsVersion: recaptchaVersion, captchaToken: TOKEN });
      const refused = await register(body as unknown as Record<string, unknown>);
      expect(refused.statusCode, JSON.stringify(answer)).toBe(503);
      expect(refused.json().error.code).toBe('CAPTCHA_UNAVAILABLE');
      expect(await prisma.user.count({ where: { email: body.email } })).toBe(0);
    }
  });

  it('accepts no oversized token', async () => {
    enableRecaptcha();
    mockSiteverify(human('register'));
    const response = await register(registerBody({ termsVersion: recaptchaVersion, captchaToken: 'x'.repeat(10_001) }) as unknown as Record<string, unknown>);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION');
  });
});

describe('reCAPTCHA on "Forgot your password?"', () => {
  it('answers 202 for a vouched token, 400 otherwise — the same whether or not an account exists', async () => {
    enableRecaptcha();
    const user = await createTestUser();
    for (const email of [user.email, 'nobody-here@example.test']) {
      mockSiteverify(human('forgot_password'));
      expect((await forgot({ email, captchaToken: TOKEN })).statusCode, email).toBe(202);
      for (const answer of [human('register'), { ...human('forgot_password'), score: 0.1 }]) {
        mockSiteverify(answer);
        const refused = await forgot({ email, captchaToken: TOKEN });
        expect(refused.statusCode, email).toBe(400);
        expect(refused.json().error.code).toBe('CAPTCHA_FAILED');
      }
      const missing = await forgot({ email });
      expect(missing.json().error.code).toBe('CAPTCHA_FAILED');
    }
  });

  it('goes on when Google cannot be asked (the answer stays the same 202)', async () => {
    enableRecaptcha();
    const user = await createTestUser();
    mockSiteverify(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    expect((await forgot({ email: user.email, captchaToken: TOKEN })).statusCode).toBe(202);
    const emails = await import('../src/modules/auth/account-emails.js');
    await emails.waitForAccountEmails();
    expect(emails.devEmailLinks.recent.some((entry) => entry.to === user.email && entry.purpose === 'password_reset')).toBe(true);
  });
});

describe('the Terms of Use carry the enabled services', () => {
  it('names the version with one suffix per service, the same in the web app', () => {
    for (const recaptcha of [false, true]) {
      for (const analytics of [false, true]) {
        expect(frontendTermsVersionFor({ recaptcha, analytics })).toBe(termsVersionFor({ recaptcha, analytics }));
      }
    }
    expect(termsVersionFor({ recaptcha: false, analytics: false })).toBe(TERMS_VERSION);
    expect(termsVersionFor({ recaptcha: true, analytics: true })).toBe(`${TERMS_VERSION}+recaptcha+analytics`);
  });

  it('asks every account to accept the terms again when the operator turns Google Analytics on', async () => {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const rename = () => app.inject({ method: 'PATCH', url: '/api/v1/channels/me', headers: researcher.headers, payload: { displayName: 'Renamed lab' } });
    const accept = (version: string) => app.inject({ method: 'POST', url: '/api/v1/account/terms', headers: researcher.headers, payload: { version } });
    expect((await rename()).statusCode).toBe(200);

    config.GA_MEASUREMENT_ID = GA_ID;
    const caps = await capabilities();
    expect(caps.gaMeasurementId).toBe(GA_ID);
    expect(caps.terms.version).toBe(`${TERMS_VERSION}+analytics`);
    const refused = await rename();
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('TERMS_NOT_ACCEPTED');
    // The plain version is no longer the one in force.
    expect((await accept(TERMS_VERSION)).json().error.code).toBe('TERMS_CHANGED');
    const accepted = await accept(`${TERMS_VERSION}+analytics`);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json().user.termsVersion).toBe(`${TERMS_VERSION}+analytics`);
    expect((await rename()).statusCode).toBe(200);

    // Turned off again: the text changed back, so it is asked again too.
    config.GA_MEASUREMENT_ID = '';
    expect((await rename()).statusCode).toBe(403);
  });
});
