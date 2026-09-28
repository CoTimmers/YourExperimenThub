import type { Dispatch, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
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
}: BuilderSummaryProps) {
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
      <div className="builder-actions">
        <button
          type="submit"
          className="btn btn-primary"
          value="draft"
          disabled={saving || (datasetMode === 'existing' && Boolean(existingDatasetLoadingId))}
        >
          {saving ? 'Saving...' : 'Save draft'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={saving || (datasetMode === 'existing' && Boolean(existingDatasetLoadingId))}
          onClick={() => setPublishConfirmationOpen(true)}
        >
          {participantMode === 'synthetic' ? 'Run experiment' : 'Publish study'}
        </button>
        {editingExperimentId ? (
          <Link to={`/experiment/${code}?preview=1`} className="btn btn-ghost">Preview saved participant view</Link>
        ) : (
          <button type="button" className="btn btn-ghost" disabled title="Save a draft before previewing">Save draft to preview</button>
        )}
      </div>
    </aside>
  )
}
