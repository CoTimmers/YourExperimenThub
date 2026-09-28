import { INVITATION_TOKEN_LENGTH } from './experimentContract.ts'

/**
 * Invitation links carry the token in the URL fragment
 * (`/participant/invite#<token>`), which browsers never send to servers or
 * proxy logs. The legacy `/participant/invite/:token` path is still accepted.
 * Either form is captured once, stashed in sessionStorage (so it survives the
 * sign-in round trip), and stripped from the address bar.
 */

const PENDING_TOKEN_KEY = 'yeh.invitation.pendingToken'
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/

export function isPlausibleInvitationToken(value: string): boolean {
  return value.length >= INVITATION_TOKEN_LENGTH.min
    && value.length <= INVITATION_TOKEN_LENGTH.max
    && TOKEN_PATTERN.test(value)
}

/** Pure: pick the invitation token out of a location (fragment first, then the legacy path segment). */
export function extractInvitationToken(location: { hash?: string; pathToken?: string }): string | null {
  const fromHash = (location.hash ?? '').replace(/^#/, '').trim()
  if (fromHash) {
    const candidate = fromHash.startsWith('token=') ? fromHash.slice('token='.length) : fromHash
    const decoded = safeDecode(candidate)
    if (isPlausibleInvitationToken(decoded)) return decoded
  }
  const fromPath = safeDecode((location.pathToken ?? '').trim())
  if (fromPath && isPlausibleInvitationToken(fromPath)) return fromPath
  return null
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function storePendingInvitationToken(token: string): void {
  try {
    sessionStorage.setItem(PENDING_TOKEN_KEY, token)
  } catch {
    /* Private mode or full storage: the page still receives the token via state. */
  }
}

export function readPendingInvitationToken(): string | null {
  try {
    const stored = sessionStorage.getItem(PENDING_TOKEN_KEY)
    return stored && isPlausibleInvitationToken(stored) ? stored : null
  } catch {
    return null
  }
}

export function clearPendingInvitationToken(): void {
  try {
    sessionStorage.removeItem(PENDING_TOKEN_KEY)
  } catch {
    /* Nothing to clear. */
  }
}
