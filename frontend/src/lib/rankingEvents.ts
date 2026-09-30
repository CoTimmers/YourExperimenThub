import type { ResearchRankingSummary, ResearchRankingSummaryGroup } from '../api/endpoints.ts'
import {
  RANKING_EVENT_SOURCES,
  RANKING_OUTCOMES,
  RANKING_REASONS,
  type RankingEventSource,
  type RankingReason,
} from './experimentContract.ts'

/**
 * The researcher dashboard's view of the server-recorded ranking events
 * (contracts C9/C13): how often the Python pipeline actually ranked versus the
 * dataset-order fallback, why it fell back (including `no_candidates`: nothing
 * eligible was left for the participant), and how many Python runs had failing
 * custom stages (fail-open). The server aggregates every event of the study
 * (`GET …/ranking-summary`, per arm × source × outcome × reason); these pure
 * functions fold its groups into overall and per-arm figures.
 */

export interface RankingOutcomeStats {
  total: number
  python: number
  fallback: number
  /** python / total, or null when there were no attempts. */
  pythonShare: number | null
  reasons: Record<Exclude<RankingReason, ''>, number>
  /** Python outcomes whose custom stages failed for some rows. */
  stageErrors: number
  /** Fallbacks caused by the researcher's Python project raising or returning an invalid mapping (contract P5). */
  projectErrors: number
  /** Rankings with nothing eligible left for the participant (contract C13); not a Python failure. */
  noCandidates: number
  /** Attempts that recorded at least one warning. */
  withWarnings: number
  averageLatencyMs: number | null
}

export interface RankingAlgorithmStats extends RankingOutcomeStats {
  algorithmId: string
}

export interface RankingEventSummary extends RankingOutcomeStats {
  byAlgorithm: RankingAlgorithmStats[]
  bySource: Record<RankingEventSource, number>
  /** The most frequent warning texts over every event, most frequent first. */
  topWarnings: Array<{ message: string; count: number }>
  newestAt: string | null
  oldestAt: string | null
}

export function emptyReasons(): RankingOutcomeStats['reasons'] {
  return { unavailable: 0, unusable_result: 0, capacity: 0, stage_errors: 0, project_error: 0, no_candidates: 0 }
}

function isKnownReason(value: unknown): value is Exclude<RankingReason, ''> {
  return typeof value === 'string' && value !== '' && (RANKING_REASONS as readonly string[]).includes(value)
}

function count(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0
}

class StatsAccumulator {
  total = 0
  python = 0
  fallback = 0
  reasons = emptyReasons()
  withWarnings = 0
  latencyTotal = 0

  add(group: ResearchRankingSummaryGroup): void {
    const events = count(group.count)
    if (events === 0) return
    this.total += events
    if (group.outcome === 'python') this.python += events
    else this.fallback += events
    if (isKnownReason(group.reason)) this.reasons[group.reason] += events
    this.withWarnings += Math.min(events, count(group.withWarnings))
    this.latencyTotal += count(group.latencyMsTotal)
  }

  stats(): RankingOutcomeStats {
    return {
      total: this.total,
      python: this.python,
      fallback: this.fallback,
      pythonShare: this.total > 0 ? this.python / this.total : null,
      reasons: { ...this.reasons },
      stageErrors: this.reasons.stage_errors,
      projectErrors: this.reasons.project_error,
      noCandidates: this.reasons.no_candidates,
      withWarnings: this.withWarnings,
      averageLatencyMs: this.total > 0 ? Math.round(this.latencyTotal / this.total) : null,
    }
  }
}

/** Overall and per-arm figures from the server's aggregated groups (malformed groups are skipped). */
export function summarizeRankingAggregates(summary: ResearchRankingSummary | null | undefined): RankingEventSummary {
  const overall = new StatsAccumulator()
  const perAlgorithm = new Map<string, StatsAccumulator>()
  const bySource: Record<RankingEventSource, number> = { participant: 0, synthetic: 0 }
  const groups = Array.isArray(summary?.groups) ? summary.groups : []

  for (const group of groups) {
    if (!group || !(RANKING_OUTCOMES as readonly string[]).includes(group.outcome)) continue
    overall.add(group)
    const algorithmId = typeof group.algorithmId === 'string' && group.algorithmId.trim() ? group.algorithmId.trim() : '(unassigned)'
    let accumulator = perAlgorithm.get(algorithmId)
    if (!accumulator) {
      accumulator = new StatsAccumulator()
      perAlgorithm.set(algorithmId, accumulator)
    }
    accumulator.add(group)
    if ((RANKING_EVENT_SOURCES as readonly string[]).includes(group.source)) bySource[group.source] += count(group.count)
  }

  const topWarnings = (Array.isArray(summary?.topWarnings) ? summary.topWarnings : [])
    .filter((warning) => warning && typeof warning.message === 'string' && warning.message.trim() && count(warning.count) > 0)
    .map((warning) => ({ message: warning.message.trim(), count: count(warning.count) }))

  return {
    ...overall.stats(),
    byAlgorithm: Array.from(perAlgorithm.entries())
      .map(([algorithmId, accumulator]) => ({ algorithmId, ...accumulator.stats() }))
      .filter((row) => row.total > 0)
      .sort((left, right) => right.total - left.total || left.algorithmId.localeCompare(right.algorithmId)),
    bySource,
    topWarnings,
    newestAt: typeof summary?.lastAt === 'string' && summary.lastAt ? summary.lastAt : null,
    oldestAt: typeof summary?.firstAt === 'string' && summary.firstAt ? summary.firstAt : null,
  }
}

export function formatShare(share: number | null): string {
  if (share === null) return '—'
  return `${Math.round(share * 100)}%`
}
