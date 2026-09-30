import { createContext } from 'react'
import type { User, AccountType as ApiAccountType } from '../api/types.ts'
import type { RegisterInput } from '../api/endpoints.ts'

export type AccountType = ApiAccountType

/**
 * The server-authoritative role plus participant preferences kept in this
 * browser. There is deliberately no participant id here: identities are
 * assigned by the server per study (contract C12).
 */
export interface AccountProfile {
  accountType: AccountType
  /** Consent to be contacted again for similar studies; sent when joining a study. */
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
  /**
   * Signs out after a bounded last delivery of study answers. Asks first when
   * answers are still not sent (they stay on this device for this account) or
   * a page would lose unsaved edits; resolves false when the user stays.
   */
  logout: () => Promise<boolean>
  /** Re-fetches /auth/me (e.g. after PATCH /channels/me). */
  refreshUser: () => Promise<void>
  setAccountProfile: (profile: AccountProfile) => void
}

export const AuthContext = createContext<AuthContextValue | null>(null)

/** `login` with an account type the account does not have (the session is ended again). */
export class AccountTypeMismatchError extends Error {
  readonly accountType: AccountType

  constructor(accountType: AccountType) {
    super(`This account is registered as a ${accountType}. Choose that account type to continue.`)
    this.name = 'AccountTypeMismatchError'
    this.accountType = accountType
  }
}
