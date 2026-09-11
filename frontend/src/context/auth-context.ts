import { createContext } from 'react'
import type { User, AccountType as ApiAccountType } from '../api/types.ts'
import type { RegisterInput } from '../api/endpoints.ts'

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

export const AuthContext = createContext<AuthContextValue | null>(null)
