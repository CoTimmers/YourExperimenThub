import { useRef } from 'react'
import { useModalFocus } from '../../lib/modalFocus.ts'

/**
 * Shown when the researcher tries to leave the builder (a link, the back
 * button, the dashboard button) with edits that are not saved. "Stay" keeps
 * everything as it is; "Leave" discards the edits.
 */
export default function UnsavedChangesDialog({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useModalFocus(dialogRef, { open: true, onClose: onStay })
  return (
    <div className="builder-publish-backdrop" role="presentation" onMouseDown={onStay}>
      <div
        ref={dialogRef}
        className="builder-publish-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-changes-title"
        aria-describedby="unsaved-changes-description"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="unsaved-changes-title">Leave without saving?</h2>
        <p id="unsaved-changes-description">
          This experiment has changes that are not saved yet. If you leave now, they are lost.
        </p>
        <div className="builder-publish-dialog__actions">
          <button type="button" className="btn btn-primary" data-autofocus onClick={onStay}>
            Stay on this page
          </button>
          <button type="button" className="btn btn-danger" onClick={onLeave}>
            Leave without saving
          </button>
        </div>
      </div>
    </div>
  )
}
