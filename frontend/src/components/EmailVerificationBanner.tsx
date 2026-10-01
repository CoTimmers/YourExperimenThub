import { useEffect, useState } from 'react'
import { ApiError } from '../api/client.ts'
import { sendEmailVerification } from '../api/endpoints.ts'
import { useAuth } from '../context/useAuth.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

type SendState = 'idle' | 'sending' | 'sent' | 'tooMany' | 'failed'

/**
 * A researcher whose email address is not confirmed yet, on a server that
 * requires it: what is blocked (the API answers `403 EMAIL_NOT_VERIFIED`)
 * and a button for a new link. Researcher workspace text, in English. The
 * account is reloaded when the window regains focus, so confirming in another
 * tab or on the phone makes the banner go away.
 */
export default function EmailVerificationBanner() {
  const { user, refreshUser } = useAuth()
  const { capabilities } = usePlatformCapabilities()
  const [sendState, setSendState] = useState<SendState>('idle')
  const pending = Boolean(user && user.accountType === 'researcher' && !user.emailVerified && capabilities?.emailVerificationRequired)

  useEffect(() => {
    if (!pending) return
    const onFocus = () => void refreshUser()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [pending, refreshUser])

  if (!pending || !user || !capabilities) return null

  async function send() {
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

  return (
    <div
      role="status"
      className="email-verification-banner"
      style={{
        margin: '12px 16px 0',
        padding: '12px 14px',
        border: '1px solid var(--border)',
        borderLeft: '4px solid var(--link)',
        borderRadius: 8,
        background: 'var(--bg-raised)',
        lineHeight: 1.5,
      }}
    >
      <strong>Confirm your email address.</strong>{' '}
      Until you do, you cannot create or publish studies, send invitations, upload videos or build Python environments.{' '}
      {capabilities.accountEmails ? (
        <>
          We sent a link to <strong>{user.email}</strong> when you registered.{' '}
          <button type="button" className="btn btn-ghost" onClick={() => void send()} disabled={sendState === 'sending' || sendState === 'sent'}>
            {sendState === 'sending' ? 'Sending…' : 'Send a new link'}
          </button>
          {sendState === 'sent' && <span> A new link is on its way to {user.email}; it is valid for 48 hours.</span>}
          {sendState === 'tooMany' && <span className="form-error"> Several links were sent recently. Wait up to an hour before asking for another one.</span>}
          {sendState === 'failed' && <span className="form-error"> The link could not be sent. Try again later.</span>}
        </>
      ) : (
        <>This server cannot send emails: ask its operator to confirm your address.</>
      )}
    </div>
  )
}
