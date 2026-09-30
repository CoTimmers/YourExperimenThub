import { describe, expect, it } from 'vitest'
import { experimentLockedExplanation, knownCollectionStarted, structureLockReason, syntheticRunActive } from './structureLock'

const counts = { videos: 3, users: 2, interactions: 10, questionnaireResponses: 0, syntheticLlmCalls: 0, rankingEvents: 0 }

describe('structural lock (contract C14)', () => {
  it('knows data collection started from participants, results or rows beyond the imports', () => {
    expect(knownCollectionStarted({ participantCount: 1 }, null)).toBe(true)
    expect(knownCollectionStarted({ participantCount: 0 }, null)).toBe(false)
    expect(knownCollectionStarted({ participantCount: 0 }, { ...counts, rankingEvents: 1 })).toBe(true)
    expect(knownCollectionStarted({ participantCount: 0 }, { ...counts, questionnaireResponses: 1 })).toBe(true)
    // Researcher imports are not data collection.
    expect(knownCollectionStarted({ participantCount: 0 }, counts, { users: 2, interactions: 10 })).toBe(false)
    expect(knownCollectionStarted({ participantCount: 0 }, counts, { users: 1, interactions: 10 })).toBe(true)
    expect(knownCollectionStarted({ participantCount: 0 }, counts)).toBe(false)
  })

  it('explains which parts are locked, and a synthetic run locks every save', () => {
    expect(structureLockReason({ participantCount: 0, syntheticRunStatus: 'idle' }, counts, { users: 2, interactions: 10 })).toBeNull()
    const reason = structureLockReason({ participantCount: 3, syntheticRunStatus: 'completed' }, counts)
    expect(reason).toContain('video list')
    expect(reason).toContain('participant language')
    expect(syntheticRunActive({ syntheticRunStatus: 'running' })).toBe(true)
    expect(structureLockReason({ participantCount: 0, syntheticRunStatus: 'queued' }, null)).toContain('synthetic run')
    expect(experimentLockedExplanation('Structural synchronization is locked. Changed: videos.')).toMatch(/Changed: videos\. Once data collection/)
  })
})
