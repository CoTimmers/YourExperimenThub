import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { deleteAccount, downloadPersonalData, getAccountDeletionPreview, sendEmailVerification, updateAccount } from '../api/endpoints.ts'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import Spinner from '../components/Spinner.tsx'
import { useAuth } from '../context/useAuth.ts'
import { ACCOUNT_ERROR_CODES, ACCOUNT_LIMITS, type AccountDeletionPreview, type DeletionChoice } from '../lib/accountContract.ts'
import { AUTH_ERROR_CODES } from '../lib/accountLinks.ts'
import { downloadBlob } from '../lib/download.ts'
import {
  formatLongDate,
  languageFromSearch,
  useParticipantDictionary,
  useStudyLanguage,
  withLanguageParam,
} from '../lib/i18n/participant.ts'
import { useModalFocus } from '../lib/modalFocus.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

const ACCOUNT_CSS = `
.account-page { width: min(760px, 100%); margin: 32px auto 48px; display: grid; gap: 18px; }
.account-page h1 { font-size: 26px; font-weight: 650; }
.account-section { padding: 20px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.account-section h2 { font-size: 18px; font-weight: 600; margin-bottom: 8px; }
.account-section p { color: var(--text-2); line-height: 1.55; }
.account-section--danger { border-color: rgba(255, 78, 69, 0.45); }
.account-check { display: flex; gap: 10px; align-items: flex-start; margin-top: 12px; line-height: 1.5; cursor: pointer; }
.account-check input { margin-top: 4px; accent-color: var(--accent); flex: none; }
.account-choice { display: grid; gap: 10px; margin-top: 12px; border: 0; padding: 0; }
.account-choice label { display: flex; gap: 10px; align-items: flex-start; padding: 12px; border: 1px solid var(--border); border-radius: 8px; cursor: pointer; }
.account-choice label:has(input:checked) { border-color: var(--accent); }
.account-choice input { margin-top: 4px; accent-color: var(--accent); flex: none; }
.account-choice strong { display: block; }
.account-choice span span { color: var(--text-2); font-size: 13px; }
.account-counts { margin: 10px 0 0 20px; color: var(--text-2); display: grid; gap: 4px; }
.account-status { margin-top: 8px; font-size: 13px; color: var(--text-2); }
`

/** "17 KB", "3.0 MB", "1.2 GB" (researcher texts, English). */
function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

/** Researcher-only texts stay in English (the researcher workspace's language). */
function researchCounts(preview: AccountDeletionPreview): string[] {
  const research = preview.research
  const lines: string[] = []
  if (research) {
    lines.push(`${research.studies} stud${research.studies === 1 ? 'y' : 'ies'} (${research.publishedStudies} published, ${research.sharedDatasets} shared as datasets) with all their data: ${research.participants} participant${research.participants === 1 ? '' : 's'}, ${research.interactions} interaction${research.interactions === 1 ? '' : 's'}, ${research.questionnaireResponses} questionnaire answer${research.questionnaireResponses === 1 ? '' : 's'}`)
    if (research.activeSyntheticRuns > 0) lines.push(`${research.activeSyntheticRuns} synthetic run${research.activeSyntheticRuns === 1 ? '' : 's'} in progress (stopped first)`)
    lines.push(`${research.environments} Python environment${research.environments === 1 ? '' : 's'} and ${research.publishedAlgorithms} published algorithm${research.publishedAlgorithms === 1 ? '' : 's'}`)
  }
  const { platform } = preview
  lines.push(`${platform.videos} uploaded video${platform.videos === 1 ? '' : 's'} (${formatBytes(platform.videoBytes)}), your channel, ${platform.comments} comment${platform.comments === 1 ? '' : 's'}, ${platform.reactions} like${platform.reactions === 1 ? '' : 's'}, ${platform.subscriptions} subscription${platform.subscriptions === 1 ? '' : 's'}`)
  return lines
}

