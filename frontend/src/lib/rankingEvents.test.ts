import { describe, expect, it } from 'vitest'
import type { ExperimentRankingEventRow } from './experiments'
import { formatShare, parseRankingWarnings, summarizeRankingEvents } from './rankingEvents'

function event(overrides: Partial<ExperimentRankingEventRow>): ExperimentRankingEventRow {
  return {
    id: `evt-${Math.random().toString(36).slice(2)}`,
    experimentId: 'exp-1',
    participantId: 'P1',
    algorithmId: 'popularity',
    outcome: 'python',
    reason: '',
    warnings: '[]',
    candidateCount: 20,
    returnedCount: 20,
    latencyMs: 100,
    source: 'participant',
    createdAt: '2026-09-01T10:00:00.000Z',
    ...overrides,
  }
}

describe('summarizeRankingEvents', () => {
  it('reports an empty summary without division by zero', () => {
    const summary = summarizeRankingEvents([])
    expect(summary).toMatchObject({ total: 0, python: 0, fallback: 0, pythonShare: null, stageErrors: 0, projectErrors: 0, averageLatencyMs: null, byAlgorithm: [] })
    expect(formatShare(summary.pythonShare)).toBe('—')
  })

  it('aggregates outcomes, reasons, stage errors and latency overall and per algorithm', () => {
    const summary = summarizeRankingEvents([
      event({ algorithmId: 'popularity', latencyMs: 100 }),
      event({ algorithmId: 'popularity', outcome: 'python', reason: 'stage_errors', warnings: JSON.stringify(['pre_filter failed for 3 rows']), latencyMs: 300 }),
      event({ algorithmId: 'popularity', outcome: 'fallback', reason: 'unavailable', latencyMs: 50, createdAt: '2026-09-02T10:00:00.000Z' }),
      event({ algorithmId: 'my-ranker', outcome: 'fallback', reason: 'capacity', source: 'synthetic', latencyMs: 1000, createdAt: '2026-08-30T10:00:00.000Z' }),
      event({ algorithmId: '  ', outcome: 'fallback', reason: 'unusable_result', warnings: JSON.stringify(['pre_filter failed for 3 rows', 'score was NaN']) }),
      event({ algorithmId: 'my-project', outcome: 'fallback', reason: 'project_error', warnings: JSON.stringify(['rank raised KeyError']), latencyMs: 250 }),
    ])

    expect(summary.total).toBe(6)
    expect(summary.python).toBe(2)
    expect(summary.fallback).toBe(4)
    expect(formatShare(summary.pythonShare)).toBe('33%')
    expect(summary.reasons).toEqual({ unavailable: 1, unusable_result: 1, capacity: 1, stage_errors: 1, project_error: 1 })
    expect(summary.stageErrors).toBe(1)
    expect(summary.projectErrors).toBe(1)
    expect(summary.averageLatencyMs).toBe(300)
    expect(summary.bySource).toEqual({ participant: 5, synthetic: 1 })
    expect(summary.newestAt).toBe('2026-09-02T10:00:00.000Z')
    expect(summary.oldestAt).toBe('2026-08-30T10:00:00.000Z')
    expect(summary.topWarnings).toEqual([
      { message: 'pre_filter failed for 3 rows', count: 2 },
      { message: 'rank raised KeyError', count: 1 },
      { message: 'score was NaN', count: 1 },
    ])

    expect(summary.byAlgorithm.map((row) => row.algorithmId)).toEqual(['popularity', '(unassigned)', 'my-project', 'my-ranker'])
    const popularity = summary.byAlgorithm[0]!
    expect(popularity).toMatchObject({ total: 3, python: 2, fallback: 1, stageErrors: 1, projectErrors: 0, averageLatencyMs: 150 })
    expect(popularity.reasons).toEqual({ unavailable: 1, unusable_result: 0, capacity: 0, stage_errors: 1, project_error: 0 })
    expect(formatShare(popularity.pythonShare)).toBe('67%')
    const project = summary.byAlgorithm.find((row) => row.algorithmId === 'my-project')!
    expect(project).toMatchObject({ total: 1, python: 0, fallback: 1, projectErrors: 1 })
    expect(project.reasons.project_error).toBe(1)
  })

  it('ignores unknown reasons and negative latencies', () => {
    const summary = summarizeRankingEvents([
      event({ reason: 'mystery' as ExperimentRankingEventRow['reason'], latencyMs: -1 }),
    ])
    expect(summary.reasons).toEqual({ unavailable: 0, unusable_result: 0, capacity: 0, stage_errors: 0, project_error: 0 })
    expect(summary.projectErrors).toBe(0)
    expect(summary.averageLatencyMs).toBeNull()
  })
})

describe('parseRankingWarnings', () => {
  it('reads JSON arrays, arrays and legacy plain text', () => {
    expect(parseRankingWarnings('["a","b",3]')).toEqual(['a', 'b'])
    expect(parseRankingWarnings(['x'])).toEqual(['x'])
    expect(parseRankingWarnings('not json')).toEqual(['not json'])
    expect(parseRankingWarnings('')).toEqual([])
    expect(parseRankingWarnings(null)).toEqual([])
  })
})
