import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './client'
import {
  assignResearchExperimentParticipant,
  downloadPersonalData,
  downloadResearchExperimentExport,
  downloadSharedResearchDatasetExport,
  getRelated,
  getResearchExperimentByCode,
  getResearchExperimentProgress,
  getResearchExperimentTable,
  getSharedResearchDatasetTable,
  patchResearchExperiment,
  rankResearchExperiment,
  register,
  submitResearchExperimentQuestionnaire,
} from './endpoints'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('./client', async (importOriginal) => {
  const original = await importOriginal<typeof import('./client')>()
  return {
    ...original,
    startSession: vi.fn(),
    api: {
      get: vi.fn(),
      post: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      del: vi.fn(),
      upload: vi.fn(),
      download: vi.fn(),
    },
  }
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.post).mockResolvedValue({ accessToken: 't', user: {} })
  vi.mocked(api.get).mockResolvedValue({ items: [] })
})

describe('personal-data export (GET /account/export)', () => {
  it('accepts a complete file only: one cut short mid-stream lacks the final "complete": true', async () => {
    const complete = { blob: new Blob(['{"format":"yourexperimenthub-personal-data","research":{},"complete":true}']), filename: 'personal-data.json' }
    vi.mocked(api.download).mockResolvedValueOnce(complete)
    await expect(downloadPersonalData()).resolves.toBe(complete)
    vi.mocked(api.download).mockResolvedValueOnce({ blob: new Blob(['{"format":"yourexperimenthub-personal-data","comments":[{"id":"c1"']), filename: 'personal-data.json' })
    await expect(downloadPersonalData()).rejects.toThrow(/cut short/)
  })
})

describe('request payloads match API-CONTRACT.md', () => {
  it('registers a participant with credentials only, a researcher with handle and display name', async () => {
    await register({ accountType: 'participant', email: 'p@example.com', password: 'secret-123', privacyNoticeAcknowledged: true, termsVersion: TERMS_VERSION, contactAgain: true })
    expect(vi.mocked(api.post).mock.calls[0]).toEqual(['/auth/register', {
      accountType: 'participant', email: 'p@example.com', password: 'secret-123', privacyNoticeAcknowledged: true, termsVersion: TERMS_VERSION, contactAgain: true,
    }])
    await register({ accountType: 'researcher', email: 'r@example.com', password: 'secret-123', handle: 'lab', displayName: 'Lab', privacyNoticeAcknowledged: true, termsVersion: TERMS_VERSION })
    expect(vi.mocked(api.post).mock.calls[1]![1]).toEqual({
      accountType: 'researcher', email: 'r@example.com', password: 'secret-123', handle: 'lab', displayName: 'Lab', privacyNoticeAcknowledged: true, termsVersion: TERMS_VERSION,
    })
  })

  it('joins with the recruitment id only (no client-chosen participant id, contract C12)', async () => {
    await assignResearchExperimentParticipant('exp-1', { externalId: ' PRO-1 ', consentTextHash: 'a'.repeat(64) })
    await assignResearchExperimentParticipant('exp-1', {})
    expect(vi.mocked(api.post).mock.calls).toEqual([
      ['/research/experiments/exp-1/assignment', { externalId: 'PRO-1', consentTextHash: 'a'.repeat(64) }, undefined],
      ['/research/experiments/exp-1/assignment', {}, undefined],
    ])
    await getResearchExperimentProgress('exp 1')
    expect(vi.mocked(api.get).mock.calls[0]![0]).toBe('/research/experiments/exp%201/progress')
  })

  it('ranks without candidate ids by default and in preview mode with the arm (contract C13)', async () => {
    await rankResearchExperiment('CODE-1', { participantId: 'p-1', limit: 20 })
    await rankResearchExperiment('CODE-1', { preview: true, algorithmId: 'popularity', limit: 5, sourceVideoId: 'v-1' })
    expect(vi.mocked(api.post).mock.calls.map((call) => call[1])).toEqual([
      { participantId: 'p-1', limit: 20 },
      { limit: 5, algorithmId: 'popularity', sourceVideoId: 'v-1', preview: true },
    ])
  })

  it('submits the questionnaire with its idempotency key', async () => {
    const user = { experimentId: 'e', userId: 'p-1' }
    await submitResearchExperimentQuestionnaire('e', { user, submissionId: 'questionnaire-1', responses: [] })
    expect(vi.mocked(api.post).mock.calls[0]![1]).toEqual({ submissionId: 'questionnaire-1', user: { experimentId: 'e', userId: 'p-1' }, responses: [] })
  })

  it('pages tables with limit and cursor, owner and shared (contract C15)', async () => {
    await getResearchExperimentTable('exp-1', 'rankingEvents', { limit: 500, cursor: 'abc/=' })
    await getSharedResearchDatasetTable('ds-1', 'users', {})
    await getResearchExperimentTable('exp-1', 'interactions', { limit: 500, source: 'imported' })
    await getSharedResearchDatasetTable('ds-1', 'interactions', { cursor: 'c', source: 'runtime' })
    expect(vi.mocked(api.get).mock.calls.map((call) => call[0])).toEqual([
      '/research/experiments/exp-1/tables/rankingEvents?limit=500&cursor=abc%2F%3D',
      '/research/shared-datasets/ds-1/tables/users',
      '/research/experiments/exp-1/tables/interactions?limit=500&source=imported',
      '/research/shared-datasets/ds-1/tables/interactions?cursor=c&source=runtime',
    ])
  })

  it('downloads the server exports instead of building files in the browser', async () => {
    await downloadResearchExperimentExport('exp-1', { format: 'csv', table: 'interactions' })
    await downloadResearchExperimentExport('exp-1', { format: 'json' })
    await downloadSharedResearchDatasetExport('ds-1', { format: 'json' })
    expect(vi.mocked(api.download).mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['/research/experiments/exp-1/export?format=csv&table=interactions', 'interactions.csv'],
      ['/research/experiments/exp-1/export?format=json', 'study.json'],
      ['/research/shared-datasets/ds-1/export?format=json', 'shared-dataset.json'],
    ])
  })

  it('patches only the three safe fields and reads the participant payload without cache busting', async () => {
    vi.mocked(api.patch).mockResolvedValue({ experiment: {} })
    await patchResearchExperiment('exp-1', { status: 'archived' })
    expect(vi.mocked(api.patch).mock.calls[0]).toEqual(['/research/experiments/exp-1', { status: 'archived' }])
    await getResearchExperimentByCode('RECO-1')
    expect(vi.mocked(api.get).mock.calls[0]).toEqual(['/research/experiments/code/RECO-1', undefined])
  })

  it('reads the related videos envelope', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ items: [{ id: 'v' }] })
    expect(await getRelated('v-0')).toEqual([{ id: 'v' }])
  })
})