/**
 * The signed-in account's privacy controls (API-CONTRACT.md "Account"): the
 * "may contact me again" consent (participants), the personal-data download,
 * and self-service deletion with password re-authentication — a participant
 * chooses whether their study answers are withdrawn or kept without a link to
 * their account; a researcher sees what goes with the account first. Participant texts follow
 * `?lang=` like the other participant pages.
 */
export default function AccountSettingsPage() {
  const { user, updateUser, refreshUser } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const participant = user?.accountType === 'participant'
  const language = participant ? languageFromSearch(location.search) : null
  const dictionary = useParticipantDictionary(language)
  useStudyLanguage(language)
  const id = useId()
  const { capabilities } = usePlatformCapabilities()
  const [confirmationState, setConfirmationState] = useState<'idle' | 'sending' | 'sent' | 'tooMany' | 'unavailable' | 'failed'>('idle')

  const [contactState, setContactState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  /** The choice being saved, shown at once (the server's answer replaces it; a failure reverts it). */
  const [pendingContact, setPendingContact] = useState<boolean | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [downloadFailed, setDownloadFailed] = useState(false)
  const [preview, setPreview] = useState<AccountDeletionPreview | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [choice, setChoice] = useState<DeletionChoice | null>(null)
  const [password, setPassword] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setPreviewFailed(false)
    getAccountDeletionPreview({ signal: controller.signal })
      .then(setPreview)
      .catch(() => {
        if (!controller.signal.aborted) setPreviewFailed(true)
      })
    return () => controller.abort()
  }, [previewAttempt])

  if (!user || !dictionary) return <ParticipantLoading />
  const t = dictionary.account

  async function changeContact(next: boolean) {
    setContactState('saving')
    setPendingContact(next)
    try {
      updateUser(await updateAccount({ contactAgain: next }))
      setContactState('saved')
    } catch {
      setContactState('failed')
    } finally {
      setPendingContact(null)
    }
  }

  async function sendConfirmation() {
    setConfirmationState('sending')
    try {
      await sendEmailVerification(language && language !== 'en' ? { language } : {})
      setConfirmationState('sent')
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        // Confirmed meanwhile (another tab, another device).
        await refreshUser()
        setConfirmationState('idle')
        return
      }
      setConfirmationState(error instanceof ApiError && error.status === 429
        ? 'tooMany'
        : error instanceof ApiError && error.code === AUTH_ERROR_CODES.emailDeliveryUnavailable ? 'unavailable' : 'failed')
    }
  }

  async function download() {
    setDownloading(true)
    setDownloadFailed(false)
    try {
      const file = await downloadPersonalData()
      downloadBlob(file.filename, file.blob)
    } catch {
      setDownloadFailed(true)
    } finally {
      setDownloading(false)
    }
  }

  function requestDeletion(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    if (participant && !choice) {
      setFormError(t.chooseFirst)
      return
    }
    if (!password) {
      setFormError(t.passwordMissing)
      return
    }
    setConfirming(true)
  }

  async function confirmDeletion() {
    setDeleting(true)
    let outcome: 'deleted' | 'pending'
    try {
      outcome = await deleteAccount({ password, ...(participant && choice ? { choice } : {}) })
    } catch (error) {
      setDeleting(false)
      setConfirming(false)
      setFormError(error instanceof ApiError && error.code === ACCOUNT_ERROR_CODES.invalidPassword
        ? t.wrongPassword
        // 429: too many wrong passwords in a row (the server waits a while before checking again).
        : error instanceof ApiError && error.status === 429 ? t.tooManyAttempts : t.deleteFailed)
      return
    }
    // The public "deleted" page ends the (already revoked) session once it is
    // shown: ending it here would let this page's sign-in gate redirect to the
    // login page while the navigation is still pending.
    await navigate(
      withLanguageParam(`/account/deleted${outcome === 'pending' ? '?pending=1' : ''}`, language),
      { replace: true, state: { accountDeleted: true, researcher: !participant } },
    )
  }

  const changedAt = user.contactAgainUpdatedAt ? formatLongDate(language ?? 'en', user.contactAgainUpdatedAt) : ''
  return (
    <div className="account-page" lang={language ?? 'en'}>
      <style>{ACCOUNT_CSS}</style>
      <header>
        <h1>{t.title}</h1>
        <p className="muted" style={{ marginTop: 4 }}>{t.signedInAs(user.email)}</p>
      </header>

      <section className="account-section" aria-labelledby={`${id}-email`}>
        <h2 id={`${id}-email`}>{t.emailTitle}</h2>
        {user.emailVerified ? (
          <p>{t.emailConfirmed}</p>
        ) : (
          <>
            <p>{t.emailUnconfirmed}</p>
            {!participant && capabilities?.emailVerificationRequired !== false && (
              <p style={{ marginTop: 8 }}>
                Until then, you cannot create or publish studies, send invitations, upload videos or build Python environments.
              </p>
            )}
            {capabilities?.accountEmails === false || confirmationState === 'unavailable' ? (
              <p style={{ marginTop: 8 }}>{t.emailUnavailable}</p>
            ) : (
              <button
                type="button"
                className="btn"
                style={{ marginTop: 12 }}
                onClick={() => void sendConfirmation()}
                disabled={confirmationState === 'sending' || confirmationState === 'sent'}
              >
                {confirmationState === 'sending' ? t.sendingConfirmation : t.sendConfirmation}
              </button>
            )}
            <div className="account-status" role="status" aria-live="polite">
              {confirmationState === 'sent' ? t.confirmationSent(user.email)
                : confirmationState === 'tooMany' ? t.confirmationTooMany
                  : confirmationState === 'failed' ? t.confirmationFailed : ''}
            </div>
          </>
        )}
      </section>

      {participant && (
        <section className="account-section" aria-labelledby={`${id}-contact`}>
          <h2 id={`${id}-contact`}>{t.contactTitle}</h2>
          <label className="account-check">
            <input
              type="checkbox"
              checked={pendingContact ?? user.contactAgain}
              disabled={contactState === 'saving'}
              onChange={(event) => void changeContact(event.currentTarget.checked)}
              aria-describedby={`${id}-contact-help`}
            />
            <span>{t.contactLabel}</span>
          </label>
          <p id={`${id}-contact-help`} style={{ marginTop: 8 }}>{t.contactHelp}</p>
          <div className="account-status" role="status" aria-live="polite">
            {contactState === 'saving' ? t.saving : contactState === 'saved' ? t.saved : contactState === 'failed' ? t.saveFailed : changedAt ? t.contactChanged(changedAt) : ''}
          </div>
        </section>
      )}

      <section className="account-section" aria-labelledby={`${id}-data`}>
        <h2 id={`${id}-data`}>{t.dataTitle}</h2>
        <p>{t.dataIntro}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginTop: 12 }}>
          <button type="button" className="btn btn-primary" onClick={() => void download()} disabled={downloading}>
            {downloading ? t.downloading : t.download}
          </button>
          <Link to={withLanguageParam('/privacy', language)} style={{ color: 'var(--link)' }}>{t.privacyLink}</Link>
        </div>
        {downloadFailed && <div className="form-error" role="alert" style={{ marginTop: 8 }}>{t.downloadFailed}</div>}
        {!participant && (
          <p style={{ marginTop: 10, fontSize: 13 }}>
            The file lists your studies; each study&apos;s data (including its participants&apos; answers) is exported from the
            {' '}<Link to="/researcher" style={{ color: 'var(--link)' }}>researcher dashboard</Link>.
          </p>
        )}
      </section>

      <section className="account-section account-section--danger" aria-labelledby={`${id}-delete`}>
        <h2 id={`${id}-delete`}>{t.deleteTitle}</h2>
        <p>{t.deleteIntro}</p>
        {!participant && (
          <>
            <p style={{ marginTop: 10 }}>Your research goes with your account; colleagues&apos; copies of your shared datasets stay theirs:</p>
            {preview ? (
              <ul className="account-counts">
                {researchCounts(preview).map((line) => <li key={line}>{line}</li>)}
              </ul>
            ) : previewFailed ? (
              <p className="form-error" role="alert">
                The counts could not be loaded. <button type="button" className="btn btn-ghost" onClick={() => setPreviewAttempt((value) => value + 1)}>Try again</button>
              </p>
            ) : (
              <Spinner size={24} label="Loading" />
            )}
            <p style={{ marginTop: 10, fontSize: 13 }}>Export anything you want to keep from the researcher dashboard first.</p>
          </>
        )}
        <form onSubmit={requestDeletion} noValidate style={{ marginTop: 12 }}>
          {/* The account the password belongs to, for password managers (not shown). */}
          <input type="email" name="username" autoComplete="username" value={user.email} readOnly hidden />
          {participant && (
            <fieldset className="account-choice">
              <legend style={{ fontWeight: 600 }}>{t.studyChoiceTitle}</legend>
              <p style={{ margin: 0 }}>{preview && preview.participation.studies > 0 ? t.studyChoiceIntro(preview.participation.studies) : t.studyChoiceNone}</p>
              {(['withdraw', 'anonymize'] as const).map((option) => (
                <label key={option}>
                  <input
                    type="radio"
                    name={`${id}-choice`}
                    value={option}
                    checked={choice === option}
                    onChange={() => {
                      setChoice(option)
                      setFormError(null)
                    }}
                  />
                  <span>
                    <strong>{option === 'withdraw' ? t.withdraw : t.anonymize}</strong>
                    <span>{option === 'withdraw' ? t.withdrawHint : t.anonymizeHint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="field" style={{ marginTop: 14 }}>
            <label htmlFor={`${id}-password`}>{t.passwordLabel}</label>
            <input
              id={`${id}-password`}
              className="input"
              type="password"
              autoComplete="current-password"
              maxLength={ACCOUNT_LIMITS.passwordMaxLength}
              value={password}
              onChange={(event) => {
                setPassword(event.currentTarget.value)
                setFormError(null)
              }}
              aria-describedby={`${id}-password-help`}
            />
            <span id={`${id}-password-help`} className="muted" style={{ fontSize: 12 }}>{t.passwordHelp}</span>
          </div>
          {formError && <div className="form-error" role="alert" style={{ marginTop: 8 }}>{formError}</div>}
          <button type="submit" className="btn btn-danger" style={{ marginTop: 12 }}>{t.deleteButton}</button>
        </form>
      </section>

      {confirming && (
        <DeletionConfirmation
          title={t.confirmTitle}
          message={participant && choice === 'anonymize' ? t.confirmAnonymize : participant ? t.confirmWithdraw : 'Your account, your studies with all their data, your uploads, environments and publications will be deleted. This cannot be undone.'}
          confirmLabel={deleting ? t.deleting : t.confirmDelete}
          cancelLabel={t.cancel}
          busy={deleting}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void confirmDeletion()}
        />
      )}
    </div>
  )
}

function DeletionConfirmation({
  title,
  message,
  confirmLabel,
  cancelLabel,
  busy,
  onCancel,
  onConfirm,
}: {
  title: string
  message: string
  confirmLabel: string
  cancelLabel: string
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    if (!busy) onCancel()
  }, [busy, onCancel])
  useModalFocus(dialogRef, { open: true, onClose: close })
  return (
    <div
      role="presentation"
      onMouseDown={close}
      style={{ position: 'fixed', inset: 0, zIndex: 400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, background: 'rgba(0, 0, 0, .62)' }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="account-delete-title"
        aria-describedby="account-delete-message"
        onMouseDown={(event) => event.stopPropagation()}
        style={{ width: 'min(480px, 100%)', padding: 22, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-raised)', boxShadow: '0 24px 60px rgba(0, 0, 0, .4)' }}
      >
        <h2 id="account-delete-title" style={{ marginBottom: 8, fontSize: 20, fontWeight: 650 }}>{title}</h2>
        <p id="account-delete-message" style={{ color: 'var(--text-2)', lineHeight: 1.5 }}>{message}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button type="button" className="btn" data-autofocus onClick={close} disabled={busy}>{cancelLabel}</button>
          <button type="button" className="btn btn-danger" onClick={onConfirm} disabled={busy}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  )
}
