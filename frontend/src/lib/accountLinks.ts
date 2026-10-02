/**
 * Password reset and email confirmation links (API-CONTRACT.md "Auth").
 * Mirrors backend `modules/auth/schemas.ts` and `account-tokens.ts`
 * (drift-tested by the backend test `account-links.test.ts`).
 *
 * The links are `/reset-password[?lang=xx]#<token>` and
 * `/verify-email[?lang=xx]#<token>`: the token travels in the URL fragment,
 * which browsers never send to a server, and the pages strip it from the
 * address bar as soon as they have read it (no Referer, no history entry).
 */

export const AUTH_ERROR_CODES = {
  /** 403: creating or publishing a study, sending invitations, uploading a video, building an environment — confirm the address first. */
  emailNotVerified: 'EMAIL_NOT_VERIFIED',
  /** 503: this server cannot send email (password reset and confirmation are unavailable). */
  emailDeliveryUnavailable: 'EMAIL_DELIVERY_UNAVAILABLE',
  /** 400: the link is unknown, already used, replaced by a newer one, or expired. */
  invalidToken: 'INVALID_TOKEN',
  /** 403 on sign-in with the right password: an administrator suspended the account. */
  accountSuspended: 'ACCOUNT_SUSPENDED',
  /** 400 on registration and "Forgot your password?" (reCAPTCHA on): no token, or Google did not vouch for it. */
  captchaFailed: 'CAPTCHA_FAILED',
  /** 503 on registration (reCAPTCHA on): Google cannot be asked right now. */
  captchaUnavailable: 'CAPTCHA_UNAVAILABLE',
} as const

/** 32 random bytes, base64url. */
export const ACCOUNT_TOKEN_LENGTH = 43
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/

/** Pure: the token of a link's fragment (`#<token>`), or null. */
export function accountLinkToken(hash: string | undefined): string | null {
  const value = (hash ?? '').replace(/^#/, '').trim()
  return value.length === ACCOUNT_TOKEN_LENGTH && TOKEN_PATTERN.test(value) ? value : null
}
