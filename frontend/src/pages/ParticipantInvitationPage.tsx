import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { acceptResearchExperimentInvitation } from '../api/endpoints.ts'
import { ApiError } from '../api/client.ts'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import Spinner from '../components/Spinner.tsx'
import { DEFAULT_PARTICIPANT_LANGUAGE, isParticipantLanguage } from '../lib/experimentContract.ts'
import {
  ParticipantLanguageContext,
  languageFromSearch,
  loadParticipantStrings,
  participantStrings,
  rememberStudyLanguage,
  useParticipantDictionary,
  useStudyLanguage,
  withLanguageParam,
  type ParticipantStrings,
} from '../lib/i18n/participant.ts'
import { clearPendingInvitationToken, readPendingInvitationToken } from '../lib/invitations.ts'

const PAGE_CSS = `
.invite-page { width: min(620px, 100%); margin: 48px auto 0; }
.invite-panel { padding: 28px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.invite-panel h1 { font-size: 24px; font-weight: 650; }
.invite-panel p { margin-top: 10px; color: var(--text-2); line-height: 1.5; }
.invite-loading { display: flex; align-items: center; gap: 12px; }
.invite-actions { display: flex; gap: 10px; margin-top: 20px; flex-wrap: wrap; }
`

type InvitationError = keyof Pick<ParticipantStrings['invitation'], 'incomplete' | 'expired' | 'wrongAccount' | 'failed'> | 'tooManyAttempts'

function acceptanceError(reason: unknown): InvitationError {
  if (reason instanceof ApiError) {
    if (reason.status === 404) return 'expired'
    if (reason.status === 403) return 'wrongAccount'
    if (reason.status === 429) return 'tooManyAttempts'
  }
  return 'failed'
}

/**
 * The token never appears in this page's URL: App.tsx captured it from the
 * fragment into sessionStorage before the auth gate ran. It is sent once, in
 * the request body, and forgotten after acceptance. The participant id of the
 * invitation is bound server-side; the study page joins with it (contract C12).
 * The page speaks the study language the invitation link carries (`?lang=`),
 * and the study page opens in the language the server reports for the study.
 */
export default function ParticipantInvitationPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const language = languageFromSearch(location.search) ?? DEFAULT_PARTICIPANT_LANGUAGE
  const dictionary = useParticipantDictionary(language)
  const t = dictionary ?? participantStrings(null)
  useStudyLanguage(language)
  const [token] = useState(() => readPendingInvitationToken())
  const [error, setError] = useState<InvitationError | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!token) {
      setError('incomplete')
      return
    }
    let cancelled = false
    setError(null)
    acceptResearchExperimentInvitation(token)
      .then((invitation) => {
        if (cancelled) return
        clearPendingInvitationToken()
        try {
          localStorage.setItem('yeh.activeExperimentCode', invitation.code)
        } catch {
          /* Remembering the active code is a convenience only. */
        }
        const studyLanguage = isParticipantLanguage(invitation.participantLanguage) ? invitation.participantLanguage : null
        if (studyLanguage) rememberStudyLanguage(invitation.code, studyLanguage)
        const open = () => {
          if (!cancelled) navigate(withLanguageParam(`/experiment/${encodeURIComponent(invitation.code)}`, studyLanguage), { replace: true })
        }
        // The study's dictionary first, so its page opens without a loader.
        if (studyLanguage) void loadParticipantStrings(studyLanguage).catch(() => undefined).then(open)
        else open()
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        const kind = acceptanceError(reason)
        // An invitation that no longer exists will not come back: forget the token.
        if (kind === 'expired') clearPendingInvitationToken()
        setError(kind)
      })
    return () => {
      cancelled = true
    }
  }, [attempt, navigate, token])

  // Only a transient failure is worth retrying; another account needs a new sign-in (the token is kept).
  const retryable = Boolean(token) && (error === 'failed' || error === 'tooManyAttempts')

  // The page's language is on its way (no English flash).
  if (!dictionary) return <ParticipantLoading />

  return (
    <ParticipantLanguageContext.Provider value={language}>
      <div className="invite-page">
        <style>{PAGE_CSS}</style>
        <section className="invite-panel">
          {error ? (
            <>
              <h1>{t.invitation.unavailableTitle}</h1>
              <p role="alert">{error === 'tooManyAttempts' ? t.auth.tooManyAttempts : t.invitation[error]}</p>
              <div className="invite-actions">
                {retryable && (
                  <button type="button" className="btn btn-primary" onClick={() => setAttempt((value) => value + 1)}>
                    {t.common.tryAgain}
                  </button>
                )}
                <Link to={withLanguageParam('/participant', language)} className="btn">{t.study.enterCode}</Link>
              </div>
            </>
          ) : (
            <div className="invite-loading" role="status">
              <Spinner size={32} />
              <div>
                <h1>{t.invitation.checkingTitle}</h1>
                <p>{t.invitation.checkingMessage}</p>
              </div>
            </div>
          )}
        </section>
      </div>
    </ParticipantLanguageContext.Provider>
  )
}
