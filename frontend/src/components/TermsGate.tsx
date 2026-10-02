import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { acceptTerms, getPlatformCapabilities, getResearchExperimentByCode } from '../api/endpoints.ts'
import { useAuth } from '../context/useAuth.ts'
import { isParticipantLanguage, type ParticipantLanguage } from '../lib/experimentContract.ts'
import { resumeParticipantOutbox } from '../lib/experiments/outbox.ts'
import {
  languageFromSearch,
  linkParts,
  preferredParticipantLanguage,
  rememberedStudyLanguage,
  useParticipantDictionary,
  useShellLanguage,
  useStudyLanguage,
  withLanguageParam,
} from '../lib/i18n/participant.ts'
import { useModalFocus } from '../lib/modalFocus.ts'
import { normalizePlatformCapabilities } from '../lib/platformCapabilities.ts'
import { TERMS_ERROR_CODES, TERMS_REQUIRED_EVENT, TERMS_VERSION, acceptedCurrentTerms, termsVersionShown } from '../lib/terms.ts'
import { loadPlatformCapabilities, usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'
import ParticipantLoading from './ParticipantLoading.tsx'

/**
 * Pages that stay usable while the terms wait (with the acceptance shown
 * above them): reading the texts, the account's own data, and the pages of
 * the emailed account links (their API calls need no session).
 */
const OPEN_PATHS = ['/terms', '/privacy', '/account', '/account/deleted', '/forgot-password', '/reset-password', '/verify-email']

/** The study code of a study route (`/experiment/:code`, or a watch page opened with `?experiment=`). */
function studyCodeOf(pathname: string, search: string): string | null {
  const match = /^\/experiment\/([^/]+)/.exec(pathname)
  if (match) {
    try {
      return decodeURIComponent(match[1]!)
    } catch {
      return null
    }
  }
  return pathname.startsWith('/watch/') ? new URLSearchParams(search).get('experiment') : null
}

/**
 * The language of the acceptance: a study's own inside a study (participants
 * see it in the study language — from the link, this tab's memory, else the
 * public study payload), the page's otherwise; a participant elsewhere gets
 * their browser's language, a researcher English.
 */
function useGateLanguage(active: boolean, accountType: string | undefined): ParticipantLanguage | null {
  const location = useLocation()
  const shell = useShellLanguage()
  const code = studyCodeOf(location.pathname, location.search)
  const known = shell
    ?? languageFromSearch(location.search)
    ?? (code ? rememberedStudyLanguage(code) : null)
  const [fetched, setFetched] = useState<{ code: string; language: ParticipantLanguage | null } | null>(null)
  const lookUp = active && !known && code !== null
  useEffect(() => {
    if (!lookUp || !code) return
    let cancelled = false
    const controller = new AbortController()
    getResearchExperimentByCode(code, { signal: controller.signal })
      .then((payload) => {
        const language = (payload as { experiment?: { participantLanguage?: unknown } }).experiment?.participantLanguage
        return isParticipantLanguage(language) ? language : null
      }, () => null)
      .then((language) => {
        if (!cancelled) setFetched({ code, language })
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [code, lookUp])
  if (known) return known
  if (lookUp && fetched?.code !== code) return null
  const studyLanguage = fetched?.code === code ? fetched.language : null
  return studyLanguage ?? (accountType === 'participant' ? preferredParticipantLanguage(location.search) : 'en')
}

/** The text's version of an accepted version (`2026-10-02+recaptcha` → `2026-10-02`). */
function textVersionOf(version: string | null | undefined): string {
  return (version ?? '').split('+', 1)[0]!
}

/**
 * The Terms of Use gate (API-CONTRACT.md "Terms of Use"): a signed-in
 * account that has not accepted the version in force — `TERMS_VERSION` plus
 * the optional services the server runs (`termsVersionShown`) — is asked to, in a modal
 * that replaces the page — nothing behind it runs, so nothing is refused
 * (the API answers 403 TERMS_NOT_ACCEPTED to any change before). The terms,
 * the privacy notice, the account settings (download, deletion) and the
 * account-link pages stay open, with the acceptance shown above them. A page older than the
 * server's terms (the API refused a request although this build's version
 * is accepted) asks for a reload instead.
 */
export default function TermsGate({ children }: { children: ReactNode }) {
  const { user, refreshUser } = useAuth()
  const location = useLocation()
  const { capabilities, failed } = usePlatformCapabilities()
  // The version this page shows: null while the server's services are unknown.
  const inForce = capabilities || failed ? termsVersionShown(capabilities) : null
  const [serverAhead, setServerAhead] = useState(false)
  useEffect(() => {
    // The API refused a change for the terms. When the server's version is
    // not the one this page shows (newer terms, or the operator turned an
    // optional service on or off since the page was loaded), the page must
    // be reloaded to show them; otherwise the account's acceptance is re-read
    // (the gate below then asks for the terms if needed).
    let cancelled = false
    const onRequired = () => {
      getPlatformCapabilities().then((fresh) => {
        if (cancelled) return
        const version = fresh.terms.version
        const shown = inForce ?? termsVersionShown(normalizePlatformCapabilities(fresh))
        if (version && version !== shown) setServerAhead(true)
        else void refreshUser()
      }, () => { /* Unknown: the next refused request asks again. */ })
    }
    window.addEventListener(TERMS_REQUIRED_EVENT, onRequired)
    return () => {
      cancelled = true
      window.removeEventListener(TERMS_REQUIRED_EVENT, onRequired)
    }
  }, [inForce, refreshUser])

  // Until the server's services are known, only an older text asks (the full version follows).
  const needsAcceptance = Boolean(user) && (inForce !== null
    ? !acceptedCurrentTerms(user, inForce)
    : textVersionOf(user?.termsVersion) !== TERMS_VERSION)
  const needsReload = Boolean(user) && !needsAcceptance && serverAhead
  const active = needsAcceptance || needsReload
  const language = useGateLanguage(active, user?.accountType)
  if (!active) return children
  const open = OPEN_PATHS.includes(location.pathname)
  const panel = language
    ? <TermsAcceptance language={language} reload={needsReload} modal={!open} version={inForce} />
    : <ParticipantLoading />
  if (open) {
    return (
      <>
        {panel}
        {children}
      </>
    )
  }
  return panel
}

const KEEP_OPEN = () => {}

function TermsAcceptance({ language, reload, modal, version }: { language: ParticipantLanguage; reload: boolean; modal: boolean; version: string | null }) {
  const dictionary = useParticipantDictionary(language)
  // While the dialog replaces the page, the chrome (footer, <html lang>) speaks its language.
  useStudyLanguage(modal ? language : null)
  const { updateUser, logout } = useAuth()
  const dialogRef = useRef<HTMLDivElement>(null)
  // Nothing closes it but accepting or signing out (a stable no-op: the focus is set once).
  useModalFocus(dialogRef, { open: modal && dictionary !== null, onClose: KEEP_OPEN })
  const [accepted, setAccepted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<'failed' | 'changed' | null>(null)
  if (!dictionary) return modal ? <ParticipantLoading /> : null
  const t = dictionary.terms
  const alternatives = linkParts(t.alternatives)

  async function accept() {
    setSaving(true)
    setError(null)
    try {
      const target = version ?? termsVersionShown(await loadPlatformCapabilities().catch(() => null))
      updateUser(await acceptTerms(target))
      // Study answers the API refused meanwhile are delivered now.
      resumeParticipantOutbox()
    } catch (err) {
      setError(err instanceof ApiError && err.code === TERMS_ERROR_CODES.changed ? 'changed' : 'failed')
      setSaving(false)
    }
  }

  const body = (
    <div
      ref={dialogRef}
      role={modal ? 'dialog' : 'region'}
      aria-modal={modal ? true : undefined}
      aria-labelledby="terms-gate-title"
      lang={language}
      className="terms-gate__card"
      style={{ width: 'min(520px, 100%)', padding: 22, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-raised)', boxShadow: modal ? '0 24px 60px rgba(0, 0, 0, .4)' : 'none', margin: modal ? 0 : '16px auto' }}
    >
      <h2 id="terms-gate-title" style={{ marginBottom: 8, fontSize: 20, fontWeight: 650 }}>{t.gateTitle}</h2>
      {reload || error === 'changed' ? (
        <>
          <p style={{ color: 'var(--text-2)', lineHeight: 1.5 }}>{reload ? t.reloadIntro : dictionary.auth.termsChanged}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
            <button type="button" className="btn" onClick={() => void logout()}>{t.signOut}</button>
            <button type="button" className="btn btn-primary" data-autofocus onClick={() => window.location.reload()}>{t.reload}</button>
          </div>
        </>
      ) : (
        <>
          <p style={{ color: 'var(--text-2)', lineHeight: 1.5 }}>{t.gateIntro}</p>
          <p style={{ marginTop: 10 }}>
            <Link to={withLanguageParam('/terms', language)} target="_blank" rel="noopener" style={{ color: 'var(--link)' }}>{t.read}</Link>
          </p>
          <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 14, lineHeight: 1.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              data-autofocus
              checked={accepted}
              disabled={saving}
              onChange={(event) => setAccepted(event.currentTarget.checked)}
              style={{ marginTop: 4, accentColor: 'var(--accent)' }}
            />
            <span>{t.accept}</span>
          </label>
          {error === 'failed' && <div className="form-error" role="alert" style={{ marginTop: 10 }}>{t.failed}</div>}
          <p className="muted" style={{ marginTop: 14, fontSize: 13, lineHeight: 1.5 }}>
            {alternatives.before}
            <Link to={withLanguageParam('/account', language)} style={{ color: 'var(--link)' }}>{alternatives.link}</Link>
            {alternatives.after}
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
            <button type="button" className="btn" disabled={saving} onClick={() => void logout()}>{t.signOut}</button>
            <button type="button" className="btn btn-primary" disabled={!accepted || saving} onClick={() => void accept()}>
              {saving ? t.accepting : t.acceptButton}
            </button>
          </div>
        </>
      )}
    </div>
  )
  if (!modal) return body
  return (
    <div
      role="presentation"
      style={{ position: 'fixed', inset: 0, zIndex: 400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, background: 'rgba(0, 0, 0, .62)', overflowY: 'auto' }}
    >
      {body}
    </div>
  )
}
