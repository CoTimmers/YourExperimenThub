import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import * as endpoints from '../api/endpoints.ts'
import BrandWordmark from '../components/BrandWordmark.tsx'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import Spinner from '../components/Spinner.tsx'
import { useAuth } from '../context/useAuth.ts'
import { AUTH_ERROR_CODES } from '../lib/accountLinks.ts'
import { AUTH_LIMITS } from '../lib/authLimits.ts'
import { languageFromSearch, useParticipantDictionary, useStudyLanguage, withLanguageParam } from '../lib/i18n/participant.ts'
import { useAccountLinkToken } from '../lib/useAccountLinkToken.ts'

/**
 * The page of a password reset link (`/reset-password[?lang=xx]#<token>`):
 * the token is read from the fragment and removed from the address bar, and
 * checked without being used — an expired, used or replaced link offers a
 * new one instead of the form. Then the person chooses a new password
 * (registration's rules). The server ends every session of the account, so
 * the page ends this tab's too and leads to sign-in.
 */
export default function ResetPasswordPage() {
  const token = useAccountLinkToken()
  // A new link in the same tab starts over.
  return <ResetPasswordForm key={token ?? ''} token={token} />
}

function ResetPasswordForm({ token }: { token: string | null }) {
  const location = useLocation()
  const language = languageFromSearch(location.search)
  const t = useParticipantDictionary(language)
  useStudyLanguage(language)
  const { user } = useAuth()
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [apiError, setApiError] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(token === null)
  const [checking, setChecking] = useState(token !== null)
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)

  // Only the server's "this link does not work" hides the form: a network
  // failure or any other answer shows it (the submit checks the link again).
  useEffect(() => {
    if (!token) return
    let active = true
    endpoints.checkAccountLink({ token, purpose: 'password_reset' }).then(
      () => {
        if (active) setChecking(false)
      },
      (error: unknown) => {
        if (!active) return
        if (error instanceof ApiError && error.code === AUTH_ERROR_CODES.invalidToken) setInvalid(true)
        setChecking(false)
      },
    )
    return () => {
      active = false
    }
  }, [token])

  if (!t) return <ParticipantLoading />

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!t || !token) return
    setApiError(null)
    if (password.length < AUTH_LIMITS.passwordMinLength) {
      setFieldError(t.auth.passwordTooShort)
      return
    }
    setFieldError(null)
    setSubmitting(true)
    try {
      await endpoints.resetPassword({ token, password, ...(language ? { language } : {}) })
      // Every session of the account was ended by the server: this tab's too.
      if (user) await endpoints.logout()
      setDone(true)
    } catch (error) {
      if (error instanceof ApiError && error.code === AUTH_ERROR_CODES.invalidToken) setInvalid(true)
      else setApiError(error instanceof ApiError && error.status === 429 ? t.auth.tooManyAttempts : t.auth.genericError)
    } finally {
      setSubmitting(false)
    }
  }

  const signIn = withLanguageParam('/login', language)
  return (
    <div className="page-narrow" lang={language ?? 'en'}>
      <div className="card" style={{ padding: '32px 32px 28px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, marginBottom: 24, textAlign: 'center' }}>
          <BrandWordmark large />
          <h1 style={{ fontSize: 22, fontWeight: 500 }}>{t.auth.resetTitle}</h1>
          {!done && !invalid && !checking && <p className="muted">{t.auth.resetIntro}</p>}
        </div>

        {checking ? (
          <div role="status" style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'center' }}>
            <Spinner size={24} label="" />
            <span>{t.auth.checkingLink}</span>
          </div>
        ) : done ? (
          <>
            <p role="status" style={{ lineHeight: 1.55 }}>{t.auth.passwordChanged}</p>
            <Link to={signIn} className="btn btn-primary" style={{ width: '100%', marginTop: 16 }}>{t.auth.signIn}</Link>
          </>
        ) : invalid ? (
          <>
            <p role="alert" style={{ lineHeight: 1.55 }}>{t.auth.resetLinkUnusable}</p>
            <p className="muted" style={{ marginTop: 8, lineHeight: 1.55 }}>{t.auth.resetLinkRules}</p>
            <Link to={withLanguageParam('/forgot-password', language)} className="btn btn-primary" style={{ width: '100%', marginTop: 16 }}>
              {t.auth.requestNewLink}
            </Link>
          </>
        ) : (
          <form onSubmit={onSubmit} noValidate>
            {apiError && <div className="form-error" role="alert" style={{ marginBottom: 16 }}>{apiError}</div>}
            <div className="field">
              <label htmlFor="reset-password">{t.auth.newPassword}</label>
              <div style={{ position: 'relative' }}>
                <input
                  id="reset-password"
                  className="input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  autoFocus
                  style={{ paddingRight: 44 }}
                  maxLength={AUTH_LIMITS.passwordMaxLength}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                  aria-invalid={Boolean(fieldError)}
                  aria-describedby={fieldError ? 'reset-password-error' : undefined}
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setShowPassword((shown) => !shown)}
                  aria-label={showPassword ? t.auth.hidePassword : t.auth.showPassword}
                  style={{ position: 'absolute', right: 2, top: 2, width: 36, height: 36 }}
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z" />
                    <circle cx="12" cy="12" r="3" />
                    {showPassword && <line x1="4" y1="4" x2="20" y2="20" />}
                  </svg>
                </button>
              </div>
              {fieldError && <div id="reset-password-error" className="form-error">{fieldError}</div>}
            </div>
            <button type="submit" className="btn btn-primary" disabled={submitting} style={{ width: '100%', marginTop: 8 }}>
              {submitting ? t.auth.savingNewPassword : t.auth.saveNewPassword}
            </button>
          </form>
        )}

        {!done && (
          <p className="muted" style={{ marginTop: 20, textAlign: 'center' }}>
            <Link to={signIn} style={{ color: 'var(--link)' }}>{t.auth.backToSignIn}</Link>
          </p>
        )}
      </div>
    </div>
  )
}
