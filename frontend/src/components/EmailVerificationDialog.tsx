import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError } from '../api/client.ts'
import { sendEmailVerification } from '../api/endpoints.ts'
import { useAuth } from '../context/useAuth.ts'
import {
  EmailVerificationGateContext,
  isEmailNotVerifiedError,
  type EmailVerificationGate,
  type EmailVerificationRequest,
} from '../lib/emailVerificationGate.ts'
import { useModalFocus } from '../lib/modalFocus.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

type SendState = 'idle' | 'sending' | 'sent' | 'tooMany' | 'failed'

const DEFAULT_KEPT_NOTE = 'Nothing you entered is lost: it stays on this page while you confirm your address.'

/** Reloading the account on focus and on visibility at most this often. */
const REFRESH_INTERVAL_MS = 1500

const DIALOG_CSS = `
.email-gate { position: fixed; inset: 0; z-index: 400; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(0, 0, 0, .62); }
.email-gate__dialog { width: min(500px, 100%); max-height: calc(100vh - 36px); overflow-y: auto; padding: 24px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-raised); box-shadow: 0 24px 60px rgba(0, 0, 0, .4); }
.email-gate__dialog h2 { margin-bottom: 10px; font-size: 20px; font-weight: 650; line-height: 1.25; }
.email-gate__body { display: grid; gap: 10px; color: var(--text-2); line-height: 1.5; }
.email-gate__body strong { color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
.email-gate__status { margin-top: 14px; padding: 10px 12px; border-radius: 8px; background: var(--bg-input); border: 1px solid var(--border); line-height: 1.45; }
.email-gate__status[data-tone="error"] { color: var(--danger); }
.email-gate__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 20px; }
@media (max-width: 480px) { .email-gate__actions .btn { flex: 1 1 100%; } }
`

function requiresConfirmation(
  user: ReturnType<typeof useAuth>['user'],
  capabilities: ReturnType<typeof usePlatformCapabilities>['capabilities'],
): boolean {
  return Boolean(user && user.accountType === 'researcher' && !user.emailVerified && capabilities?.emailVerificationRequired)
}

/**
 * Provides the email-confirmation gate (lib/emailVerificationGate.ts) to the
 * pages below it and shows its dialog: why the action needs a confirmed
 * address, where the link went, a button for a new link, and — once the
 * address is confirmed, here or in another tab — the action again. While the
 * address is unconfirmed, the account is reloaded when the window regains
 * focus or becomes visible again. Researcher workspace text, in English.
 */
