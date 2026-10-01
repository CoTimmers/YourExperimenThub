import { ApiError } from '../api/client.ts'
import { AccountTypeMismatchError } from '../context/auth-context.ts'
import { AUTH_ERROR_CODES } from './accountLinks.ts'
import type { ParticipantStrings } from './i18n/participant.ts'

/** A sign-in / registration failure in the study language (no server wording, no technical detail). */
export function participantAuthErrorMessage(error: unknown, t: ParticipantStrings, mode: 'login' | 'register'): string {
  if (error instanceof AccountTypeMismatchError) return t.auth.accountTypeMismatch(error.accountType === 'researcher')
  if (error instanceof ApiError) {
    if (error.status === 429) return t.auth.tooManyAttempts
    if (mode === 'login' && error.status === 401) return t.auth.wrongCredentials
    if (mode === 'login' && error.code === AUTH_ERROR_CODES.accountSuspended) return t.auth.accountSuspended
    if (mode === 'register' && error.status === 409) return t.auth.emailTaken
  }
  return t.auth.genericError
}
