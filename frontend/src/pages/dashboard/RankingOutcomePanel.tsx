import { useMemo } from 'react'
import type { ExperimentDatabase } from '../../lib/experiments.ts'
import { formatShare, summarizeRankingEvents } from '../../lib/rankingEvents.ts'

const RANKING_REASON_LABELS: Record<string, string> = {
  unavailable: 'Python service unavailable',
  unusable_result: 'Unusable Python result',
  capacity: 'Capacity limit reached',
  stage_errors: 'Custom stage errors (fail-open)',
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
      </p>
      <div className="dash-rank-grid">
        <div><span>Attempts</span><strong>{summary.total}</strong></div>
        <div><span>Ranked by Python</span><strong>{formatShare(summary.pythonShare)}</strong></div>
        <div><span>Fallbacks</span><strong>{summary.fallback}</strong></div>
        <div><span>Custom stage errors</span><strong>{summary.stageErrors}</strong></div>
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
          {Object.entries(summary.reasons)
            .filter(([, count]) => count > 0)
            .map(([reason, count]) => `${RANKING_REASON_LABELS[reason] ?? reason} (${count})`)
            .join(' · ')}
        </div>
      )}
    </section>
  )
}
