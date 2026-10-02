import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { BuildAppOptions } from '../../src/app.js';
import { TERMS_VERSION } from '../../src/modules/account/terms.js';

// Registration and password changes hash at BCRYPT_ROUNDS; the default cost
// (12) would add ~250 ms per call. Set before the app (and config) loads.
process.env.BCRYPT_ROUNDS ??= '4';

export const REFRESH_COOKIE = 'yeh_refresh';
export const SESSION_HEADERS = { 'x-yeh-session': '1' } as const;

/** Builds the real application with explicit options (e.g. rate limiting on). */
export async function buildTestAppWith(options: BuildAppOptions): Promise<FastifyInstance> {
  const { buildApp } = await import('../../src/app.js');
  const app = await buildApp(options);
  await app.ready();
  return app;
}

export interface RegisterBody {
  email: string;
  password: string;
  accountType: 'researcher' | 'participant';
  /** Researchers only (a participant sending them gets a 400). */
  handle?: string;
  displayName?: string;
  researcherSignupCode?: string;
  /** The required "I have read the privacy notice" box (`true`). */
  privacyNoticeAcknowledged?: boolean;
  /** The required "I accept the Terms of Use" box: the version the form showed. */
  termsVersion?: string;
  /** Participants only: "may contact me again for future studies". */
  contactAgain?: boolean;
  /** Participants only: the study link's language (the email confirmation's language). */
  language?: string;
  /** reCAPTCHA's token (checked only when the test turned reCAPTCHA on). */
  captchaToken?: string;
}

/** A valid registration: researchers get a handle and display name, participants credentials only. */
export function registerBody(overrides: Partial<RegisterBody> = {}): RegisterBody {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
  const accountType = overrides.accountType ?? 'participant';
  return {
    email: `${suffix}@example.test`,
    password: 'password123',
    accountType,
    privacyNoticeAcknowledged: true,
    termsVersion: TERMS_VERSION,
    ...(accountType === 'researcher' ? { handle: `h_${suffix}`, displayName: `User ${suffix}` } : {}),
    ...overrides,
  };
}

export async function registerUser(app: FastifyInstance, overrides: Partial<RegisterBody> = {}) {
  const body = registerBody(overrides);
  const response = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: body });
  return { response, body, refreshToken: refreshCookie(response)?.value ?? null };
}

export async function loginUser(app: FastifyInstance, email: string, password: string) {
  const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });
  return { response, refreshToken: refreshCookie(response)?.value ?? null };
}

export function refreshCookie(response: LightMyRequestResponse) {
  return response.cookies.find((cookie) => cookie.name === REFRESH_COOKIE);
}

/** Raw Set-Cookie line for the refresh cookie (attributes are asserted on it). */
export function refreshSetCookieHeader(response: LightMyRequestResponse): string | undefined {
  const raw = response.headers['set-cookie'];
  const lines = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return lines.find((line) => line.startsWith(`${REFRESH_COOKIE}=`));
}

export function cookieHeader(refreshToken: string) {
  return { cookie: `${REFRESH_COOKIE}=${refreshToken}` };
}

export function refreshSession(
  app: FastifyInstance,
  refreshToken: string | null,
  headers: Record<string, string> = { ...SESSION_HEADERS },
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/refresh',
    headers: { ...headers, ...(refreshToken ? cookieHeader(refreshToken) : {}) },
  });
}

export function logoutSession(
  app: FastifyInstance,
  refreshToken: string | null,
  headers: Record<string, string> = { ...SESSION_HEADERS },
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/logout',
    headers: { ...headers, ...(refreshToken ? cookieHeader(refreshToken) : {}) },
  });
}

export const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });
