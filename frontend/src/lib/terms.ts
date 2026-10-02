/**
 * The Terms of Use (API-CONTRACT.md "Terms of Use"): the version of the text
 * this build shows (`lib/i18n/terms/`), mirrored from the backend's
 * `modules/account/terms.ts` (the backend test `terms.test.ts` keeps them
 * equal). Bump both, with the text, when the terms change in substance:
 * every signed-in account then accepts the new version (`TermsGate`).
 *
 * The text has clauses for the optional Google services the operator may
 * enable (reCAPTCHA, Google Analytics), so the version in force is
 * `TERMS_VERSION` plus one suffix per enabled service (`termsVersionFor`):
 * turning a service on asks every account to accept the terms again.
 */
export const TERMS_VERSION = '2026-10-02'

/** The optional services whose clauses the terms include. */
export interface TermsServices {
  recaptcha: boolean
  analytics: boolean
}

/** The version of the terms as they read with `services` (the backend's `termsVersionFor`). */
export function termsVersionFor(services: TermsServices): string {
  return `${TERMS_VERSION}${services.recaptcha ? '+recaptcha' : ''}${services.analytics ? '+analytics' : ''}`
}

/** The services a server runs, from its capabilities. */
export function termsServicesOf(capabilities: { recaptchaSiteKey: string; gaMeasurementId: string }): TermsServices {
  return { recaptcha: Boolean(capabilities.recaptchaSiteKey), analytics: Boolean(capabilities.gaMeasurementId) }
}

/**
 * The version this page shows given the server's capabilities: with them, the
 * text plus the server's services; without them (unreachable), the text alone
 * — the server refuses a wrong one (`409 TERMS_CHANGED`) and the page reloads.
 */
export function termsVersionShown(capabilities: { recaptchaSiteKey: string; gaMeasurementId: string } | null): string {
  return capabilities ? termsVersionFor(termsServicesOf(capabilities)) : TERMS_VERSION
}

export const TERMS_ERROR_CODES = {
  /** 403 on a state-changing request before the account accepted the version in force. */
  notAccepted: 'TERMS_NOT_ACCEPTED',
  /** 409 on registration or acceptance of another version (the page is older than the terms: reload). */
  changed: 'TERMS_CHANGED',
} as const

/** The account accepted `version` (the version this page shows). */
export function acceptedCurrentTerms(user: { termsVersion?: string | null } | null | undefined, version: string): boolean {
  return user?.termsVersion === version
}

/**
 * Fired on `window` when the API refused a request because the account has
 * not accepted the terms in force (403 TERMS_NOT_ACCEPTED). The terms gate
 * then asks for them — or, when this page is older than the server's terms,
 * to reload it.
 */
export const TERMS_REQUIRED_EVENT = 'auth:terms-required'
