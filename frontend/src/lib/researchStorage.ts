import { drainOutbox, isOutboxStorageKeyOf, resetParticipantOutbox } from './experiments/outbox.ts'
import { RESEARCH_RESET_EVENT } from './researchReset.ts'

/*
 * Research data kept in this browser is removed on logout, when the session
 * ends, and when another account signs in (a shared computer must not hand
 * one participant's study state to the next user). The one exception is the
 * participant outbox of the account that owns this device's research data
 * (`keepOutboxOf`): when the session ended without an explicit logout, or the
 * participant chose to sign out with answers not sent yet, those items stay
 * (scoped by account id) until the same account signs in again (they are
 * delivered) or another account does (they are purged). Every `yeh.*` key goes —
 * study flags, captured recruitment ids, slates and language hints
 * (`yeh.study.*`), the participant outbox (`yeh.research.*`), the preview arm
 * (`yeh.preview.*`), the researcher's list cache (`yeh.researcher.*`), account
 * preferences (`yeh.accountProfile.*`), the last study opened, and anything an
 * older build left behind — except what is not research data:
 * - the session hint and auth ping (owned by the API client, no credential);
 * - the active account id (AuthContext rewrites or removes it itself);
 * - a pending invitation token (it must survive "sign in with the invited
 *   email address", and only that address can use it).
 */

export const PRESERVED_STORAGE_KEYS = ['yeh.session', 'yeh.authPing', 'yeh.activeAccountId', 'yeh.invitation.pendingToken'] as const

export function isResearchStorageKey(key: string): boolean {
  return key.startsWith('yeh.') && !(PRESERVED_STORAGE_KEYS as readonly string[]).includes(key)
}

function purgeStorage(storage: Storage | undefined, keepOutboxOf: string | null): void {
  if (!storage) return
  try {
    const doomed: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (!key || !isResearchStorageKey(key)) continue
      if (keepOutboxOf !== null && isOutboxStorageKeyOf(key, keepOutboxOf)) continue
      doomed.push(key)
    }
    for (const key of doomed) storage.removeItem(key)
  } catch {
    /* Storage unavailable: nothing was stored there either. */
  }
}

function browserStorage(name: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window[name]
  } catch {
    return undefined
  }
}

/**
 * Removes every research key of this browser (both storages) and resets the
 * in-memory research state; `keepOutboxOf` keeps that account's undelivered
 * outbox items.
 */
export function purgeResearchStorage(options: { keepOutboxOf?: string | null } = {}): void {
  const keepOutboxOf = options.keepOutboxOf ?? null
  resetParticipantOutbox()
  purgeStorage(browserStorage('localStorage'), keepOutboxOf)
  purgeStorage(browserStorage('sessionStorage'), keepOutboxOf)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(RESEARCH_RESET_EVENT))
}

/** How long a logout waits for the participant's pending study events to reach the server. */
export const LOGOUT_FLUSH_TIMEOUT_MS = 3_000

/**
 * The final delivery attempt before a logout (bounded; never throws).
 * Resolves with the number of items still not delivered.
 */
export async function flushResearchDataBeforeLogout(timeoutMs = LOGOUT_FLUSH_TIMEOUT_MS): Promise<number> {
  try {
    return (await drainOutbox({ timeoutMs })).pending
  } catch {
    /* Logging out never fails because of the outbox. */
    return 0
  }
}
