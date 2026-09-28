import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { User } from '../api/types.ts'
import { AUTH_EVENTS, ensureSession, hasSession } from '../api/client.ts'
import * as endpoints from '../api/endpoints.ts'
import type { RegisterInput } from '../api/endpoints.ts'
import { AuthContext } from './auth-context.ts'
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
      participantId: typeof parsed.participantId === 'string' ? parsed.participantId : undefined,
      contactAgain: typeof parsed.contactAgain === 'boolean' ? parsed.contactAgain : undefined,
    }
  } catch {
    return { accountType: user.accountType }
  }
}

function writeProfile(userId: string, profile: AccountProfile): void {
  // Role authorization belongs to the server. Persist preferences only.
  writeItem(profileKey(userId), JSON.stringify({
    participantId: profile.participantId,
    contactAgain: profile.contactAgain,
  }))
}

function activateAccount(user: User): AccountProfile {
  writeItem(ACTIVE_ACCOUNT_KEY, user.id)
  return readProfile(user)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [accountProfile, setAccountProfileState] = useState<AccountProfile | null>(null)
  const [ready, setReady] = useState(false)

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

    const onLogout = () => {
      setUser(null)
      setAccountProfileState(null)
      removeItem(ACTIVE_ACCOUNT_KEY)
    }
    // Another tab signed in (or restored a session this tab did not know about).
    const onSession = () => {
      void loadUser()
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
      throw new Error(`This account is registered as a ${res.user.accountType}. Choose that account type to continue.`)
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
      writeProfile(res.user.id, authoritative)
      writeItem(ACTIVE_ACCOUNT_KEY, res.user.id)
      setAccountProfileState(authoritative)
    } else {
      setAccountProfileState(activateAccount(res.user))
    }
    return res.user
  }, [])

  const logout = useCallback(async () => {
    await endpoints.logout()
    setUser(null)
    setAccountProfileState(null)
    removeItem(ACTIVE_ACCOUNT_KEY)
  }, [])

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

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
