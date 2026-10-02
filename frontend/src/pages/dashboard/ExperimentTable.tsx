import { Link } from 'react-router-dom'
import type { ExperimentStatus } from '../../lib/experimentContract.ts'
import { STRUCTURE_LOCKED_PARTS, knownCollectionStarted, syntheticRunActive } from '../../lib/structureLock.ts'
import {
  FEEDBACK_OPTIONS,
  effectiveAlgorithmAssignmentMode,
  experimentAlgorithmIds,
  type ExperimentDraft,
} from '../../lib/experiments.ts'

// Keyed by the contract's status enum so a new server value fails type-checking here.
const STATUS_META: Record<ExperimentStatus, { label: string; color: string }> = {
  draft: { label: 'Draft', color: '#aaaaaa' },
  published: { label: 'Published', color: '#3fb950' },
  archived: { label: 'Archived', color: '#3ea6ff' },
}

function StatusBadge({ status }: { status: ExperimentStatus }) {
  const meta = STATUS_META[status] ?? { label: status, color: '#aaaaaa' }
  return (
    <span className="dash-status">
      <span className="dash-status__dot" style={{ background: meta.color }} />
      {meta.label}
    </span>
  )
}

function SyntheticRunProgress({ experiment }: { experiment: ExperimentDraft }) {
  const status = experiment.syntheticRunStatus ?? 'idle'
  const configuredTotal = experiment.syntheticPersonas.reduce((sum, persona) => sum + persona.runCount, 0)
  const total = Math.max(1, (experiment.syntheticRunTotal ?? 0) > 0 ? experiment.syntheticRunTotal! : configuredTotal)
  const completed = Math.min(total, Math.max(0, experiment.syntheticRunCompleted ?? 0))
  const percent = status === 'completed' ? 100 : Math.round((completed / total) * 100)
  const active = status === 'queued' || status === 'running'
  const label = status === 'idle'
    ? `Ready · 0/${total} persona runs`
    : status === 'queued'
      ? `Queued · 0/${total} persona runs`
      : status === 'running'
        ? `Running · ${completed}/${total} persona runs`
        : status === 'completed'
          ? `Completed · ${completed}/${total} persona runs`
          : `Failed · ${completed}/${total} persona runs`

  return (
    <div className="dash-run-progress">
      <div className="dash-run-progress__label">{label}</div>
      <div
        className="dash-run-progress__track"
        role="progressbar"
        aria-label={`Synthetic experiment ${status}`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={completed}
      >
        <div
          className={`dash-run-progress__fill${active ? ' active' : ''}${active && completed === 0 ? ' indeterminate' : ''}${status === 'failed' ? ' failed' : ''}`}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  )
}

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function feedbackLabel(id: string): string {
  return FEEDBACK_OPTIONS.find((item) => item.id === id)?.label ?? id
}

interface ExperimentTableProps {
  experiments: ExperimentDraft[]
  startingSyntheticExperimentId: string | null
  enrichingExperimentId: string | null
  sharingExperimentId: string | null
  deletingExperimentId: string | null
  openSyntheticRunDialog: (experiment: ExperimentDraft) => void
  openSyntheticLiveActivity: (experiment: ExperimentDraft) => void
  setInvitationTarget: (experiment: ExperimentDraft) => void
  viewDatabase: (experiment: ExperimentDraft) => void
  openEnrichmentDialog: (experiment: ExperimentDraft) => void
  toggleDataSharing: (experiment: ExperimentDraft) => void
  removeExperiment: (experiment: ExperimentDraft) => Promise<void>
  /** Explicit lifecycle actions (PATCH): unpublish, archive, restore. Saving in the builder never changes the status. */
  changeStatus: (experiment: ExperimentDraft, status: ExperimentStatus) => void
  statusChangingExperimentId: string | null
}

/** The researcher's experiments with status, participants, setup summary and per-row actions. */
export default function ExperimentTable({
  experiments,
  startingSyntheticExperimentId,
  enrichingExperimentId,
  sharingExperimentId,
  deletingExperimentId,
  openSyntheticRunDialog,
  openSyntheticLiveActivity,
  setInvitationTarget,
  viewDatabase,
  openEnrichmentDialog,
  toggleDataSharing,
  removeExperiment,
  changeStatus,
  statusChangingExperimentId,
}: ExperimentTableProps) {
  return (
    <table className="dash-table">
    <thead>
      <tr>
        <th>Experiment</th>
        <th>Status</th>
        <th>Participants</th>
        <th>Study setup</th>
        <th>Feedback</th>
        <th>Updated</th>
      </tr>
    </thead>
    <tbody>
      {experiments.map((experiment) => (
        <tr key={experiment.id}>
          <td>
            <div className="dash-name">{experiment.name}</div>
            <div className="dash-code">Code {experiment.code}</div>
            <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
              {experiment.experimentPurpose === 'training'
                ? 'Algorithm training data'
                : 'Recommender-system evaluation'}
            </div>
          </td>
          <td>
            <StatusBadge status={experiment.status} />
            {syntheticRunActive(experiment) ? (
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }} title="Saves are refused until the synthetic run has finished.">
                Locked while the run is active
              </div>
            ) : knownCollectionStarted(experiment, null) && (
              <div
                className="muted"
                style={{ fontSize: 12, marginTop: 4 }}
                title={`Data collection has started: ${STRUCTURE_LOCKED_PARTS.join(', ')} can no longer change.`}
              >
                Structure locked (data collected)
              </div>
            )}
          </td>
          <td>
            {experiment.participantMode === 'synthetic' ? (
              <SyntheticRunProgress experiment={experiment} />
            ) : (
              <>
                <div>{experiment.participantCount}</div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {experiment.participantMode === 'emailInvites' ? 'Verified email invites' : 'Study-code access'}
                </div>
              </>
            )}
            {experiment.participantMode === 'synthetic' && experiment.syntheticRunStatus === 'failed' && (
              <div className="form-error" style={{ marginTop: 6 }}>
                {experiment.syntheticRunError || 'Synthetic run failed.'}
              </div>
            )}
          </td>
          <td>
            {experiment.experimentPurpose === 'training' ? (
              <div>
                {experiment.trainingVideoSelection === 'predefined'
                  ? 'Predefined video sequence'
                  : 'Randomized video sample'}
              </div>
            ) : (
              <div>
                {experimentAlgorithmIds(experiment).length} algorithm{experimentAlgorithmIds(experiment).length === 1 ? '' : 's'}
                {experiment.customAlgorithmMode === 'project' && experiment.customAlgorithmName && (
                  <div className="muted" style={{ fontSize: 12 }}>
                    Python project arm: {experiment.customAlgorithmName}{experiment.customProjectEnvironmentId ? '' : ' (base environment)'}
                  </div>
                )}
                {experiment.publishedAlgorithms.length > 0 && (
                  <div className="muted" style={{ fontSize: 12 }}>
                    Pinned: {experiment.publishedAlgorithms.map((snapshot) => (
                      <span key={`${snapshot.publicationId}:${snapshot.version}`} title={snapshot.checksum ? `Checksum ${snapshot.checksum}` : undefined}>
                        {snapshot.name} v{snapshot.version}{' '}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="muted" style={{ fontSize: 12 }}>{experiment.videoFormat === 'short' ? 'Shorts interface' : 'Long-video interface'}</div>
            {experiment.experimentPurpose === 'recommender' && (
              <div className="muted" style={{ fontSize: 12 }}>
                {effectiveAlgorithmAssignmentMode(experiment) === 'manual' ? 'Manual assignment' : 'Round-robin assignment'}
              </div>
            )}
          </td>
          <td>
            <div className="dash-feedback">
              {experiment.feedbackTypes.map((type) => <span key={type}>{feedbackLabel(type)}</span>)}
            </div>
            {experiment.shareData && <div className="dash-share-note">Shared in library</div>}
            {/* The draft's saved choice, applied by the server when the study is published (from any browser). */}
            {!experiment.shareData && experiment.shareDataOnPublish && experiment.status !== 'published' && (
              <div className="dash-share-note">Shared when published</div>
            )}
          </td>
          <td>
            <div>{formatDate(experiment.updatedAt)}</div>
            <div className="dash-actions" style={{ marginTop: 8 }}>
              {experiment.participantMode === 'synthetic' && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => openSyntheticRunDialog(experiment)}
                    disabled={experiment.syntheticRunStatus === 'queued' || experiment.syntheticRunStatus === 'running' || Boolean(startingSyntheticExperimentId)}
                  >
                    {experiment.syntheticRunStatus === 'queued' || experiment.syntheticRunStatus === 'running'
                      ? 'Running...'
                      : experiment.syntheticRunStatus === 'idle'
                        ? 'Run experiment'
                        : 'Re-run experiment'}
                  </button>
                  <button type="button" className="btn" onClick={() => openSyntheticLiveActivity(experiment)}>
                    View live activity
                  </button>
                </>
              )}
              {experiment.participantMode === 'emailInvites' && (
                <button type="button" className="btn" onClick={() => setInvitationTarget(experiment)}>
                  Invitations
                </button>
              )}
              <Link to={`/experiment/${encodeURIComponent(experiment.code)}?preview=1`} className="btn">Preview</Link>
              <Link to={`/researcher/experiments/${encodeURIComponent(experiment.id)}/edit`} className="btn btn-primary">
                {experiment.status === 'draft' ? 'Continue setup' : 'Edit'}
              </Link>
              {experiment.status === 'published' && (
                <button
                  type="button"
                  className="btn"
                  disabled={statusChangingExperimentId === experiment.id}
                  onClick={() => changeStatus(experiment, 'draft')}
                >
                  {statusChangingExperimentId === experiment.id ? 'Updating...' : 'Unpublish'}
                </button>
              )}
              {experiment.status !== 'archived' ? (
                <button
                  type="button"
                  className="btn"
                  disabled={statusChangingExperimentId === experiment.id}
                  onClick={() => changeStatus(experiment, 'archived')}
                >
                  Archive
                </button>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={statusChangingExperimentId === experiment.id}
                  onClick={() => changeStatus(experiment, 'draft')}
                >
                  {statusChangingExperimentId === experiment.id ? 'Updating...' : 'Restore as draft'}
                </button>
              )}
              <button type="button" className="btn" onClick={() => viewDatabase(experiment)}>View database</button>
              <button
                type="button"
                className="btn"
                onClick={() => openEnrichmentDialog(experiment)}
                disabled={Boolean(enrichingExperimentId)}
              >
                {enrichingExperimentId === experiment.id ? 'Enriching...' : 'Enrich videos'}
              </button>
              {/* Only a published study can share its dataset (the server refuses the rest); a draft's
                  choice is made in the builder and applied when it is published. */}
              {(experiment.status === 'published' || experiment.shareData) && (
                <button
                  type="button"
                  className={experiment.shareData ? 'btn btn-ghost' : 'btn'}
                  onClick={() => toggleDataSharing(experiment)}
                  disabled={sharingExperimentId === experiment.id}
                >
                  {sharingExperimentId === experiment.id
                    ? (experiment.shareData ? 'Unsharing...' : 'Sharing...')
                    : (experiment.shareData ? 'Unshare data' : 'Share data')}
                </button>
              )}
              <Link to="/researcher/experiments/new" className="btn btn-ghost">New setup</Link>
              <button
                type="button"
                className="btn btn-danger"
                disabled={deletingExperimentId === experiment.id}
                onClick={() => void removeExperiment(experiment)}
              >
                {deletingExperimentId === experiment.id ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </td>
        </tr>
      ))}
    </tbody>
    </table>
  )
}
