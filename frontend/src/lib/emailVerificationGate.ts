import { createContext, useContext } from 'react'
import { ApiError } from '../api/client.ts'
import { AUTH_ERROR_CODES } from './accountLinks.ts'

/*
 * Researcher actions the server gates on a confirmed email address — creating
 * or publishing a study, sending invitations, publishing an algorithm,
 * uploading a video, building a Python environment, importing a YouTube
 * playlist: `403 EMAIL_NOT_VERIFIED`
 * (backend lib/authz.ts `requireConfirmedEmail`). Pages ask this gate before
 * such an action (no request is sent when the account is known to be
 * unconfirmed) and hand it the server's answer when it was that 403 anyway;
 * either way a dialog explains what to do (components/EmailVerificationDialog.tsx).
 */

export interface EmailVerificationRequest {
  /** The action, as its button names it ("Publish study"): the dialog offers it again once the address is confirmed. */
  actionLabel?: string
  /** Runs the action again, once the address is confirmed. */
  retry?: () => void
  /** What became of the researcher's work meanwhile (defaults to: nothing entered is lost). */
  keptNote?: string
}

export interface EmailVerificationGate {
  /**
   * True when the action can go ahead now. False — and the dialog opens —
   * when the account's address is not confirmed and the server requires it.
   */
  ensureVerified(request?: EmailVerificationRequest): boolean
  /** True — and the dialog opens — when `error` is the server's `403 EMAIL_NOT_VERIFIED`. */
  handleError(error: unknown, request?: EmailVerificationRequest): boolean
}

export function isEmailNotVerifiedError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === AUTH_ERROR_CODES.emailNotVerified
}

/** Without the provider (a page rendered on its own): actions go ahead, the server still decides. */
const UNGATED: EmailVerificationGate = {
  ensureVerified: () => true,
  handleError: () => false,
}

export const EmailVerificationGateContext = createContext<EmailVerificationGate>(UNGATED)

export function useEmailVerificationGate(): EmailVerificationGate {
  return useContext(EmailVerificationGateContext)
}
