import { describe, expect, it } from 'vitest'
import { ApiError } from '../api/client'
import { AUTH_ERROR_CODES } from './accountLinks'
import { participantAuthErrorMessage } from './authErrors'
import { fr } from './i18n/fr'

describe('participantAuthErrorMessage', () => {
  it('says in the study language that an account is suspended (sign-in with the right password)', () => {
    const suspended = new ApiError(403, AUTH_ERROR_CODES.accountSuspended, 'This account is suspended.')
    expect(participantAuthErrorMessage(suspended, fr, 'login')).toBe(fr.auth.accountSuspended)
    expect(participantAuthErrorMessage(new ApiError(401, 'UNAUTHORIZED', 'Invalid credentials'), fr, 'login')).toBe(fr.auth.wrongCredentials)
    expect(participantAuthErrorMessage(suspended, fr, 'register')).toBe(fr.auth.genericError)
  })
})
