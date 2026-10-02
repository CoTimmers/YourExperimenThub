import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import BrandWordmark from '../components/BrandWordmark.tsx'
import type { AccountType } from '../context/AuthContext.tsx'
import { useAuth } from '../context/useAuth.ts'
import { participantAuthErrorMessage } from '../lib/authErrors.ts'
import { languageFromSearch, participantStrings, useParticipantDictionary, useStudyLanguage, withLanguageParam } from '../lib/i18n/participant.ts'
import { storedOutboxItemCount } from '../lib/experiments/outbox.ts'
import { activeAccountStorageScope } from '../lib/experiments/storage.ts'
import { redirectTarget } from '../lib/safeRedirect.ts'
import { AUTH_LIMITS } from '../lib/authLimits.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function BrandMark() {
  return <BrandWordmark large />
}

function EyeIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z" />
      <circle cx="12" cy="12" r="3" />
      {open && <line x1="4" y1="4" x2="20" y2="20" />}
    </svg>
  )
}

interface FieldErrors {
  email?: string
  password?: string
}

export default function LoginPage() {
  const { user, ready, accountProfile, login } = useAuth()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  // Reached from a study link: the page speaks the study's language (`?lang=`, kept on the way to registration).
  const studyLanguage = languageFromSearch(location.search)
  const studyDictionary = useParticipantDictionary(studyLanguage)
  const t = studyLanguage ? studyDictionary : null
  // Study answers of a session that ended without a logout (or kept at sign-out) wait for the same account.
  // Only the device owner's answers are kept (any other account's leftovers are purged at sign-in).
  const [keptStudyAnswers] = useState(() => {
    const owner = activeAccountStorageScope()
    return owner !== 'anonymous' && storedOutboxItemCount(owner) > 0
  })
  useStudyLanguage(studyLanguage)
  // "Forgot your password?" only where the server can email the link.
  const { capabilities } = usePlatformCapabilities()

  const roleFromState = (location.state as { role?: unknown } | null)?.role
  const roleQuery = searchParams.get('role')
  // Only same-origin local paths are followed (lib/safeRedirect.ts).
  const cleanFrom = redirectTarget(location.state, location.search)
  const initialRole: AccountType | null =
    roleFromState === 'researcher' || roleFromState === 'participant'
      ? roleFromState
      : roleQuery === 'researcher' || roleQuery === 'participant'
        ? roleQuery
        : cleanFrom.startsWith('/participant')
          ? 'participant'
          : cleanFrom.startsWith('/researcher')
            ? 'researcher'
            : null

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [accountType, setAccountType] = useState<AccountType | null>(initialRole)
  const [showPassword, setShowPassword] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [apiError, setApiError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const dest = cleanFrom !== '/'
    ? cleanFrom
    : accountType === 'participant'
      ? '/participant'
      : accountType === 'researcher'
        ? '/researcher'
        : cleanFrom
  const signedInDest =
    cleanFrom !== '/'
      ? cleanFrom
      : accountProfile?.accountType === 'participant'
        ? '/participant'
        : accountProfile?.accountType === 'researcher'
          ? '/researcher'
          : dest

  // Already signed in (or just signed in): go where the user was headed.
  if (ready && user) return <Navigate to={signedInDest} replace />
  // The study language's texts are on their way (no English flash).
  if (studyLanguage && !studyDictionary) return <ParticipantLoading />

  function validate(): boolean {
    const errs: FieldErrors = {}
    if (!EMAIL_RE.test(email.trim())) errs.email = t?.auth.invalidEmail ?? 'Enter a valid email address.'
    if (!password) errs.password = t?.auth.enterPassword ?? 'Enter your password.'
    setFieldErrors(errs)
    return Object.keys(errs).length === 0
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setApiError(null)
    if (!validate()) return
    setSubmitting(true)
    try {
      await login(email.trim(), password, accountType ? { accountType } : undefined)
      // AuthContext now has the user — the <Navigate> above takes over.
    } catch (err) {
      setApiError(t
        ? participantAuthErrorMessage(err, t, 'login')
        : err instanceof Error ? err.message : 'Something went wrong. Please try again.')
      setSubmitting(false)
    }
  }

  return (
    <div className="page-narrow">
      <div className="card" style={{ padding: '32px 32px 28px' }}>
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 8,
            marginBottom: 24,
            textAlign: 'center',
          }}
        >
          <BrandMark />
          <h1 style={{ fontSize: 22, fontWeight: 500 }}>{t?.auth.signInTitle ?? 'Sign in'}</h1>
          <p className="muted">{t?.auth.signInSubtitle ?? 'to continue as a researcher or participant'}</p>
        </div>

        {keptStudyAnswers && (
          <div className="muted" role="status" style={{ marginBottom: 16, padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)' }}>
            {(t ?? participantStrings('en')).shell.sessionEndedPending}
          </div>
        )}

        {apiError && (
          <div
            className="form-error"
            role="alert"
            style={{
              background: 'rgba(255, 78, 69, 0.12)',
              border: '1px solid rgba(255, 78, 69, 0.4)',
              borderRadius: 8,
              padding: '10px 12px',
              marginBottom: 16,
            }}
          >
            {apiError}
          </div>
        )}

        <form onSubmit={onSubmit} noValidate>
          <fieldset className="field" style={{ border: 0, padding: 0 }}>
            <legend>{t?.auth.continueAs ?? 'Continue as'}</legend>
            <div className="chip-row" style={{ marginBottom: 0 }}>
              <button
                type="button"
                className={accountType === 'researcher' ? 'chip active' : 'chip'}
                aria-pressed={accountType === 'researcher'}
                onClick={() => setAccountType('researcher')}
                disabled={submitting}
              >
                {t?.auth.researcher ?? 'Researcher'}
              </button>
              <button
                type="button"
                className={accountType === 'participant' ? 'chip active' : 'chip'}
                aria-pressed={accountType === 'participant'}
                onClick={() => setAccountType('participant')}
                disabled={submitting}
              >
                {t?.auth.participant ?? 'Participant'}
              </button>
            </div>
          </fieldset>

          <div className="field">
            <label htmlFor="login-email">{t?.auth.email ?? 'Email'}</label>
            <input
              id="login-email"
              className="input"
              type="email"
              autoComplete="email"
              autoFocus
              maxLength={AUTH_LIMITS.emailMaxLength}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
            />
            {fieldErrors.email && <div id="login-email-error" className="form-error">{fieldErrors.email}</div>}
          </div>

          <div className="field">
            <label htmlFor="login-password">{t?.auth.password ?? 'Password'}</label>
            <div style={{ position: 'relative' }}>
              <input
                id="login-password"
                className="input"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                style={{ paddingRight: 44 }}
                maxLength={AUTH_LIMITS.passwordMaxLength}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
              />
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? t?.auth.hidePassword ?? 'Hide password' : t?.auth.showPassword ?? 'Show password'}
                style={{ position: 'absolute', right: 2, top: 2, width: 36, height: 36 }}
              >
                <EyeIcon open={showPassword} />
              </button>
            </div>
            {fieldErrors.password && <div className="form-error">{fieldErrors.password}</div>}
            {capabilities?.accountEmails && (
              <div style={{ marginTop: 6, fontSize: 13 }}>
                <Link
                  to={withLanguageParam('/forgot-password', studyLanguage)}
                  state={{ email: email.trim() }}
                  style={{ color: 'var(--link)' }}
                >
                  {(t ?? participantStrings('en')).auth.forgotPassword}
                </Link>
              </div>
            )}
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting}
            style={{ width: '100%', marginTop: 8 }}
          >
            {submitting ? t?.auth.signingIn ?? 'Signing in…' : t?.auth.signIn ?? 'Sign in'}
          </button>
        </form>

        <p className="muted" style={{ marginTop: 20, textAlign: 'center' }}>
          {t?.auth.noAccount ?? 'New to YourExperimenThub?'}{' '}
          <Link
            to={withLanguageParam(accountType ? `/register?role=${accountType}&from=${encodeURIComponent(dest)}` : '/register', studyLanguage)}
            state={{ from: dest, role: accountType ?? undefined }}
            style={{ color: 'var(--link)' }}
          >
            {t?.auth.createAccount ?? 'Create an account'}
          </Link>
        </p>
      </div>
    </div>
  )
}
