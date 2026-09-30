import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { User } from '../api/types.ts'
import { AUTH_EVENTS, ensureSession, getAccessToken, hasSession, tokenSubject } from '../api/client.ts'
import * as endpoints from '../api/endpoints.ts'
import type { RegisterInput } from '../api/endpoints.ts'
import SignOutDialog, { type SignOutConfirmation } from '../components/SignOutDialog.tsx'
import {
  purgeForeignOutboxItems,
  resumeParticipantOutbox,
  storedOutboxItemCount,
  storedReviewCount,
  suspendParticipantOutbox,
} from '../lib/experiments/outbox.ts'
import { setActiveAccountScope, tabActiveAccount } from '../lib/experiments/storage.ts'
import { confirmLogoutGuards, logoutGuardReasons } from '../lib/logoutGuards.ts'
import { flushResearchDataBeforeLogout, purgeResearchStorage } from '../lib/researchStorage.ts'
import { AccountTypeMismatchError, AuthContext } from './auth-context.ts'
import type { AccountProfile } from './auth-context.ts'

export type { AccountProfile, AccountType, AuthContextValue } from './auth-context.ts'

const PROFILE_PREFIX = 'yeh.accountProfile.'
const ACTIVE_ACCOUNT_KEY = 'yeh.activeAccountId'

/* Browser storage can be unavailable (private mode, blocked cookies) or full; preferences are safe to lose. */
function readItem(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* best effort */
  }
}

function removeItem(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    /* best effort */
  }
}

function profileKey(userId: string): string {
  return `${PROFILE_PREFIX}${userId}`
}

function readProfile(user: User): AccountProfile {
  try {
    const raw = readItem(profileKey(user.id))
    if (!raw) return { accountType: user.accountType }
    const parsed = JSON.parse(raw) as Partial<AccountProfile>
    return {
      accountType: user.accountType,
      contactAgain: typeof parsed.contactAgain === 'boolean' ? parsed.contactAgain : undefined,
    }
  } catch {
    return { accountType: user.accountType }
  }
}

function writeProfile(userId: string, profile: AccountProfile): void {
  // Role authorization belongs to the server. Persist preferences only.
  writeItem(profileKey(userId), JSON.stringify({ contactAgain: profile.contactAgain }))
}

/** The account whose research data this device holds (the shared key; this tab's memory when storage is unavailable). */
function deviceOwner(): string | null {
  return readItem(ACTIVE_ACCOUNT_KEY) ?? tabActiveAccount() ?? null
}

/**
 * Makes `userId` the account whose research data this browser holds, in every
 * successful sign-in path (login, register, session restored or re-checked).
 * Another account's leftovers (a session that ended without a logout here,
 * answers kept at sign-out) are purged first, so one participant's study state
 * never reaches the next user; the same account's kept answers are resumed —
 * and the outbox, suspended by any earlier end of session in this tab, delivers
 * again (REVIEW-3B N1).
 */
function switchAccount(userId: string): void {
  const previous = deviceOwner()
  if (previous && previous !== userId) purgeResearchStorage({ keepOutboxOf: userId })
  purgeForeignOutboxItems(userId)
  setActiveAccountScope(userId)
  writeItem(ACTIVE_ACCOUNT_KEY, userId)
  // Study events queued by an earlier page of this account are delivered now.
  resumeParticipantOutbox()
}

/**
 * The session is over in this tab. Research data goes, except the undelivered
 * study answers of the account that owns this device's research data, when
 * `keepPending` (an involuntary end — expired or revoked session, logout in
 * another tab — or a sign-out the participant confirmed with answers pending).
 * The account id then stays as their owner: answers recorded after the end
 * (a late debounced rating) are kept for the same account too.
 */
function endResearchSession(keepPending: boolean): void {
  const owner = deviceOwner()
  const keep = keepPending && owner !== null && storedOutboxItemCount(owner) > 0
  suspendParticipantOutbox()
  purgeResearchStorage({ keepOutboxOf: keep ? owner : null })
  // purgeResearchStorage leaves the outbox idle; keep it suspended until an account signs in.
  suspendParticipantOutbox()
  if (keepPending && owner) {
    setActiveAccountScope(owner)
  } else {
    removeItem(ACTIVE_ACCOUNT_KEY)
    setActiveAccountScope(null)
  }
}

