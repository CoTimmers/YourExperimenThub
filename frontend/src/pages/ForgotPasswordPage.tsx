import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { requestPasswordReset } from '../api/endpoints.ts'
import BrandWordmark from '../components/BrandWordmark.tsx'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import RecaptchaNotice from '../components/RecaptchaNotice.tsx'
import { AUTH_ERROR_CODES } from '../lib/accountLinks.ts'
import { captchaErrorMessage } from '../lib/authErrors.ts'
import { AUTH_LIMITS } from '../lib/authLimits.ts'
import { languageFromSearch, useParticipantDictionary, useStudyLanguage, withLanguageParam } from '../lib/i18n/participant.ts'
import { RECAPTCHA_ACTIONS, recaptchaToken, usePreloadRecaptcha } from '../lib/recaptcha.ts'
import { loadPlatformCapabilities, usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * "Forgot your password?" (API-CONTRACT.md "Auth"): asks for a reset link.
 * The server answers the same whether or not an account has the address, so
 * the page always says "if an account exists". Speaks the language of the
 * link (`?lang=`, carried from the sign-in page), as the email will. With
 * reCAPTCHA on, Google's script loads with this page and a token goes along.
 */
export default function ForgotPasswordPage() {
  const location = useLocation()
  const language = languageFromSearch(location.search)
  const t = useParticipantDictionary(language)
  useStudyLanguage(language)
  const { capabilities } = usePlatformCapabilities()
  // Only where the form is shown (a server without email delivery has none).
  usePreloadRecaptcha(capabilities?.accountEmails ? capabilities.recaptchaSiteKey : null)
  const initialEmail = (location.state as { email?: unknown } | null)?.email
  const [email, setEmail] = useState(typeof initialEmail === 'string' ? initialEmail : '')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [apiError, setApiError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)

  if (!t) return <ParticipantLoading />
  const unavailable = capabilities?.accountEmails === false

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!t) return
    setApiError(null)
    const address = email.trim()
    if (!EMAIL_RE.test(address)) {
      setFieldError(t.auth.invalidEmail)
      return
    }
    setFieldError(null)
    setSubmitting(true)
    try {
      const siteKey = (capabilities ?? await loadPlatformCapabilities().catch(() => null))?.recaptchaSiteKey
      let captchaToken: string | undefined
      if (siteKey) {
        try {
          captchaToken = await recaptchaToken(siteKey, RECAPTCHA_ACTIONS.forgotPassword)
        } catch {
          setApiError(t.auth.captchaLoadFailed)
          return
        }
      }
      await requestPasswordReset({ email: address, ...(language ? { language } : {}), ...(captchaToken ? { captchaToken } : {}) })
      setSentTo(address)
    } catch (error) {
      setApiError(error instanceof ApiError && error.code === AUTH_ERROR_CODES.emailDeliveryUnavailable
        ? t.auth.emailUnavailable
        : captchaErrorMessage(error, t.auth)
          ?? (error instanceof ApiError && error.status === 429 ? t.auth.tooManyAttempts : t.auth.genericError))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="page-narrow" lang={language ?? 'en'}>
      <div className="card" style={{ padding: '32px 32px 28px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, marginBottom: 24, textAlign: 'center' }}>
          <BrandWordmark large />
          <h1 style={{ fontSize: 22, fontWeight: 500 }}>{t.auth.forgotTitle}</h1>
          {!sentTo && !unavailable && <p className="muted">{t.auth.forgotIntro}</p>}
        </div>

        {unavailable ? (
          <p role="alert">{t.auth.emailUnavailable}</p>
        ) : sentTo ? (
          <p role="status" style={{ lineHeight: 1.55 }}>{t.auth.resetLinkSent(sentTo)}</p>
        ) : (
          <form onSubmit={onSubmit} noValidate>
            {apiError && (
              <div className="form-error" role="alert" style={{ marginBottom: 16 }}>{apiError}</div>
            )}
            <div className="field">
              <label htmlFor="forgot-email">{t.auth.email}</label>
              <input
                id="forgot-email"
                className="input"
                type="email"
                autoComplete="email"
                autoFocus
                maxLength={AUTH_LIMITS.emailMaxLength}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(fieldError)}
                aria-describedby={fieldError ? 'forgot-email-error' : undefined}
              />
              {fieldError && <div id="forgot-email-error" className="form-error">{fieldError}</div>}
            </div>
            <button type="submit" className="btn btn-primary" disabled={submitting} style={{ width: '100%', marginTop: 8 }}>
              {submitting ? t.auth.sendingResetLink : t.auth.sendResetLink}
            </button>
            {capabilities?.recaptchaSiteKey && <RecaptchaNotice strings={t.auth} />}
          </form>
        )}

        <p className="muted" style={{ marginTop: 20, textAlign: 'center' }}>
          <Link to={withLanguageParam('/login', language)} style={{ color: 'var(--link)' }}>{t.auth.backToSignIn}</Link>
        </p>
      </div>
    </div>
  )
}
