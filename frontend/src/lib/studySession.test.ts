// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { ExperimentDraft } from './experiments'
import { PARTICIPANT_LIMITS } from './experimentContract'
import {
  EMPTY_STUDY_PROGRESS,
  EXTERNAL_ID_QUERY_PARAMS,
  cachedStudyJoin,
  checkStudyProgress,
  classifyJoinError,
  ensureStudyJoin,
  joinStudy,
  lookupStudyByCode,
  normalizeStudyProgress,
  resolvedStudyVideoIds,
  readExternalIdFromSearch,
  refreshStudyProgress,
  rememberExternalId,
  rememberedExternalId,
  resetStudyJoins,
  resumeStage,
  validateExternalId,
} from './studySession'

vi.mock('../api/endpoints', () => ({
  assignResearchExperimentParticipant: vi.fn(),
  getResearchExperimentProgress: vi.fn(),
  getResearchExperimentByCode: vi.fn(),
  getResearchExperimentDatabase: vi.fn(),
  listAllMyResearchExperiments: vi.fn(),
}))

const OPEN = { id: 'exp-1', algorithmAssignmentMode: 'roundRobin' } as const
const MANUAL = { id: 'exp-2', algorithmAssignmentMode: 'manual' } as const

function assignment(overrides: Partial<endpoints.ResearchParticipantAssignment> = {}): endpoints.ResearchParticipantAssignment {
  return {
    participantId: 'p-0123456789abcdef0123',
    externalId: '',
    algorithmId: 'popularity',
    assignmentSource: 'roundRobin',
    progress: { ...EMPTY_STUDY_PROGRESS },
    completionUrl: '',
    ownerParticipant: false,
    ...overrides,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  resetStudyJoins()
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('yeh.activeAccountId', 'acc-1')
})

describe('recruitment ids from the study link (contract C12)', () => {
  it('reads PROLIFIC_PID, then participant, then pid', () => {
    expect([...EXTERNAL_ID_QUERY_PARAMS]).toEqual(['PROLIFIC_PID', 'participant', 'pid'])
    expect(readExternalIdFromSearch('?PROLIFIC_PID=%20abc123%20&pid=zzz')).toBe('abc123')
    expect(readExternalIdFromSearch('?participant=P-7&pid=zzz')).toBe('P-7')
    expect(readExternalIdFromSearch('?pid=S-9&preview=1')).toBe('S-9')
    expect(readExternalIdFromSearch('?PROLIFIC_PID=&participant=')).toBeNull()
    expect(readExternalIdFromSearch(`?pid=${'x'.repeat(PARTICIPANT_LIMITS.externalIdMaxLength + 1)}`)).toBeNull()
    expect(readExternalIdFromSearch(`?pid=${'x'.repeat(PARTICIPANT_LIMITS.externalIdMaxLength)}`)).toHaveLength(500)
    expect(readExternalIdFromSearch('')).toBeNull()
  })

  it('validates typed identifiers like the assignment schema (trimmed, 1–500, the imported id limit)', () => {
    expect(validateExternalId('  ')).toBe('empty')
    expect(validateExternalId('x'.repeat(PARTICIPANT_LIMITS.externalIdMaxLength + 1))).toBe('tooLong')
    expect(validateExternalId('x'.repeat(PARTICIPANT_LIMITS.externalIdMaxLength))).toBeNull()
    expect(validateExternalId(' P-1 ')).toBeNull()
  })

  it('remembers the captured id per account and study code for this tab', () => {
    rememberExternalId('reco-abc', ' P-1 ')
    expect(rememberedExternalId('RECO-ABC')).toBe('P-1')
    localStorage.setItem('yeh.activeAccountId', 'acc-2')
    expect(rememberedExternalId('RECO-ABC')).toBeNull()
  })
})

