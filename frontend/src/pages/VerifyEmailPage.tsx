import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { verifyEmail } from '../api/endpoints.ts'
import BrandWordmark from '../components/BrandWordmark.tsx'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import Spinner from '../components/Spinner.tsx'
import { useAuth } from '../context/useAuth.ts'
import { AUTH_ERROR_CODES } from '../lib/accountLinks.ts'
import { languageFromSearch, useParticipantDictionary, useStudyLanguage, withLanguageParam } from '../lib/i18n/participant.ts'
import { useAccountLinkToken } from '../lib/useAccountLinkToken.ts'

type VerifyState = 'verifying' | 'done' | 'invalid' | 'failed'

/**
 * The page of an email confirmation link (`/verify-email[?lang=xx]#<token>`):
 * the token is read from the fragment and removed from the address bar, then
 * sent once — no session needed (the link may be opened on another device).
 * A signed-in tab reloads its account so the researcher banner goes away.
 */
export default function VerifyEmailPage() {
  const token = useAccountLinkToken()
  // A new link in the same tab starts over.
  return <EmailVerification key={token ?? ''} token={token} />
}

function EmailVerification({ token }: { token: string | null }) {
  const location = useLocation()
  const language = languageFromSearch(location.search)
  const t = useParticipantDictionary(language)
  useStudyLanguage(language)
  const { user, ready, refreshUser } = useAuth()
  const [state, setState] = useState<VerifyState>(token ? 'verifying' : 'invalid')
  const [attempt, setAttempt] = useState(0)
  // One request per attempt, even when an effect runs twice (React's development checks).
  const request = useRef<{ attempt: number; promise: Promise<void> } | null>(null)

  useEffect(() => {
    if (!token) return
    let active = true
    if (request.current?.attempt !== attempt) request.current = { attempt, promise: verifyEmail(token) }
    request.current.promise.then(
      () => {
        if (!active) return
        setState('done')
        void refreshUser()
      },
      (error: unknown) => {
        if (active) setState(error instanceof ApiError && error.code === AUTH_ERROR_CODES.invalidToken ? 'invalid' : 'failed')
      },
    )
    return () => {
      active = false
    }
  }, [attempt, refreshUser, token])

  if (!t) return <ParticipantLoading />
  const next = !ready || !user
    ? withLanguageParam('/login', language)
    : withLanguageParam(user.accountType === 'researcher' ? '/researcher' : '/participant', language)

  return (
    <div className="page-narrow" lang={language ?? 'en'}>
      <div className="card" style={{ padding: '32px 32px 28px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, marginBottom: 24, textAlign: 'center' }}>
          <BrandWordmark large />
          <h1 style={{ fontSize: 22, fontWeight: 500 }}>{t.auth.verifyTitle}</h1>
        </div>
        {state === 'verifying' ? (
          <div role="status" style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'center' }}>
            <Spinner size={24} label="" />
            <span>{t.auth.verifying}</span>
          </div>
        ) : state === 'done' ? (
          <>
            <p role="status" style={{ lineHeight: 1.55 }}>{t.auth.emailConfirmed}</p>
            <Link to={next} className="btn btn-primary" style={{ width: '100%', marginTop: 16 }}>{t.common.continue}</Link>
          </>
        ) : state === 'invalid' ? (
          <>
            <p role="alert" style={{ lineHeight: 1.55 }}>{t.auth.invalidLink}</p>
            <p className="muted" style={{ marginTop: 8, lineHeight: 1.55 }}>{t.auth.newConfirmationLink}</p>
            <Link to={withLanguageParam('/account', language)} className="btn btn-primary" style={{ width: '100%', marginTop: 16 }}>
              {t.auth.openAccountSettings}
            </Link>
          </>
        ) : (
          <>
            <p role="alert">{t.auth.genericError}</p>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%', marginTop: 16 }}
              onClick={() => {
                setState('verifying')
                setAttempt((value) => value + 1)
              }}
            >
              {t.common.tryAgain}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
