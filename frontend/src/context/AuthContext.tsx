import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { User } from '../api/types.ts'
import type { AccountType as ApiAccountType } from '../api/types.ts'
import { hasTokens } from '../api/client.ts'
import * as endpoints from '../api/endpoints.ts'
import type { RegisterInput } from '../api/endpoints.ts'

const PROFILE_PREFIX = 'yeh.accountProfile.'

export type AccountType = ApiAccountType

export interface AccountProfile {
  accountType: AccountType
  participantId?: string
  contactAgain?: boolean
}

export interface AuthContextValue {
  /** Current user, or null when anonymous. */
  user: User | null
  /** Server-authoritative product role plus account-scoped participant preferences. */
  accountProfile: AccountProfile | null
  /** False until the initial /auth/me check has settled — gate auth redirects on this. */
  ready: boolean
  login: (email: string, password: string, profile?: AccountProfile) => Promise<User>
  register: (input: RegisterInput, profile?: AccountProfile) => Promise<User>
  logout: () => Promise<void>
  /** Re-fetches /auth/me (e.g. after PATCH /channels/me). */
  refreshUser: () => Promise<void>
  setAccountProfile: (profile: AccountProfile) => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

function profileKey(userId: string): string {
  return `${PROFILE_PREFIX}${userId}`
}

function readProfile(user: User): AccountProfile {
  try {
    const raw = localStorage.getItem(profileKey(user.id))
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
  localStorage.setItem(profileKey(userId), JSON.stringify({
    participantId: profile.participantId,
    contactAgain: profile.contactAgain,
  }))
}

function activateAccount(user: User): AccountProfile {
  localStorage.setItem('yeh.activeAccountId', user.id)
  return readProfile(user)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [accountProfile, setAccountProfileState] = useState<AccountProfile | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let cancelled = false
    if (hasTokens()) {
      endpoints
        .me()
        .then((u) => {
          if (!cancelled) {
            setUser(u)
            setAccountProfileState(activateAccount(u))
          }
        })
        .catch(() => {
          /* invalid session — the client's refresh path clears tokens and fires auth:logout */
        })
        .finally(() => {
          if (!cancelled) setReady(true)
        })
    } else {
      setReady(true)
    }

    const onLogout = () => {
      setUser(null)
      setAccountProfileState(null)
      localStorage.removeItem('yeh.activeAccountId')
    }
    window.addEventListener('auth:logout', onLogout)
    return () => {
      cancelled = true
      window.removeEventListener('auth:logout', onLogout)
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
      localStorage.setItem('yeh.activeAccountId', res.user.id)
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
    localStorage.removeItem('yeh.activeAccountId')
  }, [])

  const refreshUser = useCallback(async () => {
    if (!hasTokens()) return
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

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within <AuthProvider>')
  return ctx
}