describe('resume from the server progress', () => {
  it('parses the progress payload strictly (a malformed one is an error, never "nothing done")', () => {
    expect(normalizeStudyProgress({ completedVideoIds: ['a', 'a', 'b'], completedVideoCount: 2, skippedVideoIds: ['c'], videoPhaseComplete: true, questionnaireSubmitted: false, completed: false }))
      .toEqual({ completedVideoIds: ['a', 'b'], completedVideoCount: 2, skippedVideoIds: ['c'], videoPhaseComplete: true, questionnaireSubmitted: false, completed: false })
    expect(() => normalizeStudyProgress(null)).toThrow(/invalid study progress/)
    expect(() => normalizeStudyProgress({ completedVideoIds: ['a', 3], completedVideoCount: 1, skippedVideoIds: [], videoPhaseComplete: true, questionnaireSubmitted: false, completed: false })).toThrow()
    expect(() => normalizeStudyProgress({ completedVideoIds: [], completedVideoCount: 0, videoPhaseComplete: false, questionnaireSubmitted: 'yes', completed: false })).toThrow()
  })

  it('treats skipped (unavailable) videos as resolved when resuming', () => {
    expect(resolvedStudyVideoIds({ ...EMPTY_STUDY_PROGRESS, completedVideoIds: ['a'], skippedVideoIds: ['b', 'a'] })).toEqual(['a', 'b'])
  })

  it('continues with the videos, the questionnaire or the completion screen', () => {
    const base = { ...EMPTY_STUDY_PROGRESS }
    expect(resumeStage(base, { hasQuestionnaire: true, videoPhaseFinishedLocally: false })).toBe('videos')
    expect(resumeStage({ ...base, videoPhaseComplete: true }, { hasQuestionnaire: true, videoPhaseFinishedLocally: false })).toBe('questionnaire')
    expect(resumeStage({ ...base, videoPhaseComplete: true }, { hasQuestionnaire: false, videoPhaseFinishedLocally: false })).toBe('completed')
    expect(resumeStage(base, { hasQuestionnaire: true, videoPhaseFinishedLocally: true })).toBe('questionnaire')
    // A stored questionnaire is never asked again, even if the server's video count is short of the depth.
    expect(resumeStage({ ...base, questionnaireSubmitted: true }, { hasQuestionnaire: true, videoPhaseFinishedLocally: false })).toBe('completed')
    expect(resumeStage({ ...base, completed: true }, { hasQuestionnaire: true, videoPhaseFinishedLocally: false })).toBe('completed')
    expect(resumeStage(base, { hasQuestionnaire: true, videoPhaseFinishedLocally: true, questionnaireSubmittedLocally: true })).toBe('completed')
  })
})

