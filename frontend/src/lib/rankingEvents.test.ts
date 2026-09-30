import { describe, expect, it } from 'vitest'
import type { ResearchRankingSummary, ResearchRankingSummaryGroup } from '../api/endpoints'
import { formatShare, summarizeRankingAggregates } from './rankingEvents'

function group(overrides: Partial<ResearchRankingSummaryGroup>): ResearchRankingSummaryGroup {
  return {
    algorithmId: 'popularity',
    source: 'participant',
    outcome: 'python',
    reason: '',
    count: 1,
    withWarnings: 0,
    latencyMsTotal: 100,
    ...overrides,
  }
}

function summary(groups: ResearchRankingSummaryGroup[], overrides: Partial<ResearchRankingSummary> = {}): ResearchRankingSummary {
  return {
    total: groups.reduce((sum, item) => sum + item.count, 0),
    firstAt: '2026-08-30T10:00:00.000Z',
    lastAt: '2026-09-02T10:00:00.000Z',
    groups,
    topWarnings: [],
    ...overrides,
  }
}

describe('summarizeRankingAggregates', () => {
  it('reports an empty summary without division by zero', () => {
    const empty = summarizeRankingAggregates(summary([], { firstAt: null, lastAt: null }))
    expect(empty).toMatchObject({ total: 0, python: 0, fallback: 0, pythonShare: null, stageErrors: 0, projectErrors: 0, noCandidates: 0, withWarnings: 0, averageLatencyMs: null, byAlgorithm: [], newestAt: null, oldestAt: null })
    expect(formatShare(empty.pythonShare)).toBe('—')
    expect(summarizeRankingAggregates(null).total).toBe(0)
  })

  it('folds the server groups (arm × source × outcome × reason) into overall and per-arm figures', () => {
    const result = summarizeRankingAggregates(summary([
      group({ algorithmId: 'popularity', count: 2, latencyMsTotal: 200 }),
      group({ algorithmId: 'popularity', reason: 'stage_errors', count: 1, withWarnings: 1, latencyMsTotal: 300 }),
      group({ algorithmId: 'popularity', outcome: 'fallback', reason: 'unavailable', count: 1, latencyMsTotal: 50 }),
      group({ algorithmId: 'popularity', outcome: 'fallback', reason: 'no_candidates', count: 1, latencyMsTotal: 0 }),
      group({ algorithmId: 'my-ranker', source: 'synthetic', outcome: 'fallback', reason: 'capacity', count: 1, latencyMsTotal: 1000 }),
      group({ algorithmId: '', outcome: 'fallback', reason: 'unusable_result', count: 1, withWarnings: 1, latencyMsTotal: 100 }),
      group({ algorithmId: 'my-project', outcome: 'fallback', reason: 'project_error', count: 1, withWarnings: 1, latencyMsTotal: 250 }),
    ], {
      topWarnings: [
        { message: 'pre_filter failed for 3 rows', count: 2 },
        { message: ' rank raised KeyError ', count: 1 },
        { message: '', count: 4 },
      ],
    }))

    expect(result.total).toBe(8)
    expect(result.python).toBe(3)
    expect(result.fallback).toBe(5)
    expect(formatShare(result.pythonShare)).toBe('38%')
    expect(result.reasons).toEqual({ unavailable: 1, unusable_result: 1, capacity: 1, stage_errors: 1, project_error: 1, no_candidates: 1 })
    expect(result.stageErrors).toBe(1)
    expect(result.projectErrors).toBe(1)
    expect(result.noCandidates).toBe(1)
    expect(result.withWarnings).toBe(3)
    expect(result.averageLatencyMs).toBe(238)
    expect(result.bySource).toEqual({ participant: 7, synthetic: 1 })
    expect(result.newestAt).toBe('2026-09-02T10:00:00.000Z')
    expect(result.oldestAt).toBe('2026-08-30T10:00:00.000Z')
    expect(result.topWarnings).toEqual([
      { message: 'pre_filter failed for 3 rows', count: 2 },
      { message: 'rank raised KeyError', count: 1 },
    ])

    expect(result.byAlgorithm.map((row) => row.algorithmId)).toEqual(['popularity', '(unassigned)', 'my-project', 'my-ranker'])
    const popularity = result.byAlgorithm[0]!
    expect(popularity).toMatchObject({ total: 5, python: 3, fallback: 2, stageErrors: 1, noCandidates: 1, averageLatencyMs: 110 })
    expect(formatShare(popularity.pythonShare)).toBe('60%')
  })

  it('skips malformed groups and never counts more warned attempts than attempts', () => {
    const result = summarizeRankingAggregates(summary([
      group({ count: 2, withWarnings: 5 }),
      group({ outcome: 'weird' as never, count: 9 }),
      group({ count: -3 }),
      group({ reason: 'future_reason' as never, outcome: 'fallback', count: 1 }),
    ]))
    expect(result.total).toBe(3)
    expect(result.withWarnings).toBe(2)
    expect(result.fallback).toBe(1)
    expect(Object.values(result.reasons).reduce((sum, value) => sum + value, 0)).toBe(0)
  })
})
