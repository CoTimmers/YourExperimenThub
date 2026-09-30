import type { Dispatch, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import type { ExperimentStatus } from '../../lib/experimentContract.ts'
import type {
  AlgorithmAssignmentMode,
  DatasetMode,
  ExperimentPurpose,
  FeedbackType,
  ParticipantMode,
  TrainingVideoSelection,
} from '../../lib/experiments.ts'

interface BuilderSummaryProps {
  code: string
  experimentPurpose: ExperimentPurpose
  videoCount: number
  participantMode: ParticipantMode
  participantEmails: string[]
  syntheticRunCount: number
  userCount: number
  algorithmCount: number
  algorithmAssignmentMode: AlgorithmAssignmentMode
  filterMethodCount: number
  preFilterCount: number
  postFilterCount: number
  warmupVideoCount: number
  trainingVideoSelection: TrainingVideoSelection
  trainingVideoCount: number
  feedbackTypes: FeedbackType[]
  interactionDepth: number
  recommendationLimit: number
  saving: boolean
  datasetMode: DatasetMode
  existingDatasetLoadingId: string | null
  setPublishConfirmationOpen: Dispatch<SetStateAction<boolean>>
  editingExperimentId: string
  /** The stored status (null before the first save): saving keeps it, publishing is a separate action. */
  savedStatus: ExperimentStatus | null
  /** The page holds edits that are not saved yet. */
  dirty: boolean
}

const STATUS_NOTES: Record<ExperimentStatus, string> = {
  draft: 'Draft: participants cannot open it yet.',
  published: 'Published: saving keeps it published. Unpublish or archive it from the dashboard.',
  archived: 'Archived: saving keeps it archived. Publish it again to reopen it to participants.',
}

export default function BuilderSummary({
  code,
  experimentPurpose,
  videoCount,
  participantMode,
  participantEmails,
  syntheticRunCount,
  userCount,
  algorithmCount,
  algorithmAssignmentMode,
  filterMethodCount,
  preFilterCount,
  postFilterCount,
  warmupVideoCount,
  trainingVideoSelection,
  trainingVideoCount,
  feedbackTypes,
  interactionDepth,
  recommendationLimit,
  saving,
  datasetMode,
  existingDatasetLoadingId,
  setPublishConfirmationOpen,
  editingExperimentId,
  savedStatus,
  dirty,
}: BuilderSummaryProps) {
  const busy = saving || (datasetMode === 'existing' && Boolean(existingDatasetLoadingId))
  const saveLabel = savedStatus === 'published' || savedStatus === 'archived' ? 'Save changes' : 'Save draft'
  return (
    <aside className="builder-preview" aria-label="Experiment summary">
      <h2>Preview setup</h2>
      <div className="builder-row"><span>Code</span><strong>{code}</strong></div>
      <div className="builder-row"><span>Purpose</span><strong>{experimentPurpose === 'training' ? 'Training data' : 'Recommender test'}</strong></div>
      <div className="builder-row"><span>Videos</span><strong>{videoCount || 'Existing'}</strong></div>
      <div className="builder-row">
        <span>Participants</span>
        <strong>
          {participantMode === 'emailInvites'
            ? `${participantEmails.length} invited`
            : participantMode === 'synthetic'
              ? `${syntheticRunCount} synthetic runs`
              : userCount || 'Open code'}
        </strong>
      </div>
      {experimentPurpose === 'recommender' ? (
        <>
          <div className="builder-row"><span>Algorithms</span><strong>{algorithmCount}</strong></div>
          <div className="builder-row"><span>Assignment</span><strong>{algorithmCount > 1 && algorithmAssignmentMode === 'manual' ? 'Manual' : 'Round-robin'}</strong></div>
          <div className="builder-row"><span>Pipeline</span><strong>{filterMethodCount ? `${preFilterCount} → algorithm → ${postFilterCount}` : 'Algorithm only'}</strong></div>
          <div className="builder-row"><span>Warmup</span><strong>{warmupVideoCount ? `${warmupVideoCount} videos` : 'Off'}</strong></div>
        </>
      ) : (
        <div className="builder-row">
          <span>Selection</span>
          <strong>{trainingVideoSelection === 'random' ? 'Random' : `${trainingVideoCount} predefined`}</strong>
        </div>
      )}
      <div className="builder-row"><span>Feedback signals</span><strong>{feedbackTypes.length}</strong></div>
      <div className="builder-row"><span>Depth</span><strong>{interactionDepth} videos</strong></div>
      {experimentPurpose === 'recommender' && (
        <div className="builder-row"><span>Recommendations</span><strong>{recommendationLimit} shown</strong></div>
      )}
      <div className="builder-row"><span>Status</span><strong>{savedStatus ? savedStatus[0]!.toUpperCase() + savedStatus.slice(1) : 'Not saved yet'}</strong></div>
      <p className="builder-status-note" role="status">
        {savedStatus ? STATUS_NOTES[savedStatus] : 'Not saved yet.'}
        {dirty ? ' You have unsaved changes.' : ''}
      </p>
      <div className="builder-actions">
        <button type="submit" className="btn btn-primary" value="save" disabled={busy}>
          {saving ? 'Saving...' : saveLabel}
        </button>
        {savedStatus !== 'published' && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setPublishConfirmationOpen(true)}
          >
            {participantMode === 'synthetic' ? 'Run experiment' : 'Publish study'}
          </button>
        )}
        {editingExperimentId || savedStatus ? (
          <Link to={`/experiment/${code}?preview=1`} className="btn btn-ghost">Preview saved participant view</Link>
        ) : (
          <button type="button" className="btn btn-ghost" disabled title="Save a draft before previewing">Save draft to preview</button>
        )}
      </div>
    </aside>
  )
}