describe('joining a study', () => {
  it('never sends a participant id: only the recruitment id and the consent agreement', async () => {
    const assign = vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(assignment({ externalId: 'PRO-1' }))
    const result = await joinStudy(OPEN, { externalId: ' PRO-1 ', consentTextHash: 'b'.repeat(64) })
    expect(assign).toHaveBeenCalledWith('exp-1', { externalId: 'PRO-1', consentTextHash: 'b'.repeat(64) })
    expect(result).toMatchObject({ externalIdIgnored: false, assignment: { participantId: 'p-0123456789abcdef0123', algorithmId: 'popularity' } })
  })

  it('keeps an existing binding when the link carries another id after the study started (409)', async () => {
    const assign = vi.mocked(endpoints.assignResearchExperimentParticipant)
    assign.mockRejectedValueOnce(new ApiError(409, 'CONFLICT', 'The participant identifier cannot change after the study started'))
    assign.mockResolvedValueOnce(assignment({ externalId: 'OLD' }))
    const result = await joinStudy(OPEN, { externalId: 'NEW' })
    expect(assign.mock.calls.map((call) => call[1])).toEqual([{ externalId: 'NEW', consentTextHash: undefined }, { consentTextHash: undefined }])
    expect(result.externalIdIgnored).toBe(true)
  })

  it('reports an identifier bound to another account (manual assignment, 409)', async () => {
    const assign = vi.mocked(endpoints.assignResearchExperimentParticipant)
    assign.mockRejectedValueOnce(new ApiError(409, 'CONFLICT', 'That participant identifier is already bound to another account'))
    assign.mockRejectedValueOnce(new ApiError(400, 'VALIDATION', 'Enter the participant identifier the research team gave you'))
    await expect(joinStudy(MANUAL, { externalId: 'P-1' })).rejects.toMatchObject({ name: 'StudyJoinError', kind: 'externalIdTaken' })
  })

  it('classifies the failures a participant can act on', () => {
    expect(classifyJoinError(new ApiError(400, 'VALIDATION', 'Enter the participant identifier'), { manual: true }).kind).toBe('externalIdRequired')
    expect(classifyJoinError(new ApiError(404, 'NOT_FOUND', 'Unknown participant identifier'), { manual: true, externalId: 'P-x' }).kind).toBe('unknownExternalId')
    expect(classifyJoinError(new ApiError(404, 'NOT_FOUND', 'Experiment not found'), { manual: true, externalId: 'P-x' }).kind).toBe('notFound')
    expect(classifyJoinError(new ApiError(404, 'NOT_FOUND', 'Experiment not found'), { manual: false }).kind).toBe('notFound')
    expect(classifyJoinError(new ApiError(403, 'FORBIDDEN', 'A participant account is required'), { manual: false }).kind).toBe('accountType')
    expect(classifyJoinError(new ApiError(429, 'RATE_LIMITED', 'Slow down'), { manual: false })).toMatchObject({ kind: 'other', message: 'Slow down' })
    expect(classifyJoinError(new TypeError('Failed to fetch'), { manual: false }).kind).toBe('other')
  })

  it('shares one join per tab and study; a failure is retried by the next call', async () => {
    const assign = vi.mocked(endpoints.assignResearchExperimentParticipant)
    assign.mockRejectedValueOnce(new TypeError('offline'))
    await expect(ensureStudyJoin(OPEN)).rejects.toBeDefined()
    assign.mockResolvedValue(assignment())
    const [first, second] = await Promise.all([ensureStudyJoin(OPEN), ensureStudyJoin(OPEN)])
    expect(first).toBe(second)
    expect(assign).toHaveBeenCalledTimes(2)
    expect(cachedStudyJoin('exp-1')?.assignment.participantId).toBe('p-0123456789abcdef0123')
  })

  it('refreshes the progress of a cached binding; an owner without binding reads as preview', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(assignment())
    await ensureStudyJoin(OPEN)
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValueOnce({
      participantId: 'p-0123456789abcdef0123',
      progress: { completedVideoIds: ['v1'], completedVideoCount: 1, skippedVideoIds: [], videoPhaseComplete: false, questionnaireSubmitted: false, completed: false },
      preview: false,
      completionUrl: '',
    })
    expect(await refreshStudyProgress('exp-1')).toMatchObject({ completedVideoCount: 1 })
    expect(cachedStudyJoin('exp-1')?.assignment.progress.completedVideoIds).toEqual(['v1'])
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValueOnce({ participantId: '', progress: EMPTY_STUDY_PROGRESS, preview: true, completionUrl: '' })
    expect(await refreshStudyProgress('exp-1')).toBeNull()
  })

  it('takes the completion link the server gives only with a completed progress, and only an https one', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(assignment())
    await ensureStudyJoin(OPEN)
    const link = 'https://app.prolific.com/submissions/complete?cc=ABC123'
    const answer = (completed: boolean, completionUrl: string) => ({
      participantId: 'p-0123456789abcdef0123',
      progress: { ...EMPTY_STUDY_PROGRESS, videoPhaseComplete: completed, questionnaireSubmitted: completed, completed },
      preview: false,
      completionUrl,
    })
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValueOnce(answer(true, link))
    expect(await checkStudyProgress('exp-1')).toMatchObject({ progress: { completed: true }, completionUrl: link })
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValueOnce(answer(false, link))
    expect((await checkStudyProgress('exp-1'))?.completionUrl).toBe('')
    for (const unsafe of ['javascript:alert(1)', 'http://app.prolific.com/x', 'not a url']) {
      vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValueOnce(answer(true, unsafe))
      expect((await checkStudyProgress('exp-1'))?.completionUrl, unsafe).toBe('')
    }
  })
})

