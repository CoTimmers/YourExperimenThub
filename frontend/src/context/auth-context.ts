import { createContext } from 'react'
import type { User, AccountType as ApiAccountType } from '../api/types.ts'
import type { RegisterInput } from '../api/endpoints.ts'

export type AccountType = ApiAccountType

/**
 * The server-authoritative role of the signed-in account. There is
 * deliberately no participant id here (identities are assigned by the server
 * per study, contract C12), and no preference either: the contact consent is
 * the account's, stored by the server (`user.contactAgain`).
 */
export interface AccountProfile {
  accountType: AccountType
}

export interface AuthContextValue {
  /** Current user, or null when anonymous. */
  user: User | null
  /** Server-authoritative product role. */
  accountProfile: AccountProfile | null
  /** False until the initial /auth/me check has settled — gate auth redirects on this. */
  ready: boolean
  login: (email: string, password: string, profile?: AccountProfile) => Promise<User>
  register: (input: RegisterInput) => Promise<User>
  /**
   * Signs out after a bounded last delivery of study answers. Asks first when
   * answers are still not sent (they stay on this device for this account) or
   * a page would lose unsaved edits; resolves false when the user stays.
   */
  logout: () => Promise<boolean>
  /** Re-fetches /auth/me (e.g. after PATCH /channels/me). */
  refreshUser: () => Promise<void>
  /** Adopts the signed-in account's own shape a request returned (e.g. PATCH /account). */
  updateUser: (user: User) => void
  /**
   * The account was deleted (`DELETE /account`): every research key of this
   * browser goes — study answers not sent yet included, they belong to the
   * deleted account — and the session ends here and in the other tabs.
   */
  forgetDeletedAccount: () => Promise<void>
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