export function EmailVerificationProvider({ children }: { children: ReactNode }) {
  const { user, refreshUser } = useAuth()
  const { capabilities } = usePlatformCapabilities()
  const [request, setRequest] = useState<EmailVerificationRequest | null>(null)
  /** The server said "not confirmed" while this page thought otherwise: the account is being reloaded. */
  const [reloading, setReloading] = useState(false)
  const latest = useRef({ user, capabilities })
  latest.current = { user, capabilities }

  const pending = requiresConfirmation(user, capabilities)

  const gate = useMemo<EmailVerificationGate>(() => ({
    ensureVerified(next = {}) {
      if (!requiresConfirmation(latest.current.user, latest.current.capabilities)) return true
      setRequest(next)
      return false
    },
    handleError(error, next = {}) {
      if (!isEmailNotVerifiedError(error)) return false
      setRequest(next)
      setReloading(true)
      void Promise.resolve().then(refreshUser).finally(() => setReloading(false))
      return true
    },
  }), [refreshUser])

  // Confirmed in another tab or on the phone: reload the account when this tab is back.
  const open = request !== null
  useEffect(() => {
    if (!pending && !open) return
    let last = 0
    const reload = () => {
      if (document.visibilityState === 'hidden' || Date.now() - last < REFRESH_INTERVAL_MS) return
      last = Date.now()
      void refreshUser()
    }
    window.addEventListener('focus', reload)
    document.addEventListener('visibilitychange', reload)
    return () => {
      window.removeEventListener('focus', reload)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [open, pending, refreshUser])

  const close = useCallback(() => setRequest(null), [])

  return (
    <EmailVerificationGateContext.Provider value={gate}>
      {children}
      {request && user && (
        <EmailVerificationDialog
          request={request}
          email={user.email}
          confirmed={!pending && !reloading}
          canSendEmail={capabilities?.accountEmails !== false}
          refreshUser={refreshUser}
          onClose={close}
        />
      )}
    </EmailVerificationGateContext.Provider>
  )
}

function EmailVerificationDialog({
  request,
  email,
  confirmed,
  canSendEmail,
  refreshUser,
  onClose,
}: {
  request: EmailVerificationRequest
  email: string
  /** The account's address is confirmed now (or the server no longer requires it). */
  confirmed: boolean
  canSendEmail: boolean
  refreshUser: () => Promise<void>
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useModalFocus(dialogRef, { open: true, onClose })
  const [sendState, setSendState] = useState<SendState>('idle')
  /** "I've confirmed it": reloading the account, then whether it was confirmed. */
  const [check, setCheck] = useState<'idle' | 'checking' | 'notYet'>('idle')
  const { retry, actionLabel, keptNote } = request

  const continueAction = useCallback(() => {
    onClose()
    retry?.()
  }, [onClose, retry])

  // "I've confirmed it" and the reloaded account says so: go on with the action.
  useEffect(() => {
    if (check !== 'idle' && confirmed) continueAction()
  }, [check, confirmed, continueAction])

  // Confirmed meanwhile (another tab): the dialog changes, focus goes to its action.
  useEffect(() => {
    if (confirmed) dialogRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
  }, [confirmed])

  async function checkAgain() {
    setCheck('checking')
    await refreshUser()
    // `confirmed` comes from the reloaded account: the effect above continues when it is.
    setCheck('notYet')
  }

  async function sendLink() {
    setSendState('sending')
    try {
      await sendEmailVerification()
      setSendState('sent')
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        // Confirmed meanwhile (another tab, another device).
        await refreshUser()
        setSendState('idle')
      } else {
        setSendState(error instanceof ApiError && error.status === 429 ? 'tooMany' : 'failed')
      }
    }
  }

  const titleId = 'email-gate-title'
  const descriptionId = 'email-gate-description'

  return (
    <div className="email-gate" role="presentation" onMouseDown={onClose}>
      <style>{DIALOG_CSS}</style>
      <div
        ref={dialogRef}
        className="email-gate__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {confirmed ? (
          <>
            <h2 id={titleId}>Your email address is confirmed</h2>
            <div id={descriptionId} className="email-gate__body">
              <p>{retry ? 'Thank you. Continue where you left off: nothing you entered was lost.' : 'Thank you. You can continue.'}</p>
            </div>
            <div className="email-gate__actions">
              <button type="button" className="btn" onClick={onClose}>Close</button>
              {retry && (
                <button type="button" className="btn btn-primary" data-autofocus onClick={continueAction}>
                  {actionLabel ?? 'Continue'}
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <h2 id={titleId}>Confirm your email address first</h2>
            <div id={descriptionId} className="email-gate__body">
              <p>
                Creating and publishing studies, sending invitations, publishing algorithms, uploading videos and building
                Python environments need a confirmed email address.{' '}
                {canSendEmail
                  ? <>We sent a confirmation link to <strong>{email}</strong> when you registered: open it, then come back here.</>
                  : <>This server cannot send emails: ask its operator to confirm <strong>{email}</strong>.</>}
              </p>
              <p>{keptNote ?? DEFAULT_KEPT_NOTE}</p>
            </div>
            {sendState === 'sent' && (
              <p className="email-gate__status" role="status">A new link is on its way to {email}. It is valid for 48 hours; check your spam folder too.</p>
            )}
            {sendState === 'tooMany' && (
              <p className="email-gate__status" data-tone="error" role="alert">Several links were sent recently. Wait up to an hour before asking for another one, or use the last link you received.</p>
            )}
            {sendState === 'failed' && (
              <p className="email-gate__status" data-tone="error" role="alert">The link could not be sent. Try again later, or ask the operator of this server.</p>
            )}
            {check === 'notYet' && (
              <p className="email-gate__status" data-tone="error" role="alert">Your address is not confirmed yet. Open the link in the email first, then try again.</p>
            )}
            <div className="email-gate__actions">
              <button type="button" className="btn" onClick={onClose}>Close</button>
              <button type="button" className="btn" disabled={check === 'checking'} onClick={() => void checkAgain()}>
                {check === 'checking' ? 'Checking…' : retry ? 'I’ve confirmed it, try again' : 'I’ve confirmed it'}
              </button>
              {canSendEmail && (
                <button
                  type="button"
                  className="btn btn-primary"
                  data-autofocus
                  disabled={sendState === 'sending' || sendState === 'sent'}
                  onClick={() => void sendLink()}
                >
                  {sendState === 'sending' ? 'Sending…' : sendState === 'sent' ? 'Link sent' : 'Send a new confirmation link'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