describe('lookupStudyByCode', () => {
  const summary = { id: 'exp-1', code: 'RECO-1' }
  function payload(overrides: Partial<ExperimentDraft> = {}) {
    return {
      experiment: {
        ...summary,
        name: 'Study',
        status: 'draft',
        datasetMode: 'videoIds',
        videoFormat: 'long',
        algorithms: ['popularity'],
        feedbackTypes: [],
        questions: [],
        publishedAlgorithms: [],
        participantEmails: [],
        syntheticPersonas: [],
        customAlgorithmMode: 'function',
        customProjectFiles: {},
        customProjectEnvironmentId: '',
        participantLanguage: 'en',
        createdAt: 'x',
        updatedAt: 'x',
        ...overrides,
      } as unknown as ExperimentDraft,
      database: { experiment: {} as never, videos: [], algorithms: [], feedbackQuestions: [] },
      counts: { videos: 0, users: 0, interactions: 0, questionnaireResponses: 0, syntheticLlmCalls: 0, rankingEvents: 0 }, unavailableVideos: [],
    }
  }

  it('opens the researcher’s own study (any status) as an owner preview', async () => {
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([payload().experiment])
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(payload())
    const result = await lookupStudyByCode('reco-1', { id: 'r1', accountType: 'researcher' })
    expect(result).toMatchObject({ status: 'found', study: { owner: true, experiment: { id: 'exp-1' } } })
    expect(endpoints.getResearchExperimentByCode).not.toHaveBeenCalled()
    // The owned id is remembered: the next lookup does not list every experiment again.
    await lookupStudyByCode('RECO-1', { id: 'r1', accountType: 'researcher' })
    expect(endpoints.listAllMyResearchExperiments).toHaveBeenCalledTimes(1)
  })

  it('serves participants (and researchers who do not own it) the published payload', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ status: 'published' }))
    expect(await lookupStudyByCode('RECO-1', { id: 'u1', accountType: 'participant' })).toMatchObject({ status: 'found', study: { owner: false } })
    expect(endpoints.listAllMyResearchExperiments).not.toHaveBeenCalled()
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([])
    expect(await lookupStudyByCode('RECO-1', { id: 'r2', accountType: 'researcher' })).toMatchObject({ status: 'found', study: { owner: false } })
  })

  it('separates "not found" (the same 404 for unknown, closed and invite-only codes) from failures', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', 'Experiment not found'))
    expect(await lookupStudyByCode('X', { id: 'u1', accountType: 'participant' })).toEqual({ status: 'notFound' })
    vi.mocked(endpoints.getResearchExperimentByCode).mockRejectedValueOnce(new ApiError(503, 'UNAVAILABLE', 'down'))
    expect(await lookupStudyByCode('X', { id: 'u1', accountType: 'participant' })).toEqual({ status: 'error', message: 'down' })
  })
})

describe('join while a long save holds the study (FIX-2A handoff §4)', () => {
  it('retries the join after Retry-After on 503 STUDY_BUSY', async () => {
    vi.useFakeTimers()
    try {
      const assign = vi.mocked(endpoints.assignResearchExperimentParticipant)
        .mockRejectedValueOnce(new ApiError(503, 'STUDY_BUSY', 'The study is busy', 2))
        .mockResolvedValueOnce(assignment())
      const joined = joinStudy(OPEN, {})
      await vi.advanceTimersByTimeAsync(1_999)
      expect(assign).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      await expect(joined).resolves.toMatchObject({ assignment: { participantId: 'p-0123456789abcdef0123' } })
      expect(assign).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

