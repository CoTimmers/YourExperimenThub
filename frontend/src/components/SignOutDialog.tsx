import { useRef } from 'react'
import { isParticipantLanguage } from '../lib/experimentContract.ts'
import { participantStrings } from '../lib/i18n/participant.ts'
import { useModalFocus } from '../lib/modalFocus.ts'

export interface SignOutConfirmation {
  /** Study answers of this account not delivered yet (kept on this device if the user signs out). */
  pending: number
  /** What pages would lose (e.g. the builder's unsaved edits), in the researcher UI language. */
  reasons: string[]
}

/** The participant language the page shows (`<html lang>`, set by study pages), English otherwise. */
function pageLanguage() {
  const lang = typeof document === 'undefined' ? '' : document.documentElement.lang.slice(0, 2).toLowerCase()
  return isParticipantLanguage(lang) ? lang : 'en'
}

/**
 * Asked before signing out when something would be lost or left behind:
 * study answers not sent yet (they stay on this device for this account), or
 * unsaved edits of the page. "Stay signed in" is the default action.
 */
export default function SignOutDialog({
  confirmation,
  onStay,
  onSignOut,
}: {
  confirmation: SignOutConfirmation
  onStay: () => void
  onSignOut: () => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useModalFocus(dialogRef, { open: true, onClose: onStay })
  const t = participantStrings(pageLanguage())
  return (
    <div
      role="presentation"
      onMouseDown={onStay}
      style={{ position: 'fixed', inset: 0, zIndex: 400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, background: 'rgba(0, 0, 0, .62)' }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="sign-out-title"
        aria-describedby="sign-out-description"
        onMouseDown={(event) => event.stopPropagation()}
        style={{ width: 'min(460px, 100%)', padding: 22, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-raised)', boxShadow: '0 24px 60px rgba(0, 0, 0, .4)' }}
      >
        <h2 id="sign-out-title" style={{ marginBottom: 8, fontSize: 20, fontWeight: 650 }}>{t.shell.signOutTitle}</h2>
        <div id="sign-out-description" style={{ display: 'grid', gap: 8, color: 'var(--text-2)', lineHeight: 1.5 }}>
          {confirmation.pending > 0 && <p>{t.shell.signOutPending(confirmation.pending)}</p>}
          {confirmation.reasons.map((reason) => <p key={reason}>{reason}</p>)}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button type="button" className="btn btn-primary" data-autofocus onClick={onStay}>
            {t.shell.staySignedIn}
          </button>
          <button type="button" className="btn btn-danger" onClick={onSignOut}>
            {t.shell.signOutAnyway}
          </button>
        </div>
      </div>
    </div>
  )
}
