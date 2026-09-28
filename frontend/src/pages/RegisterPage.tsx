import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { getRegistrationOptions } from '../api/endpoints.ts'
import type { ResearcherSignupMode } from '../api/types.ts'
import BrandWordmark from '../components/BrandWordmark.tsx'
import type { AccountType } from '../context/AuthContext.tsx'
import { useAuth } from '../context/useAuth.ts'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HANDLE_RE = /^[a-zA-Z0-9_]{3,30}$/
const isLocalPath = (value: unknown): value is string => typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')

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
  handle?: string
  participantId?: string
  displayName?: string
  password?: string
  signupCode?: string
}

export default function RegisterPage() {
  const { user, ready, register } = useAuth()
  const location = useLocation()
  const [searchParams] = useSearchParams()

  const from = (location.state as { from?: unknown } | null)?.from
  const roleFromState = (location.state as { role?: unknown } | null)?.role
  const fromQuery = searchParams.get('from')
  const roleQuery = searchParams.get('role')
  const cleanFrom =
    isLocalPath(from)
      ? from
      : isLocalPath(fromQuery)
        ? fromQuery
        : '/'
  const initialRole: AccountType =
    roleFromState === 'researcher' || roleFromState === 'participant'
      ? roleFromState
      : roleQuery === 'researcher' || roleQuery === 'participant'
        ? roleQuery
        : cleanFrom.startsWith('/participant')
          ? 'participant'
          : 'researcher'

  const [chosenType, setChosenType] = useState<AccountType>(initialRole)
  /** null until GET /auth/registration-options answered (unreachable → 'open'; the server enforces the policy anyway). */
  const [signupMode, setSignupMode] = useState<ResearcherSignupMode | null>(null)
  const [signupCode, setSignupCode] = useState('')
  const [codeRejected, setCodeRejected] = useState(false)
  const codeInputRef = useRef<HTMLInputElement | null>(null)
  const [email, setEmail] = useState('')
  const [handle, setHandle] = useState('')
  const [participantId, setParticipantId] = useState('')
  const [contactAgain, setContactAgain] = useState(false)
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [apiError, setApiError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    getRegistrationOptions({ signal: controller.signal })
      .then((options) => setSignupMode(options.researcherSignup))
      .catch(() => {
        if (!controller.signal.aborted) setSignupMode('open')
      })
    return () => controller.abort()
  }, [])

  const researcherClosed = signupMode === 'closed'
  // A closed server cannot register researchers: a researcher preselection falls back to participant.
  const accountType: AccountType = researcherClosed && chosenType === 'researcher' ? 'participant' : chosenType
  const needsCode = accountType === 'researcher' && signupMode === 'code'
  const dest = cleanFrom !== '/'
    ? cleanFrom
    : accountType === 'participant'
      ? '/participant'
      : accountType === 'researcher'
        ? '/researcher'
        : cleanFrom

  // Already signed in (or registration just succeeded): move along.
  if (ready && user) return <Navigate to={dest} replace />

  const cleanParticipantId = participantId.trim()
  const generatedHandle = cleanParticipantId
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 30)
  const cleanHandle = accountType === 'participant' ? generatedHandle : handle.trim().replace(/^@/, '')
  const cleanDisplayName = accountType === 'participant' ? displayName.trim() || cleanParticipantId : displayName.trim()
  const cleanSignupCode = signupCode.trim()

  function validate(): boolean {
    const errs: FieldErrors = {}
    if (!EMAIL_RE.test(email.trim())) errs.email = 'Enter a valid email address.'
    if (accountType === 'participant' && cleanParticipantId.length < 3) errs.participantId = 'Enter your participant ID.'
    if (!HANDLE_RE.test(cleanHandle))
      errs.handle = 'Handle must be 3-30 characters: letters, numbers or underscores.'
    if (!cleanDisplayName) errs.displayName = 'Enter a username or display name.'
    else if (cleanDisplayName.length > 50) errs.displayName = 'Display name must be 50 characters or fewer.'
    if (password.length < 8) errs.password = 'Password must be at least 8 characters.'
    if (needsCode && !cleanSignupCode) errs.signupCode = 'Enter the researcher access code.'
    setFieldErrors(errs)
    return Object.keys(errs).length === 0
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setApiError(null)
    setCodeRejected(false)
    if (!validate()) return
    setSubmitting(true)
    try {
      await register(
        {
          email: email.trim(),
          password,
          handle: cleanHandle,
          displayName: cleanDisplayName,
          accountType,
          researcherSignupCode: needsCode ? cleanSignupCode : undefined,
        },
        { accountType, participantId: cleanParticipantId || undefined, contactAgain },
      )
      // AuthContext now has the user — the <Navigate> above takes over.
    } catch (err) {
      // e.g. 409 CONFLICT: "Email or handle already taken"; 403 FORBIDDEN: researcher signup closed / bad code
      setApiError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')
      setSubmitting(false)
      if (err instanceof ApiError && err.status === 403 && needsCode) {
        setCodeRejected(true)
        codeInputRef.current?.focus()
      }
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
          <h1 style={{ fontSize: 22, fontWeight: 500 }}>Create your account</h1>
          <p className="muted">Choose the account type that matches how you will use the platform.</p>
        </div>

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
            <legend>Account type</legend>
            <div className="chip-row" style={{ marginBottom: 0 }}>
              <button
                type="button"
                className={accountType === 'researcher' ? 'chip active' : 'chip'}
                aria-pressed={accountType === 'researcher'}
                aria-describedby={researcherClosed ? 'reg-researcher-closed' : undefined}
                onClick={() => setChosenType('researcher')}
                disabled={submitting || researcherClosed}
              >
                Researcher
              </button>
              <button
                type="button"
                className={accountType === 'participant' ? 'chip active' : 'chip'}
                aria-pressed={accountType === 'participant'}
                onClick={() => setChosenType('participant')}
                disabled={submitting}
              >
                Participant
              </button>
            </div>
            {researcherClosed && (
              <p id="reg-researcher-closed" className="muted" style={{ fontSize: 12 }}>
                Researcher registration is disabled on this server. Ask an administrator to create your researcher
                account; participants can still sign up.
              </p>
            )}
          </fieldset>

          <div className="field">
            <label htmlFor="reg-email">Email</label>
            <input
              id="reg-email"
              className="input"
              type="email"
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? 'reg-email-error' : undefined}
            />
            {fieldErrors.email && <div id="reg-email-error" className="form-error">{fieldErrors.email}</div>}
          </div>

          {accountType === 'participant' ? (
            <>
              <div className="field">
                <label htmlFor="reg-participant">Participant ID</label>
                <input
                  id="reg-participant"
                  className="input"
                  type="text"
                  autoComplete="username"
                  placeholder="Prolific ID or study participant ID"
                  value={participantId}
                  onChange={(e) => setParticipantId(e.target.value)}
                  disabled={submitting}
                />
                {fieldErrors.participantId && <div className="form-error">{fieldErrors.participantId}</div>}
                {fieldErrors.handle && <div className="form-error">{fieldErrors.handle}</div>}
              </div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', color: 'var(--text-2)', marginBottom: 16 }}>
                <input
                  type="checkbox"
                  checked={contactAgain}
                  onChange={(e) => setContactAgain(e.currentTarget.checked)}
                  disabled={submitting}
                  style={{ accentColor: 'var(--accent)' }}
                />
                I can be contacted again for similar experiments
              </label>
            </>
          ) : (
            <>
              <div className="field">
                <label htmlFor="reg-handle">Researcher handle</label>
                <div style={{ position: 'relative' }}>
                  <span
                    aria-hidden="true"
                    style={{ position: 'absolute', left: 12, top: 0, lineHeight: '40px', color: 'var(--text-2)' }}
                  >
                    @
                  </span>
                  <input
                    id="reg-handle"
                    className="input"
                    type="text"
                    autoComplete="username"
                    placeholder="your_lab"
                    style={{ paddingLeft: 28 }}
                    value={handle}
                    onChange={(e) => setHandle(e.target.value)}
                    disabled={submitting}
                  />
                </div>
                {fieldErrors.handle && <div className="form-error">{fieldErrors.handle}</div>}
              </div>
              {needsCode && (
                <div className="field">
                  <label htmlFor="reg-code">Researcher access code</label>
                  <input
                    id="reg-code"
                    ref={codeInputRef}
                    className="input"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={signupCode}
                    onChange={(e) => {
                      setSignupCode(e.target.value)
                      setCodeRejected(false)
                    }}
                    disabled={submitting}
                    aria-invalid={Boolean(fieldErrors.signupCode) || codeRejected}
                    aria-describedby={fieldErrors.signupCode ? 'reg-code-error' : 'reg-code-hint'}
                  />
                  {fieldErrors.signupCode ? (
                    <div id="reg-code-error" className="form-error">{fieldErrors.signupCode}</div>
                  ) : (
                    <div id="reg-code-hint" className="muted" style={{ fontSize: 12 }}>
                      Researcher accounts on this server require an access code from its administrator.
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          <div className="field">
            <label htmlFor="reg-name">{accountType === 'participant' ? 'Username' : 'Display name'}</label>
            <input
              id="reg-name"
              className="input"
              type="text"
              autoComplete="name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              disabled={submitting}
              placeholder={accountType === 'participant' ? 'Optional public username' : ''}
            />
            {fieldErrors.displayName && <div className="form-error">{fieldErrors.displayName}</div>}
          </div>

          <div className="field">
            <label htmlFor="reg-password">Password</label>
            <div style={{ position: 'relative' }}>
              <input
                id="reg-password"
                className="input"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                style={{ paddingRight: 44 }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
              />
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                style={{ position: 'absolute', right: 2, top: 2, width: 36, height: 36 }}
              >
                <EyeIcon open={showPassword} />
              </button>
            </div>
            {fieldErrors.password && <div className="form-error">{fieldErrors.password}</div>}
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || (accountType === 'researcher' && signupMode === null)}
            style={{ width: '100%', marginTop: 8 }}
          >
            {submitting ? 'Creating account…' : 'Create account'}
          </button>
        </form>

        <p className="muted" style={{ marginTop: 20, textAlign: 'center' }}>
          Already have an account?{' '}
          <Link
            to={`/login?role=${accountType}&from=${encodeURIComponent(dest)}`}
            state={{ from: dest, role: accountType }}
            style={{ color: 'var(--link)' }}
          >
            Sign in
          </Link>
        </p>
      </div>
    </div>
  )
}
