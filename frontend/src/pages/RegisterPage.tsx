import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { getRegistrationOptions } from '../api/endpoints.ts'
import type { ResearcherSignupMode } from '../api/types.ts'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import BrandWordmark from '../components/BrandWordmark.tsx'
import type { AccountType } from '../context/AuthContext.tsx'
import { useAuth } from '../context/useAuth.ts'
import { isParticipantHandle } from '../lib/accounts.ts'
import RecaptchaNotice from '../components/RecaptchaNotice.tsx'
import { captchaErrorMessage, participantAuthErrorMessage } from '../lib/authErrors.ts'
import { languageFromSearch, linkParts, participantStrings, useParticipantDictionary, useStudyLanguage, withLanguageParam } from '../lib/i18n/participant.ts'
import { RECAPTCHA_ACTIONS, recaptchaToken, usePreloadRecaptcha } from '../lib/recaptcha.ts'
import { redirectTarget } from '../lib/safeRedirect.ts'
import { AUTH_LIMITS } from '../lib/authLimits.ts'
import { TERMS_ERROR_CODES, termsVersionShown } from '../lib/terms.ts'
import { loadPlatformCapabilities, usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HANDLE_RE = /^[a-zA-Z0-9_]{3,30}$/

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
  displayName?: string
  password?: string
  signupCode?: string
  privacy?: string
  terms?: string
}

/** English text of the registration's privacy box (researchers, and participants outside a study link). */
const PRIVACY_ACKNOWLEDGE_EN = 'I have read the [privacy notice]'
/** English text of the registration's Terms of Use box. */
const TERMS_ACCEPT_EN = 'I accept the [Terms of Use]'
const TERMS_CHANGED_EN = 'The Terms of Use have just changed. Reload this page and read the new version.'

