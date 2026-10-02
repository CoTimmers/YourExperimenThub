import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config.js';
import { readExternalResponseJson } from './http-response.js';

/*
 * Google reCAPTCHA v3 (README.md "Optional Google services"): an invisible,
 * score-based check of registration and "Forgot your password?", off unless
 * the operator sets RECAPTCHA_SITE_KEY and RECAPTCHA_SECRET_KEY. The web app
 * loads Google's script on those two pages only and sends the token it gets
 * (`captchaToken`); the API asks Google's siteverify about it before doing
 * anything else. The secret goes to Google only, the token is never logged
 * (lib/logging.ts), and the client's IP address is not passed on (siteverify's
 * `remoteip` is optional).
 */

export const RECAPTCHA_VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';
/** Google answers in well under a second; past this the check counts as unavailable. */
export const RECAPTCHA_VERIFY_TIMEOUT_MS = 5_000;

/** The action each protected form names when it asks for a token (checked against Google's answer). */
export const CAPTCHA_ACTIONS = {
  register: 'register',
  forgotPassword: 'forgot_password',
} as const;
export type CaptchaAction = (typeof CAPTCHA_ACTIONS)[keyof typeof CAPTCHA_ACTIONS];

export function recaptchaEnabled(): boolean {
  return Boolean(config.RECAPTCHA_SITE_KEY && config.RECAPTCHA_SECRET_KEY);
}

/**
 * `passed`: a person (or reCAPTCHA is off); `failed`: no token, a token Google
 * refused, another form's or another site's token, or a score below
 * RECAPTCHA_MIN_SCORE; `unavailable`: Google could not be asked (network,
 * timeout, an error answer, or a secret key Google refuses).
 */
export type CaptchaOutcome = 'passed' | 'failed' | 'unavailable';

interface SiteverifyAnswer {
  success?: unknown;
  score?: unknown;
  action?: unknown;
  hostname?: unknown;
  'error-codes'?: unknown;
}

/** Google refusing the secret is the operator's configuration, not the visitor's fault. */
const CONFIGURATION_ERRORS = new Set(['missing-input-secret', 'invalid-input-secret']);

function expectedHostname(): string {
  return new URL(config.PUBLIC_APP_URL).hostname.toLowerCase();
}

/** Asks Google whether `token` was issued for `action` on this site to a likely person. */
export async function verifyCaptcha(token: string | undefined, action: CaptchaAction, log: FastifyBaseLogger): Promise<CaptchaOutcome> {
  if (!recaptchaEnabled()) return 'passed';
  if (!token) {
    log.info({ action, reason: 'no token' }, 'captcha check failed');
    return 'failed';
  }
  let answer: SiteverifyAnswer;
  try {
    const response = await fetch(RECAPTCHA_VERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ secret: config.RECAPTCHA_SECRET_KEY, response: token }),
      signal: AbortSignal.timeout(RECAPTCHA_VERIFY_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!response.ok) {
      log.warn({ action, status: response.status }, 'captcha check unavailable: Google answered with an error');
      return 'unavailable';
    }
    answer = await readExternalResponseJson<SiteverifyAnswer>(response, 64 * 1024);
  } catch (err) {
    // Never the error's own text or the request: it would carry the secret.
    const reason = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError') ? 'no answer in time' : 'network error or malformed answer';
    log.warn({ action, reason }, 'captcha check unavailable');
    return 'unavailable';
  }
  const errorCodes = Array.isArray(answer['error-codes']) ? answer['error-codes'].filter((code): code is string => typeof code === 'string') : [];
  if (answer.success !== true) {
    if (errorCodes.some((code) => CONFIGURATION_ERRORS.has(code))) {
      log.error({ action, errorCodes }, 'captcha check unavailable: Google refuses RECAPTCHA_SECRET_KEY (check the reCAPTCHA keys)');
      return 'unavailable';
    }
    log.info({ action, reason: 'token refused', errorCodes }, 'captcha check failed');
    return 'failed';
  }
  if (answer.action !== action) {
    log.info({ action, reason: 'another action', tokenAction: typeof answer.action === 'string' ? answer.action.slice(0, 100) : null }, 'captcha check failed');
    return 'failed';
  }
  const hostname = typeof answer.hostname === 'string' ? answer.hostname.toLowerCase() : '';
  if (hostname !== expectedHostname()) {
    log.info({ action, reason: 'another site', tokenHostname: hostname.slice(0, 255) }, 'captcha check failed');
    return 'failed';
  }
  const score = typeof answer.score === 'number' && Number.isFinite(answer.score) ? answer.score : -1;
  if (score < config.RECAPTCHA_MIN_SCORE) {
    log.info({ action, reason: 'low score', score }, 'captcha check failed');
    return 'failed';
  }
  return 'passed';
}
