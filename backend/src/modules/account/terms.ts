// The Terms of Use (API-CONTRACT.md "Terms of Use"; the text is the web app's
// /terms page, frontend/src/lib/i18n/terms/). Imports nothing but lib/errors:
// plugins/auth.ts imports it.
//
// TERMS_VERSION names the text in force. Bump it (a date) whenever the text
// changes in substance, together with the frontend's `lib/terms.ts` (the
// backend test `terms.test.ts` keeps them equal): every signed-in account
// must then accept the new version before its next state-changing request.

import { AppError } from '../../lib/errors.js';

/** The version of the Terms of Use in force (the web app's `TERMS_VERSION`). */
export const TERMS_VERSION = '2026-10-01';

export const TERMS_ERROR_CODES = {
  // 403 on any state-changing request of an account that has not accepted
  // TERMS_VERSION, except accepting it, deleting the account, changing its
  // contact consent (PATCH /account) or its password, and asking for a new
  // email confirmation link (plugins/auth.ts TERMS_EXEMPT_ROUTES). Reads —
  // the account's data export included — and the cookie routes (sign-out,
  // session refresh) are never refused.
  notAccepted: 'TERMS_NOT_ACCEPTED',
  // 409 on registration or acceptance naming another version than the one in
  // force (the page was loaded before the terms changed: reload it).
  changed: 'TERMS_CHANGED',
} as const;

/** The `termsVersion` sent with a registration or an acceptance (the version the person read). */
export const TERMS_VERSION_MAX_LENGTH = 40;

/** Whether an account's accepted version is the one in force. */
export function termsAccepted(acceptedVersion: string | null | undefined): boolean {
  return acceptedVersion === TERMS_VERSION;
}

/** `409 TERMS_CHANGED`: the person read another version than the one in force (reload the page). */
export const termsChanged = () => new AppError(
  409,
  TERMS_ERROR_CODES.changed,
  'The Terms of Use have changed since this page was loaded. Reload the page and read the current version.',
);