function activateAccount(user: User): AccountProfile {
  switchAccount(user.id)
  return readProfile(user)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [accountProfile, setAccountProfileState] = useState<AccountProfile | null>(null)
  const [ready, setReady] = useState(false)
  /** A sign-out waiting for the user's confirmation (answers not sent yet, unsaved edits). */
  const [signOutPrompt, setSignOutPrompt] = useState<SignOutConfirmation | null>(null)
  const signOutDecision = useRef<((confirmed: boolean) => void) | null>(null)

  useEffect(() => {
    let cancelled = false
    const adopt = (u: User) => {
      if (cancelled) return
      setUser(u)
      setAccountProfileState(activateAccount(u))
    }
    const loadUser = () =>
      endpoints
        .me()
        .then(adopt)
        .catch(() => {
          /* a dead session ends through auth:logout; a transient error leaves this tab anonymous */
        })

    // Bootstrap: one cookie refresh when this browser has a session, then /auth/me.
    // `ready` stays false until both settled so RequireAuth never redirects a signed-in user.
    ensureSession()
      .then(() => (hasSession() ? loadUser() : undefined))
      .finally(() => {
        if (!cancelled) setReady(true)
      })

    // The session ended (another tab signed out, or the refresh was refused):
    // nothing of it stays, except the account's study answers not delivered yet —
    // they are sent when the same account signs in again.
    const onLogout = () => {
      // A sign-out question still open is moot: the session is already gone.
      signOutDecision.current?.(false)
      signOutDecision.current = null
      setSignOutPrompt(null)
      setUser(null)
      setAccountProfileState(null)
      endResearchSession(true)
    }
    // Another tab signed in (or restored a session this tab did not know about),
    // possibly with another account: nothing is delivered until /auth/me says whose it is.
    // When /auth/me fails for a transient reason, a token that still belongs to
    // this tab's account resumes delivery (never left suspended until a reload).
    const onSession = () => {
      suspendParticipantOutbox()
      endpoints
        .me()
        .then(adopt)
        .catch(() => {
          if (cancelled) return
          const account = tabActiveAccount()
          if (account && tokenSubject(getAccessToken()) === account) resumeParticipantOutbox()
        })
    }
    window.addEventListener(AUTH_EVENTS.logout, onLogout)
    window.addEventListener(AUTH_EVENTS.session, onSession)
    return () => {
      cancelled = true
      window.removeEventListener(AUTH_EVENTS.logout, onLogout)
      window.removeEventListener(AUTH_EVENTS.session, onSession)
    }
  }, [])

  const login = useCallback(async (email: string, password: string, profile?: AccountProfile) => {
    const res = await endpoints.login({ email, password })
    if (profile?.accountType && profile.accountType !== res.user.accountType) {
      await endpoints.logout()
      throw new AccountTypeMismatchError(res.user.accountType)
    }
    setUser(res.user)
    const existingProfile = activateAccount(res.user)
    setAccountProfileState(existingProfile)
    return res.user
  }, [])

  const register = useCallback(async (input: RegisterInput, profile?: AccountProfile) => {
    const res = await endpoints.register(input)
    setUser(res.user)
    if (profile) {
      const authoritative = { ...profile, accountType: res.user.accountType }
      switchAccount(res.user.id) // resumes the outbox too (N1)
      writeProfile(res.user.id, authoritative)
      setAccountProfileState(authoritative)
    } else {
      setAccountProfileState(activateAccount(res.user))
    }
    return res.user
  }, [])

  const askSignOut = useCallback((confirmation: SignOutConfirmation) => new Promise<boolean>((resolve) => {
    signOutDecision.current?.(false)
    signOutDecision.current = resolve
    setSignOutPrompt(confirmation)
  }), [])

  const decideSignOut = useCallback((confirmed: boolean) => {
    const resolve = signOutDecision.current
    signOutDecision.current = null
    setSignOutPrompt(null)
    resolve?.(confirmed)
  }, [])

  const logout = useCallback(async () => {
    // Last chance for queued study events (bounded). What is still not delivered,
    // and what open pages would lose, is confirmed before the session goes.
    const reasons = logoutGuardReasons()
    const queued = await flushResearchDataBeforeLogout()
    // Questionnaire answers kept for review (the questions changed) are pending answers too (R6).
    const owner = deviceOwner()
    const pending = queued + (owner ? storedReviewCount(owner) : 0)
    if (pending > 0 || reasons.length > 0) {
      if (!await askSignOut({ pending, reasons })) return false
    }
    confirmLogoutGuards()
    await endpoints.logout()
    setUser(null)
    setAccountProfileState(null)
    // Answers the participant chose to leave pending stay for this account only.
    endResearchSession(pending > 0)
    return true
  }, [askSignOut])

  const refreshUser = useCallback(async () => {
    if (!hasSession()) return
    try {
      const fresh = await endpoints.me()
      setUser(fresh)
      setAccountProfileState(activateAccount(fresh))
    } catch {
      /* ignore — auth:logout handles hard failures */
    }
  }, [])

  const setAccountProfile = useCallback(
    (profile: AccountProfile) => {
      if (!user) return
      const authoritative = { ...profile, accountType: user.accountType }
      writeProfile(user.id, authoritative)
      setAccountProfileState(authoritative)
    },
    [user],
  )

  const value = useMemo(
    () => ({ user, accountProfile, ready, login, register, logout, refreshUser, setAccountProfile }),
    [user, accountProfile, ready, login, register, logout, refreshUser, setAccountProfile],
  )

  return (
    <AuthContext.Provider value={value}>
      {children}
      {signOutPrompt && (
        <SignOutDialog confirmation={signOutPrompt} onStay={() => decideSignOut(false)} onSignOut={() => decideSignOut(true)} />
      )}
    </AuthContext.Provider>
  )
}
