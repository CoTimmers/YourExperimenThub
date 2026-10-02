import type { StudySlate } from '../../lib/experiments.ts'

/**
 * Ranking diagnostics for the owner preview only. Participants never see how
 * their list was produced (research integrity); the server records every
 * outcome as a ranking event for the dashboard.
 */
export default function RankingDiagnostics({ slate }: { slate: StudySlate | null }) {
  if (!slate || (!slate.fallback && slate.warnings.length === 0)) return null
  return (
    <div className="form-error" role="status" style={{ marginBottom: 12 }}>
      <strong>Preview diagnostics: </strong>
      {slate.requestFailed
        ? 'The ranking request failed, so the study order is shown. '
        : slate.noCandidates
          ? 'No eligible video is left to rank. '
          : slate.fallback
            ? 'The Python ranking could not run, so the server served the dataset order. '
            : ''}
      {slate.warnings.join(' ')}
    </div>
  )
}
