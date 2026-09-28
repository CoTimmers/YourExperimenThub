import { RANKING_REASONS, type RankingEventSource, type RankingReason } from './experimentContract.ts'
import type { ExperimentRankingEventRow } from './experiments.ts'

/**
 * Aggregations over server-recorded ranking events (contract C9) for the
 * researcher dashboard: how often the Python pipeline actually ranked versus
 * the dataset-order fallback, why it fell back, and how many Python runs had
 * failing custom stages (fail-open). Pure functions, no I/O.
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
  /** Distinct warning strings seen, most frequent first (bounded). */
  topWarnings: Array<{ message: string; count: number }>
  averageLatencyMs: number | null
}

export interface RankingAlgorithmStats extends RankingOutcomeStats {
  algorithmId: string
}

export interface RankingEventSummary extends RankingOutcomeStats {
  byAlgorithm: RankingAlgorithmStats[]
  bySource: Record<RankingEventSource, number>
  newestAt: string | null
  oldestAt: string | null
}

const MAX_TOP_WARNINGS = 5

function emptyReasons(): RankingOutcomeStats['reasons'] {
  return { unavailable: 0, unusable_result: 0, capacity: 0, stage_errors: 0, project_error: 0 }
}

/** Ranking-event warnings are stored as a JSON string array; tolerate legacy plain text. */
export function parseRankingWarnings(raw: string | string[] | null | undefined): string[] {
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === 'string')
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return [raw]
  }
}

function isKnownReason(value: string): value is Exclude<RankingReason, ''> {
  return value !== '' && (RANKING_REASONS as readonly string[]).includes(value)
}

class StatsAccumulator {
  total = 0
  python = 0
  fallback = 0
  reasons = emptyReasons()
  stageErrors = 0
  projectErrors = 0
  latencyTotal = 0
  latencyCount = 0
  warnings = new Map<string, number>()

  add(event: ExperimentRankingEventRow): void {
    this.total += 1
    if (event.outcome === 'python') this.python += 1
    else this.fallback += 1
    if (isKnownReason(event.reason)) this.reasons[event.reason] += 1
    if (event.reason === 'stage_errors') this.stageErrors += 1
    if (event.reason === 'project_error') this.projectErrors += 1
    if (Number.isFinite(event.latencyMs) && event.latencyMs >= 0) {
      this.latencyTotal += event.latencyMs
      this.latencyCount += 1
    }
    for (const warning of parseRankingWarnings(event.warnings)) {
      const key = warning.trim()
      if (key) this.warnings.set(key, (this.warnings.get(key) ?? 0) + 1)
    }
  }

  stats(): RankingOutcomeStats {
    return {
      total: this.total,
      python: this.python,
      fallback: this.fallback,
      pythonShare: this.total > 0 ? this.python / this.total : null,
      reasons: { ...this.reasons },
      stageErrors: this.stageErrors,
      projectErrors: this.projectErrors,
      topWarnings: Array.from(this.warnings.entries())
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, MAX_TOP_WARNINGS)
        .map(([message, count]) => ({ message, count })),
      averageLatencyMs: this.latencyCount > 0 ? Math.round(this.latencyTotal / this.latencyCount) : null,
    }
  }
}

export function summarizeRankingEvents(events: ExperimentRankingEventRow[]): RankingEventSummary {
  const overall = new StatsAccumulator()
  const perAlgorithm = new Map<string, StatsAccumulator>()
  const bySource: Record<RankingEventSource, number> = { participant: 0, synthetic: 0 }
  let newest: string | null = null
  let oldest: string | null = null

  for (const event of events) {
    overall.add(event)
    const algorithmId = event.algorithmId.trim() || '(unassigned)'
    let accumulator = perAlgorithm.get(algorithmId)
    if (!accumulator) {
      accumulator = new StatsAccumulator()
      perAlgorithm.set(algorithmId, accumulator)
    }
    accumulator.add(event)
    if (event.source === 'participant' || event.source === 'synthetic') bySource[event.source] += 1
    if (event.createdAt) {
      if (!newest || event.createdAt > newest) newest = event.createdAt
      if (!oldest || event.createdAt < oldest) oldest = event.createdAt
    }
  }

  return {
    ...overall.stats(),
    byAlgorithm: Array.from(perAlgorithm.entries())
      .map(([algorithmId, accumulator]) => ({ algorithmId, ...accumulator.stats() }))
      .sort((left, right) => right.total - left.total || left.algorithmId.localeCompare(right.algorithmId)),
    bySource,
    newestAt: newest,
    oldestAt: oldest,
  }
}

export function formatShare(share: number | null): string {
  if (share === null) return '—'
  return `${Math.round(share * 100)}%`
}
