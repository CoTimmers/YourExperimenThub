import { useMemo } from 'react'
import type { RankingReason } from '../../lib/experimentContract.ts'
import type { ExperimentDatabase } from '../../lib/experiments.ts'
import { formatShare, summarizeRankingEvents } from '../../lib/rankingEvents.ts'

// Keyed by the contract's reason enum so a new server value fails type-checking here.
const RANKING_REASON_LABELS: Record<Exclude<RankingReason, ''>, string> = {
  unavailable: 'Python service unavailable',
  unusable_result: 'Unusable Python result',
  capacity: 'Capacity limit reached',
  stage_errors: 'Custom stage errors (fail-open)',
  project_error: 'Python project error (researcher code raised or returned an invalid ranking)',
}

/** Owner-only summary of the server-recorded Python ranking attempts (contract C9). */
export default function RankingOutcomePanel({ database }: { database: ExperimentDatabase }) {
  const summary = useMemo(() => summarizeRankingEvents(database.rankingEvents ?? []), [database])
  if (summary.total === 0) {
    return (
      <section className="dash-rank" aria-label="Ranking outcomes">
        <h3>Ranking outcomes</h3>
        <p>No Python ranking attempts have been recorded for this experiment yet. Every participant and synthetic ranking call is logged server-side with its outcome.</p>
      </section>
    )
  }
  return (
    <section className="dash-rank" aria-label="Ranking outcomes">
      <h3>Ranking outcomes</h3>
      <p>
        Server-recorded outcome of every Python ranking attempt (participants: {summary.bySource.participant}, synthetic: {summary.bySource.synthetic}).
        A fallback means participants saw the dataset order instead of the configured algorithm; participants are never told.
        For Python project arms a fallback with reason “project error” means your own code raised or returned an invalid mapping: validate the project in the builder to see the traceback.
      </p>
      <div className="dash-rank-grid">
        <div><span>Attempts</span><strong>{summary.total}</strong></div>
        <div><span>Ranked by Python</span><strong>{formatShare(summary.pythonShare)}</strong></div>
        <div><span>Fallbacks</span><strong>{summary.fallback}</strong></div>
        <div><span>Custom stage errors</span><strong>{summary.stageErrors}</strong></div>
        <div><span>Project errors</span><strong>{summary.projectErrors}</strong></div>
        <div><span>Avg latency</span><strong>{summary.averageLatencyMs === null ? '—' : `${summary.averageLatencyMs} ms`}</strong></div>
      </div>
      <div className="dash-rank-table-wrap">
        <table className="dash-rank-table">
          <thead>
            <tr>
              <th>Algorithm</th>
              <th>Attempts</th>
              <th>Python</th>
              <th>Fallback</th>
              <th>Python share</th>
              <th>Unavailable</th>
              <th>Unusable</th>
              <th>Capacity</th>
              <th>Stage errors</th>
              <th>Project errors</th>
              <th>Avg latency</th>
            </tr>
          </thead>
          <tbody>
            {summary.byAlgorithm.map((row) => (
              <tr key={row.algorithmId}>
                <td>{row.algorithmId}</td>
                <td>{row.total}</td>
                <td>{row.python}</td>
                <td>{row.fallback}</td>
                <td>{formatShare(row.pythonShare)}</td>
                <td>{row.reasons.unavailable}</td>
                <td>{row.reasons.unusable_result}</td>
                <td>{row.reasons.capacity}</td>
                <td>{row.reasons.stage_errors}</td>
                <td>{row.reasons.project_error}</td>
                <td>{row.averageLatencyMs === null ? '—' : `${row.averageLatencyMs} ms`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {summary.topWarnings.length > 0 && (
        <div className="dash-rank-warnings">
          <strong>Most frequent warnings:</strong>{' '}
          {summary.topWarnings.map((warning) => `${warning.message} (×${warning.count})`).join(' · ')}
        </div>
      )}
      {Object.entries(summary.reasons).some(([, count]) => count > 0) && (
        <div className="dash-rank-warnings">
          <strong>Fallback reasons:</strong>{' '}
          {(Object.entries(summary.reasons) as Array<[Exclude<RankingReason, ''>, number]>)
            .filter(([, count]) => count > 0)
            .map(([reason, count]) => `${RANKING_REASON_LABELS[reason] ?? reason} (${count})`)
            .join(' · ')}
        </div>
      )}
    </section>
  )
}
