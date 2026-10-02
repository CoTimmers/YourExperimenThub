// The Terms of Use (API-CONTRACT.md "Terms of Use"; the text is the web app's
// /terms page, frontend/src/lib/i18n/terms/). Imports nothing but lib/errors
// (tests import it before they set the environment): the version in force,
// which reads the configuration, is terms-in-force.ts.
//
// TERMS_VERSION names the text. Bump it (a date) whenever the text changes in
// substance, together with the frontend's `lib/terms.ts` (the backend test
// `terms.test.ts` keeps them equal): every signed-in account must then accept
// the new version before its next state-changing request.
//
// The text has clauses that apply only where the operator enabled an optional
// Google service (reCAPTCHA, Google Analytics), so the version in force is
// TERMS_VERSION plus one suffix per enabled service — `2026-10-02+recaptcha`,
// `2026-10-02+recaptcha+analytics`: turning a service on (or off) later asks
// every account to accept the terms as they now read.

import { AppError } from '../../lib/errors.js';

/** The version of the text of the Terms of Use (the web app's `TERMS_VERSION`). */
export const TERMS_VERSION = '2026-10-02';

/** The optional services whose clauses the terms include. */
export interface TermsServices {
  recaptcha: boolean;
  analytics: boolean;
}

/** The version of the terms as they read with `services` (the web app's `termsVersionFor`). */
export function termsVersionFor(services: TermsServices): string {
  return `${TERMS_VERSION}${services.recaptcha ? '+recaptcha' : ''}${services.analytics ? '+analytics' : ''}`;
}

export const TERMS_ERROR_CODES = {
  // 403 on any state-changing request of an account that has not accepted
  // the version in force, except accepting it, deleting the account, changing its
  // contact consent (PATCH /account) or its password, and asking for a new
  // email confirmation link (plugins/auth.ts TERMS_EXEMPT_ROUTES). Reads —
  // the account's data export included — and the cookie routes (sign-out,
  // session refresh) are never refused.
  notAccepted: 'TERMS_NOT_ACCEPTED',
  // 409 on registration or acceptance naming another version than the one in
  // force (the page was loaded before the terms changed — or before the
  // operator turned an optional service on or off: reload it).
  changed: 'TERMS_CHANGED',
} as const;

/** The `termsVersion` sent with a registration or an acceptance (the version the person read). */
export const TERMS_VERSION_MAX_LENGTH = 40;

/** `409 TERMS_CHANGED`: the person read another version than the one in force (reload the page). */
export const termsChanged = () => new AppError(
  409,
  TERMS_ERROR_CODES.changed,
  'The Terms of Use have changed since this page was loaded. Reload the page and read the current version.',
);
