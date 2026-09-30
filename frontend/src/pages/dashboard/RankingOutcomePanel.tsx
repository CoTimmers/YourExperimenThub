import { useEffect, useMemo, useState } from 'react'
import { ApiError } from '../../api/client.ts'
import { getResearchRankingSummary, type ResearchRankingSummary } from '../../api/endpoints.ts'
import type { RankingReason } from '../../lib/experimentContract.ts'
import { formatShare, summarizeRankingAggregates } from '../../lib/rankingEvents.ts'

// Keyed by the contract's reason enum so a new server value fails type-checking here.
const RANKING_REASON_LABELS: Record<Exclude<RankingReason, ''>, string> = {
  unavailable: 'Python service unavailable',
  unusable_result: 'Unusable Python result',
  capacity: 'Capacity limit reached',
  stage_errors: 'Custom stage errors (fail-open)',
  project_error: 'Python project error (researcher code raised or returned an invalid ranking)',
  no_candidates: 'No eligible video left for the participant',
}

function formatDateTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

/**
 * Owner-only summary of the server-recorded Python ranking attempts (contracts
 * C9/C13): every event of the study, aggregated by the server
 * (`GET …/ranking-summary`), never a sample of the newest rows.
 */
export default function RankingOutcomePanel({ experimentId, total, reloadKey = 0 }: { experimentId: string; total: number; reloadKey?: number }) {
  const [aggregates, setAggregates] = useState<ResearchRankingSummary | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setAggregates(null)
    setError(null)
    getResearchRankingSummary(experimentId, { signal: controller.signal })
      .then((summary) => {
        if (!controller.signal.aborted) setAggregates(summary)
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || (reason instanceof ApiError && reason.code === 'ABORTED')) return
        setError(reason instanceof Error ? reason.message : 'Could not load the ranking summary.')
      })
    return () => controller.abort()
  }, [experimentId, reloadKey, total])

  const summary = useMemo(() => summarizeRankingAggregates(aggregates), [aggregates])
  if (error) {
    return (
      <section className="dash-rank" aria-label="Ranking outcomes">
        <h3>Ranking outcomes</h3>
        <div className="form-error" role="alert">{error}</div>
      </section>
    )
  }
  if (aggregates === null) {
    return (
      <section className="dash-rank" aria-label="Ranking outcomes">
        <h3>Ranking outcomes</h3>
        <p role="status">Loading the ranking summary…</p>
      </section>
    )
  }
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
        Server-recorded outcome of every Python ranking attempt ({summary.total.toLocaleString()} from{' '}
        {formatDateTime(summary.oldestAt)} to {formatDateTime(summary.newestAt)}; participants:{' '}
        {summary.bySource.participant.toLocaleString()}, synthetic: {summary.bySource.synthetic.toLocaleString()}).
        A fallback means participants saw the dataset order instead of the configured algorithm; participants are never told.
        “No eligible video” means the participant had already completed every study video. For Python project arms a
        fallback with reason “project error” means your own code raised or returned an invalid mapping: validate the
        project in the builder to see the traceback.
      </p>
      <div className="dash-rank-grid">
        <div><span>Attempts</span><strong>{summary.total.toLocaleString()}</strong></div>
        <div><span>Ranked by Python</span><strong>{formatShare(summary.pythonShare)}</strong></div>
        <div><span>Fallbacks</span><strong>{summary.fallback.toLocaleString()}</strong></div>
        <div><span>Custom stage errors</span><strong>{summary.stageErrors.toLocaleString()}</strong></div>
        <div><span>Project errors</span><strong>{summary.projectErrors.toLocaleString()}</strong></div>
        <div><span>No eligible video</span><strong>{summary.noCandidates.toLocaleString()}</strong></div>
        <div><span>With warnings</span><strong>{summary.withWarnings.toLocaleString()}</strong></div>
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
              <th>No eligible video</th>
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
                <td>{row.reasons.no_candidates}</td>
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
