import type { RefObject } from 'react'

interface SyntheticReplaceDialogProps {
  syntheticReplaceDialogRef: RefObject<HTMLDivElement>
  closeSyntheticReplace: () => void
  saving: boolean
  confirmSyntheticReplace: () => Promise<void>
}

export default function SyntheticReplaceDialog({
  syntheticReplaceDialogRef,
  closeSyntheticReplace,
  saving,
  confirmSyntheticReplace,
}: SyntheticReplaceDialogProps) {
  return (
    <div
      className="builder-publish-backdrop"
      role="presentation"
      onMouseDown={closeSyntheticReplace}
    >
      <div
        ref={syntheticReplaceDialogRef}
        className="builder-publish-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="synthetic-replace-title"
        aria-describedby="synthetic-replace-description"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="synthetic-replace-title">Replace existing synthetic results?</h2>
        <p id="synthetic-replace-description">
          The study was saved, but this experiment already holds synthetic interactions, questionnaire answers, and LLM-call audit rows.
          Starting a new run permanently deletes those results before the personas run again. This cannot be undone.
        </p>
        <div className="builder-publish-dialog__actions">
          <button type="button" className="btn" onClick={closeSyntheticReplace} disabled={saving}>
            Keep existing results
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-autofocus
            disabled={saving}
            onClick={() => void confirmSyntheticReplace()}
          >
            {saving ? 'Starting...' : 'Delete results and run again'}
          </button>
        </div>
      </div>
    </div>
  )
}
