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
    expect([...contract.RANKING_REASONS]).toEqual(['', 'unavailable', 'unusable_result', 'capacity', 'stage_errors', 'project_error'])
    expect(contract.RESEARCH_ERROR_CODES).toMatchObject({ conflict: 'CONFLICT', codeTaken: 'CODE_TAKEN', experimentLocked: 'EXPERIMENT_LOCKED' })
  })

  it('exposes the Python project enums, limits and error codes (contract P1/P3/P5)', async () => {
    const contract = await import('./experimentContract')
    expect([...contract.CUSTOM_ALGORITHM_MODES]).toEqual(['function', 'project'])
    expect([...contract.ENVIRONMENT_STATUSES]).toEqual(['building', 'ready', 'failed'])
    expect([...contract.PROJECT_VALIDATION_STAGES]).toEqual(['load', 'init', 'fit', 'rank', 'output'])
    expect(contract.DEFAULT_ENVIRONMENT_BASE_ID).toBe('scientific-cpu-1')
    expect(contract.PROJECT_ENTRY_FILE).toBe('recommender.py')
    expect(contract.PROJECT_LIMITS).toMatchObject({ filesMax: 20, fileMaxChars: 200_000, totalMaxChars: 500_000 })
    expect(contract.ENVIRONMENT_LIMITS).toMatchObject({ nameMaxLength: 80, requirementLinesMax: 40, requirementsMaxChars: 4_000 })
    expect(contract.RESEARCH_ERROR_CODES).toMatchObject({
      environmentQuotaExceeded: 'ENVIRONMENT_QUOTA_EXCEEDED',
      environmentInUse: 'ENVIRONMENT_IN_USE',
      computeQuotaExceeded: 'COMPUTE_QUOTA_EXCEEDED',
    })
    expect(contract.isCustomAlgorithmMode('project')).toBe(true)
    expect(contract.isCustomAlgorithmMode('script')).toBe(false)
    expect(contract.isEnvironmentStatus('ready')).toBe(true)
    expect(contract.isProjectValidationStage('fit')).toBe(true)
    expect(contract.isProjectValidationStage('compile')).toBe(false)
  })

  it('matches the project file path pattern of contract P1', async () => {
    const { PROJECT_FILE_PATH_PATTERN } = await import('./experimentContract')
    expect(PROJECT_FILE_PATH_PATTERN.source).toBe('^[A-Za-z0-9_][A-Za-z0-9_-]*(\\/[A-Za-z0-9_][A-Za-z0-9_-]*){0,3}\\.(py|json|txt|csv|md)$')
    expect(PROJECT_FILE_PATH_PATTERN.test('a/b/c/recommender.py')).toBe(true)
    expect(PROJECT_FILE_PATH_PATTERN.test('a/b/c/d/recommender.py')).toBe(false)
    expect(PROJECT_FILE_PATH_PATTERN.test('../recommender.py')).toBe(false)
  })

  it('matches the canonical study-code pattern', () => {
    expect(EXPERIMENT_CODE_PATTERN.test('RECO-A7K2M9')).toBe(true)
    expect(EXPERIMENT_CODE_PATTERN.test('bad code!')).toBe(false)
  })
})
