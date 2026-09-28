import { describe, expect, it } from 'vitest'
import {
  EXPERIMENT_CODE_PATTERN,
  EXPERIMENT_STATUSES,
  INVITATION_STATUSES,
  isExperimentStatus,
  isInvitationStatus,
} from './experimentContract'

describe('experimentContract', () => {
  it('exposes exactly the server status enum', () => {
    expect([...EXPERIMENT_STATUSES]).toEqual(['draft', 'published', 'archived'])
    expect(isExperimentStatus('archived')).toBe(true)
    expect(isExperimentStatus('paused')).toBe(false)
    expect(isExperimentStatus(undefined)).toBe(false)
  })

  it('exposes the C4 invitation statuses', () => {
    expect([...INVITATION_STATUSES]).toEqual(['queued', 'not_configured', 'sent', 'failed', 'accepted', 'expired'])
    expect(isInvitationStatus('queued')).toBe(true)
    expect(isInvitationStatus('bounced')).toBe(false)
  })

  it('exposes the phase-2 enums and conflict codes', async () => {
    const contract = await import('./experimentContract')
    expect([...contract.RANKING_OUTCOMES]).toEqual(['python', 'fallback'])
    expect([...contract.RANKING_REASONS]).toEqual(['', 'unavailable', 'unusable_result', 'capacity', 'stage_errors'])
    expect(contract.RESEARCH_ERROR_CODES).toMatchObject({ conflict: 'CONFLICT', codeTaken: 'CODE_TAKEN', experimentLocked: 'EXPERIMENT_LOCKED' })
  })

  it('matches the canonical study-code pattern', () => {
    expect(EXPERIMENT_CODE_PATTERN.test('RECO-A7K2M9')).toBe(true)
    expect(EXPERIMENT_CODE_PATTERN.test('bad code!')).toBe(false)
  })
})