export default function RegisterPage() {
  const { user, ready, register } = useAuth()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  // Reached from a study link: the participant texts speak the study's language (`?lang=`).
  const studyLanguage = languageFromSearch(location.search)
  const studyDictionary = useParticipantDictionary(studyLanguage)
  const studyStrings = studyLanguage ? studyDictionary : null
  useStudyLanguage(studyLanguage)

  const roleFromState = (location.state as { role?: unknown } | null)?.role
  const roleQuery = searchParams.get('role')
  // Only same-origin local paths are followed (lib/safeRedirect.ts).
  const cleanFrom = redirectTarget(location.state, location.search)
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
  const [contactAgain, setContactAgain] = useState(false)
  const [privacyAcknowledged, setPrivacyAcknowledged] = useState(false)
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [apiError, setApiError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  // reCAPTCHA, when the operator enabled it: loaded with this page, a token sent with the form.
  const { capabilities } = usePlatformCapabilities()
  usePreloadRecaptcha(capabilities?.recaptchaSiteKey)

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
  // Researcher-only fields and messages stay in English; everything a participant reads follows the study.
  const t = accountType === 'participant' ? studyStrings : null
  const dest = cleanFrom !== '/'
    ? cleanFrom
    : accountType === 'participant'
      ? '/participant'
      : accountType === 'researcher'
        ? '/researcher'
        : cleanFrom

  // Already signed in (or registration just succeeded): move along.
  if (ready && user) return <Navigate to={dest} replace />
  // The study language's texts are on their way (no English flash).
  if (studyLanguage && !studyDictionary) return <ParticipantLoading />

  // The reCAPTCHA texts of the form's language (researchers: English).
  const authText = t?.auth ?? participantStrings(null).auth
  const privacyText = linkParts(t?.auth.privacyAcknowledge ?? PRIVACY_ACKNOWLEDGE_EN)
  const termsText = linkParts(t?.auth.termsAccept ?? TERMS_ACCEPT_EN)
  const cleanHandle = handle.trim().replace(/^@/, '').toLowerCase()
  const cleanDisplayName = displayName.trim()
  const cleanSignupCode = signupCode.trim()

  function validate(): boolean {
    const errs: FieldErrors = {}
    if (!EMAIL_RE.test(email.trim())) errs.email = t?.auth.invalidEmail ?? 'Enter a valid email address.'
    if (accountType === 'researcher') {
      if (!HANDLE_RE.test(cleanHandle)) errs.handle = 'Handle must be 3-30 characters: letters, numbers or underscores.'
      else if (isParticipantHandle(cleanHandle)) errs.handle = 'Handles starting with "participant_" are reserved.'
      if (!cleanDisplayName) errs.displayName = 'Enter a display name.'
      else if (cleanDisplayName.length > AUTH_LIMITS.displayNameMaxLength) errs.displayName = `Display name must be ${AUTH_LIMITS.displayNameMaxLength} characters or fewer.`
      if (needsCode && !cleanSignupCode) errs.signupCode = 'Enter the researcher access code.'
    }
    if (password.length < AUTH_LIMITS.passwordMinLength) errs.password = t?.auth.passwordTooShort ?? 'Password must be at least 8 characters.'
    if (!privacyAcknowledged) errs.privacy = t?.auth.privacyRequired ?? 'Please confirm that you have read the privacy notice.'
    if (!termsAccepted) errs.terms = t?.auth.termsRequired ?? 'Please accept the Terms of Use.'
    setFieldErrors(errs)
    return Object.keys(errs).length === 0
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setApiError(null)
    setCodeRejected(false)
    if (!validate()) return
    setSubmitting(true)
    // The server's optional services decide the Terms version shown and whether a reCAPTCHA token goes along.
    const server = capabilities ?? await loadPlatformCapabilities().catch(() => null)
    const termsVersion = termsVersionShown(server)
    let captchaToken: string | undefined
    if (server?.recaptchaSiteKey) {
      try {
        captchaToken = await recaptchaToken(server.recaptchaSiteKey, RECAPTCHA_ACTIONS.register)
      } catch {
        setApiError(authText.captchaLoadFailed)
        setSubmitting(false)
        return
      }
    }
    try {
      // Participants register with credentials only: the server names the
      // account, so a study identifier never becomes a public name (contract C12).
      // The contact consent is stored with the account (changed later in the
      // account settings); the privacy box and the Terms of Use (the version
      // this page shows) are required for everyone.
      await register(
        accountType === 'participant'
          ? {
              accountType,
              email: email.trim(),
              password,
              privacyNoticeAcknowledged: true,
              termsVersion,
              contactAgain,
              // The email confirmation is written in the study link's language.
              ...(studyLanguage && studyLanguage !== 'en' ? { language: studyLanguage } : {}),
              ...(captchaToken ? { captchaToken } : {}),
            }
          : {
              accountType,
              email: email.trim(),
              password,
              handle: cleanHandle,
              displayName: cleanDisplayName,
              ...(needsCode ? { researcherSignupCode: cleanSignupCode } : {}),
              privacyNoticeAcknowledged: true,
              termsVersion,
              ...(captchaToken ? { captchaToken } : {}),
            },
      )
      // AuthContext now has the user — the <Navigate> above takes over.
    } catch (err) {
      // e.g. 409 CONFLICT: "Email or handle already taken"; 403 FORBIDDEN: researcher signup closed / bad code;
      // 409 TERMS_CHANGED: this page shows an older version of the Terms of Use than the server's.
      setApiError(err instanceof ApiError && err.code === TERMS_ERROR_CODES.changed
        ? t?.auth.termsChanged ?? TERMS_CHANGED_EN
        : t
          ? participantAuthErrorMessage(err, t, 'register')
          : captchaErrorMessage(err, authText) ?? (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'))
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
          <h1 style={{ fontSize: 22, fontWeight: 500 }}>{studyStrings?.auth.registerTitle ?? 'Create your account'}</h1>
          <p className="muted">{studyStrings?.auth.registerSubtitle ?? 'Choose the account type that matches how you will use the platform.'}</p>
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
            <legend>{studyStrings?.auth.accountType ?? 'Account type'}</legend>
            <div className="chip-row" style={{ marginBottom: 0 }}>
              <button
                type="button"
                className={accountType === 'researcher' ? 'chip active' : 'chip'}
                aria-pressed={accountType === 'researcher'}
                aria-describedby={researcherClosed ? 'reg-researcher-closed' : undefined}
                onClick={() => setChosenType('researcher')}
                disabled={submitting || researcherClosed}
              >
                {studyStrings?.auth.researcher ?? 'Researcher'}
              </button>
              <button
                type="button"
                className={accountType === 'participant' ? 'chip active' : 'chip'}
                aria-pressed={accountType === 'participant'}
                onClick={() => setChosenType('participant')}
                disabled={submitting}
              >
                {studyStrings?.auth.participant ?? 'Participant'}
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
            <label htmlFor="reg-email">{studyStrings?.auth.email ?? 'Email'}</label>
            <input
              id="reg-email"
              className="input"
              type="email"
              autoComplete="email"
              autoFocus
              maxLength={AUTH_LIMITS.emailMaxLength}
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
              <p className="muted" style={{ fontSize: 13, marginBottom: 12 }}>
                {t?.auth.participantNote ?? 'Participant accounts need only an email address and a password. If a study gave you a participant or recruitment ID (for example a Prolific ID), the study link passes it on, or the study asks for it.'}
              </p>
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: 'var(--text-2)', marginBottom: 4 }}>
                <input
                  type="checkbox"
                  checked={contactAgain}
                  onChange={(e) => setContactAgain(e.currentTarget.checked)}
                  disabled={submitting}
                  aria-describedby="reg-contact-hint"
                  style={{ accentColor: 'var(--accent)', marginTop: 3 }}
                />
                {t?.auth.contactAgain ?? 'I agree to be contacted again for similar studies'}
              </label>
              <p id="reg-contact-hint" className="muted" style={{ fontSize: 12, margin: '0 0 16px 24px' }}>
                {t?.auth.contactAgainHint ?? 'Optional. You can change this at any time in your account settings.'}
              </p>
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
                    /* One more than the handle limit: a typed leading "@" is dropped. */
                    maxLength={AUTH_LIMITS.handleMaxLength + 1}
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
                    maxLength={AUTH_LIMITS.researcherSignupCodeMaxLength}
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

          {accountType === 'researcher' && (
            <div className="field">
              <label htmlFor="reg-name">Display name</label>
              <input
                id="reg-name"
                className="input"
                type="text"
                autoComplete="name"
                maxLength={AUTH_LIMITS.displayNameMaxLength}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={submitting}
              />
              {fieldErrors.displayName && <div className="form-error">{fieldErrors.displayName}</div>}
            </div>
          )}

          <div className="field">
            <label htmlFor="reg-password">{studyStrings?.auth.password ?? 'Password'}</label>
            <div style={{ position: 'relative' }}>
              <input
                id="reg-password"
                className="input"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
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
                aria-label={showPassword ? studyStrings?.auth.hidePassword ?? 'Hide password' : studyStrings?.auth.showPassword ?? 'Show password'}
                style={{ position: 'absolute', right: 2, top: 2, width: 36, height: 36 }}
              >
                <EyeIcon open={showPassword} />
              </button>
            </div>
            {fieldErrors.password && <div className="form-error">{fieldErrors.password}</div>}
          </div>

          <div className="field">
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: 'var(--text-2)' }}>
              <input
                type="checkbox"
                checked={privacyAcknowledged}
                onChange={(e) => {
                  setPrivacyAcknowledged(e.currentTarget.checked)
                  setFieldErrors((current) => ({ ...current, privacy: undefined }))
                }}
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.privacy)}
                aria-describedby={fieldErrors.privacy ? 'reg-privacy-error' : undefined}
                style={{ accentColor: 'var(--accent)', marginTop: 3 }}
              />
              <span>
                {privacyText.before}
                <Link
                  to={withLanguageParam('/privacy', t ? studyLanguage : null)}
                  target="_blank"
                  rel="noopener"
                  style={{ color: 'var(--link)' }}
                >
                  {privacyText.link}
                </Link>
                {privacyText.after}
              </span>
            </label>
            {fieldErrors.privacy && <div id="reg-privacy-error" className="form-error">{fieldErrors.privacy}</div>}
          </div>

          <div className="field">
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: 'var(--text-2)' }}>
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => {
                  setTermsAccepted(e.currentTarget.checked)
                  setFieldErrors((current) => ({ ...current, terms: undefined }))
                }}
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.terms)}
                aria-describedby={fieldErrors.terms ? 'reg-terms-error' : undefined}
                style={{ accentColor: 'var(--accent)', marginTop: 3 }}
              />
              <span>
                {termsText.before}
                <Link
                  to={withLanguageParam('/terms', t ? studyLanguage : null)}
                  target="_blank"
                  rel="noopener"
                  style={{ color: 'var(--link)' }}
                >
                  {termsText.link}
                </Link>
                {termsText.after}
              </span>
            </label>
            {fieldErrors.terms && <div id="reg-terms-error" className="form-error">{fieldErrors.terms}</div>}
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || (accountType === 'researcher' && signupMode === null)}
            style={{ width: '100%', marginTop: 8 }}
          >
            {submitting ? t?.auth.creatingAccount ?? 'Creating account…' : t?.auth.createAccountButton ?? 'Create account'}
          </button>
          {capabilities?.recaptchaSiteKey && <RecaptchaNotice strings={authText} />}
        </form>

        <p className="muted" style={{ marginTop: 20, textAlign: 'center' }}>
          {studyStrings?.auth.haveAccount ?? 'Already have an account?'}{' '}
          <Link
            to={withLanguageParam(`/login?role=${accountType}&from=${encodeURIComponent(dest)}`, studyLanguage)}
            state={{ from: dest, role: accountType }}
            style={{ color: 'var(--link)' }}
          >
            {studyStrings?.auth.signIn ?? 'Sign in'}
          </Link>
        </p>
      </div>
    </div>
  )
}
