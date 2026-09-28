import type { RefObject } from 'react'
import type { ParticipantMode } from '../../lib/experiments.ts'

interface PublishConfirmationDialogProps {
  publishDialogRef: RefObject<HTMLDivElement>
  onClose: () => void
  participantMode: ParticipantMode
  participantEmails: string[]
  syntheticRunCount: number
  saving: boolean
}

export default function PublishConfirmationDialog({
  publishDialogRef,
  onClose,
  participantMode,
  participantEmails,
  syntheticRunCount,
  saving,
}: PublishConfirmationDialogProps) {
  return (
    <div
      className="builder-publish-backdrop"
      role="presentation"
      onMouseDown={onClose}
    >
      <div
        ref={publishDialogRef}
        className="builder-publish-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="publish-study-title"
        aria-describedby="publish-study-description"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="publish-study-title">{participantMode === 'synthetic' ? 'Run this experiment?' : 'Publish this study?'}</h2>
        <p id="publish-study-description">
          {participantMode === 'emailInvites'
            ? `Are you sure you want to publish this study and send ${participantEmails.length} unique email invitation${participantEmails.length === 1 ? '' : 's'}?`
            : participantMode === 'synthetic'
              ? `Are you sure you want to save this study and start ${syntheticRunCount} LLM-driven experiment run${syntheticRunCount === 1 ? '' : 's'}? Existing synthetic results for this setup will be replaced. OpenRouter usage charges may apply.`
              : 'Are you sure you want to publish this study? Participants will be able to access it using the study code.'}
        </p>
        <div className="builder-publish-dialog__actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            value="publish"
            data-autofocus
            disabled={saving}
          >
            {saving
              ? (participantMode === 'synthetic' ? 'Starting...' : 'Publishing...')
              : (participantMode === 'synthetic' ? 'Run experiment' : 'Publish study')}
          </button>
        </div>
      </div>
    </div>
  )
}
