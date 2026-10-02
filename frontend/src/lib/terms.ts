/**
 * The Terms of Use (API-CONTRACT.md "Terms of Use"): the version whose text
 * this build shows (`lib/i18n/terms/`), mirrored from the backend's
 * `modules/account/terms.ts` (the backend test `terms.test.ts` keeps them
 * equal). Bump both, with the text, when the terms change in substance:
 * every signed-in account then accepts the new version (`TermsGate`).
 */
export const TERMS_VERSION = '2026-10-01'

export const TERMS_ERROR_CODES = {
  /** 403 on a state-changing request before the account accepted the version in force. */
  notAccepted: 'TERMS_NOT_ACCEPTED',
  /** 409 on registration or acceptance of another version (the page is older than the terms: reload). */
  changed: 'TERMS_CHANGED',
} as const

/** The account accepted the terms this build shows. */
export function acceptedCurrentTerms(user: { termsVersion?: string | null } | null | undefined): boolean {
  return user?.termsVersion === TERMS_VERSION
}

/**
 * Fired on `window` when the API refused a request because the account has
 * not accepted the terms in force (403 TERMS_NOT_ACCEPTED). The terms gate
 * then asks for them — or, when this page is older than the server's terms,
 * to reload it.
 */
export const TERMS_REQUIRED_EVENT = 'auth:terms-required'
