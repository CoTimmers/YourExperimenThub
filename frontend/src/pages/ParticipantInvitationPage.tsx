import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { acceptResearchExperimentInvitation } from '../api/endpoints.ts'
import { ApiError } from '../api/client.ts'
import Spinner from '../components/Spinner.tsx'
import { saveInvitedParticipantId } from '../lib/experiments.ts'
import { clearPendingInvitationToken, readPendingInvitationToken } from '../lib/invitations.ts'

const PAGE_CSS = `
.invite-page { width: min(620px, 100%); margin: 48px auto 0; }
.invite-panel { padding: 28px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.invite-panel h1 { font-size: 24px; font-weight: 650; }
.invite-panel p { margin-top: 10px; color: var(--text-2); line-height: 1.5; }
.invite-loading { display: flex; align-items: center; gap: 12px; }
.invite-actions { display: flex; gap: 10px; margin-top: 20px; }
`

/**
 * The token never appears in this page's URL: App.tsx captured it from the
 * fragment (or the legacy path) into sessionStorage before the auth gate ran.
 * It is sent once, in the request body, and forgotten after acceptance.
 */
export default function ParticipantInvitationPage() {
  const navigate = useNavigate()
  const [token] = useState(() => readPendingInvitationToken())
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!token) {
      setError('This invitation link is incomplete or has already been used in this browser. Open the link from your email again.')
      return
    }
    let cancelled = false
    setError(null)
    acceptResearchExperimentInvitation(token)
      .then((invitation) => {
        if (cancelled) return
        clearPendingInvitationToken()
        saveInvitedParticipantId(invitation.experimentId, invitation.participantId)
        try {
          localStorage.setItem('yeh.activeExperimentCode', invitation.code)
        } catch {
          /* Remembering the active code is a convenience only. */
        }
        navigate(`/experiment/${encodeURIComponent(invitation.code)}`, { replace: true })
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        if (reason instanceof ApiError && reason.status === 404) {
          clearPendingInvitationToken()
          setError('This invitation is no longer valid. It may have expired or the study may have closed. Ask the researcher for a new link.')
          return
        }
        setError(reason instanceof ApiError ? reason.message : 'The invitation could not be accepted. Check your connection and try again.')
      })
    return () => {
      cancelled = true
    }
  }, [attempt, navigate, token])

  return (
    <div className="invite-page">
      <style>{PAGE_CSS}</style>
      <section className="invite-panel">
        {error ? (
          <>
            <h1>Invitation unavailable</h1>
            <p role="alert">{error}</p>
            <div className="invite-actions">
              {token && (
                <button type="button" className="btn btn-primary" onClick={() => setAttempt((value) => value + 1)}>
                  Try again
                </button>
              )}
              <Link to="/participant" className="btn">Enter a study code</Link>
            </div>
          </>
        ) : (
          <div className="invite-loading" role="status">
            <Spinner size={32} />
            <div>
              <h1>Checking your invitation</h1>
              <p>Matching this unique link to your signed-in email address.</p>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
