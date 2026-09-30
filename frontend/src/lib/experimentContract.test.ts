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

  it('exposes the dataset modes and video formats the API accepts', async () => {
    const contract = await import('./experimentContract')
    expect([...contract.DATASET_MODES]).toEqual(['existing', 'videoIds', 'interactions', 'platform'])
    expect([...contract.VIDEO_FORMATS]).toEqual(['long', 'short'])
    expect(contract.isDatasetMode('interactions')).toBe(true)
    expect(contract.isDatasetMode('platform')).toBe(true)
    expect(contract.isDatasetMode('shared')).toBe(false)
    expect(contract.isVideoFormat('short')).toBe(true)
    expect(contract.isVideoFormat('medium')).toBe(false)
  })

  it('exposes the phase-2 enums and conflict codes', async () => {
    const contract = await import('./experimentContract')
    expect([...contract.RANKING_OUTCOMES]).toEqual(['python', 'fallback'])
    expect([...contract.RANKING_REASONS]).toEqual(['', 'unavailable', 'unusable_result', 'capacity', 'stage_errors', 'project_error', 'no_candidates'])
    expect(contract.RESEARCH_ERROR_CODES).toMatchObject({ conflict: 'CONFLICT', codeTaken: 'CODE_TAKEN', experimentLocked: 'EXPERIMENT_LOCKED' })
  })

  it('exposes the audit-remediation contract (C12, C13, C15, C16, C18, C20)', async () => {
    const contract = await import('./experimentContract')
    expect([...contract.PARTICIPANT_SOURCES]).toEqual(['imported', 'open', 'invited', 'owner', 'synthetic', 'anonymized'])
    expect([...contract.PARTICIPANT_LANGUAGES]).toEqual(['en', 'fr', 'nl', 'de'])
    expect(contract.DEFAULT_PARTICIPANT_LANGUAGE).toBe('en')
    expect(contract.isParticipantLanguage('nl')).toBe(true)
    expect(contract.isParticipantLanguage('es')).toBe(false)
    expect([...contract.RESEARCH_TABLES]).toEqual([
      'videos', 'users', 'interactions', 'questionnaireResponses', 'syntheticLlmCalls', 'rankingEvents', 'algorithms', 'feedbackQuestions',
    ])
    expect([...contract.SHARED_RESEARCH_TABLES]).toEqual(['videos', 'users', 'interactions', 'questionnaireResponses', 'algorithms', 'feedbackQuestions'])
    expect(contract.TABLE_PAGE_LIMIT).toEqual({ min: 1, max: 500, default: 100 })
    expect([...contract.EXPORT_FORMATS]).toEqual(['csv', 'json'])
    expect(contract.PARTICIPANT_LIMITS).toMatchObject({ externalIdMaxLength: 500, submissionIdMaxLength: 120, interactionMetadataMaxLength: 4_000 })
    expect(contract.RANKING_LIMITS).toMatchObject({ maxCandidates: 500, maxCandidateIds: 5_000, requestsPerMinute: 30 })
    expect(contract.RESEARCH_ERROR_CODES).toMatchObject({
      questionnaireAlreadySubmitted: 'QUESTIONNAIRE_ALREADY_SUBMITTED',
      invitationQuotaExceeded: 'INVITATION_QUOTA_EXCEEDED',
      rateLimited: 'RATE_LIMITED',
      environmentInUse: 'ENVIRONMENT_IN_USE',
    })
    expect(contract.EXECUTOR_ERROR_CODES).toEqual({
      executorBusy: 'EXECUTOR_BUSY',
      runtimeUnverified: 'RUNTIME_UNVERIFIED',
      executorUnavailable: 'EXECUTOR_UNAVAILABLE',
      envStorageFull: 'ENV_STORAGE_FULL',
    })
    // Interaction sources (`?source=` of the interactions table) and the participant reference of submissions.
    expect([...contract.INTERACTION_SOURCES]).toEqual(['imported', 'runtime', 'synthetic'])
    expect([...contract.PARTICIPANT_REFERENCE_FIELDS]).toEqual(['experimentId', 'userId'])
    expect(contract.YOUTUBE_VIDEO_ID_PATTERN.test('dQw4w9WgXcQ')).toBe(true)
    expect(contract.YOUTUBE_VIDEO_ID_PATTERN.test('youtube:dQw4w9WgXcQ')).toBe(false)
    // Removed with the reset (no v1 prompt format any more).
    expect(contract.EXPERIMENT_LIMITS).not.toHaveProperty('syntheticPromptVersion')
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

  it('exposes the FIX-BE rules: skipped videos, phase target, warm-up and duration precedence, save codes', async () => {
    const contract = await import('./experimentContract')
    expect(contract.STUDY_COMPLETION.skipEventType).toBe('video_unavailable')
    // max(1, depth), lowered only when nothing else is left, by at most max(1, floor(depth / 4)) reported skips.
    expect(contract.studyVideoPhaseComplete({ completedVideoCount: 1, skippedVideoCount: 1, interactionDepth: 2, remainingVideoCount: 0 })).toBe(true)
    expect(contract.studyVideoPhaseComplete({ completedVideoCount: 1, skippedVideoCount: 1, interactionDepth: 2, remainingVideoCount: 3 })).toBe(false)
    expect(contract.studyVideoPhaseComplete({ completedVideoCount: 1, skippedVideoCount: 0, interactionDepth: 2, remainingVideoCount: 5 })).toBe(false)
    // Skipping every video never completes a study (REVIEW-1B B2).
    expect(contract.studyVideoPhaseComplete({ completedVideoCount: 0, skippedVideoCount: 5, interactionDepth: 3, remainingVideoCount: 0 })).toBe(false)
    expect(contract.studyVideoPhaseComplete({ completedVideoCount: 2, skippedVideoCount: 1, interactionDepth: 3, remainingVideoCount: 0 })).toBe(true)
    expect(contract.studyVideoPhaseComplete({ completedVideoCount: 1, skippedVideoCount: 2, interactionDepth: 3, remainingVideoCount: 0 })).toBe(false)
    expect(contract.studyMaxCountedSkips(8)).toBe(2)
    expect(contract.studyVideoPhaseComplete({ completedVideoCount: 0, skippedVideoCount: 0, interactionDepth: 0, remainingVideoCount: 0 })).toBe(false)
    // The larger of the warm-up watch time and the implicit requirement.
    expect(contract.warmupWatchRequirementMs(1, ['implicit'])).toBe(1_500)
    expect(contract.warmupWatchRequirementMs(1, ['rating'])).toBe(1_000)
    expect(contract.warmupWatchRequirementMs(5, ['implicit'])).toBe(5_000)
    // The dataset duration wins over the player's.
    expect(contract.watchRequirementDurationMs(600, 1_000)).toBe(600_000)
    expect(contract.watchRequirementDurationMs(0, 1_000)).toBe(1_000)
    expect(contract.watchRequirementDurationMs(0, undefined)).toBeNull()
    expect(contract.SYNC_LIMITS.maxBodyBytes).toBe(32 * 1024 * 1024)
    expect(contract.RESEARCH_ERROR_CODES).toMatchObject({
      questionnaireChanged: 'QUESTIONNAIRE_CHANGED',
      syntheticRunActive: 'SYNTHETIC_RUN_ACTIVE',
      saveBusy: 'SAVE_BUSY',
    })
    expect(contract.RESEARCH_SAVE_WARNING_CODES).toEqual({ guessableParticipantIds: 'GUESSABLE_PARTICIPANT_IDS' })
  })

  it('matches the canonical study-code pattern', () => {
    expect(EXPERIMENT_CODE_PATTERN.test('RECO-A7K2M9')).toBe(true)
    expect(EXPERIMENT_CODE_PATTERN.test('bad code!')).toBe(false)
  })
})
