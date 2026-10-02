// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import {
  ExperimentSyncConflictError,
  SaveTooLargeError,
  TableTooLargeError,
  buildExperimentDatabase,
  createExperimentCode,
  deleteExperiment,
  enrichExperimentVideosFromBackend,
  existingDatasetVideoItems,
  extractYouTubeId,
  awaitPendingQuestionnaire,
  flushParticipantOutbox,
  hasPendingQuestionnaire,
  impressionInteractionId,
  outboxStatus,
  isExperimentDraft,
  loadExperiments,
  loadExperimentsFromBackend,
  loadOwnedStudy,
  loadSharedDatasetRows,
  mergeEnrichedVideos,
  parseCsv,
  parseExternalVideoIds,
  parseInteractionRows,
  readAllTableRows,
  readStudyVideoRows,
  recordExperimentInteraction,
  recordExperimentQuestionnaireResponses,
  safeExternalStreamUrl,
  saveExperiments,
  syncConflictKind,
  updateExperiment,
  upsertExperiment,
  validateInteractionImport,
  youtubeEmbedUrl,
  type ExperimentDraft,
  type ExperimentInteractionRow,
  type ExperimentUserRow,
  type ExperimentVideoRow,
  type StudyParticipantIdentity,
} from './experiments'
import { normalizeExperimentDraft } from './experiments/drafts'
import { SAVE_GATE_MIN_BYTES, buildSaveBody, mergeRecentExperiments, putWithBusyRetry, toSaveDraft } from './experiments/sync'
import { buildExperimentDatabaseFromExistingDataset } from './experiments/database'
import { labelPlatformVideoSelection, parsePlatformVideoSelection, serializePlatformVideoSelection } from './experiments/videoSources'
import { resetParticipantOutbox } from './experiments/outbox'
import { EXPERIMENT_SAVE_FIELDS, PARTICIPANT_LIMITS, SYNC_LIMITS } from './experimentContract'

vi.mock('../api/endpoints', () => ({
  appendResearchExperimentInteraction: vi.fn(),
  deleteResearchExperiment: vi.fn(),
  enrichResearchExperimentVideos: vi.fn(),
  getResearchExperimentByCode: vi.fn(),
  getResearchExperimentDatabase: vi.fn(),
  getResearchExperimentTable: vi.fn(),
  getSharedResearchDatasetDatabase: vi.fn(),
  getSharedResearchDatasetTable: vi.fn(),
  listAllMyResearchExperiments: vi.fn(),
  patchResearchExperiment: vi.fn(),
  rankResearchExperiment: vi.fn(),
  saveResearchExperimentDatabase: vi.fn(),
  submitResearchExperimentQuestionnaire: vi.fn(),
}))

const YT = 'dQw4w9WgXcQ'

function draft(overrides: Partial<ExperimentDraft> = {}): ExperimentDraft {
  return {
    id: 'exp-1',
    researcherId: 'r1',
    code: 'TEST-ABC234',
    name: 'Test study',
    status: 'draft',
    experimentPurpose: 'recommender',
    trainingVideoSelection: 'random',
    trainingVideoIds: '',
    participantInstructions: '', consentText: '', consentTextHash: '', completionUrl: '',
    datasetMode: 'videoIds',
    datasetName: 'dataset',
    videoIds: YT,
    interactions: '',
    metadata: '',
    videoFormat: 'long',
    userIds: '',
    participantMode: 'openCode',
    participantEmails: [],
    openRouterModel: '',
    syntheticPersonas: [],
    syntheticSystemPrompt: '',
    syntheticChoicePrompt: '',
    syntheticDecisionPrompt: '',
    syntheticQuestionnairePrompt: '',
    algorithms: ['popularity'],
    publishedAlgorithms: [],
    algorithmAssignmentMode: 'roundRobin',
    customAlgorithmName: '',
    customAlgorithmCode: '',
    customAlgorithmMode: 'function',
    customProjectFiles: {},
    customProjectEnvironmentId: '',
    participantLanguage: 'en',
    preFilterMethods: [],
    postFilterMethods: [],
    customPreFilterName: '',
    customPreFilterCode: '',
    customPostFilterName: '',
    customPostFilterCode: '',
    shareAlgorithm: false,
    trainBeforeStart: false,
    warmupInteractions: 0,
    warmupVideoIds: '',
    warmupMinWatchSeconds: 5,
    feedbackTypes: ['rating'],
    interactionDepth: 5,
    recommendationLimit: 5,
    endFormEnabled: false,
    questions: [],
    shareData: false,
    shareDataOnPublish: false,
    participantCount: 0,
    syncVersion: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function videoRow(overrides: Partial<ExperimentVideoRow>): ExperimentVideoRow {
  return {
    experimentId: 'exp-1',
    videoId: YT,
    source: 'youtube',
    sourceId: YT,
    title: 'Video',
    url: '',
    providerUrl: '',
    thumbnailUrl: '',
    description: '',
    channelTitle: '',
    publishedAt: '',
    durationSeconds: 0,
    viewCount: '',
    likeCount: '',
    commentCount: '',
    tags: '',
    metadataJson: '',
    enrichmentStatus: 'pending',
    enrichedAt: '',
    enrichmentError: '',
    datasetName: 'dataset',
    position: 1,
    playable: true,
    inDataset: true,
    ...overrides,
  }
}

function outboxKeys(): string[] {
  return Object.keys(localStorage).filter((item) => item.startsWith('yeh.research.outbox.'))
}

beforeEach(() => {
  // vi.fn() state persists across tests in Vitest 4; reset calls and implementations explicitly.
  vi.resetAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('yeh.activeAccountId', 'r1')
})

describe('parseCsv', () => {
  it('handles quoted commas, escaped quotes, CRLF and blank lines', () => {
    const rows = parseCsv('a,b\r\n1,"x, y"\r\n\r\n2,"he said ""hi"""\n')
    expect(rows).toEqual([
      ['a', 'b'],
      ['1', 'x, y'],
      ['2', 'he said "hi"'],
    ])
  })

  it('keeps newlines inside quoted fields and trims cells', () => {
    expect(parseCsv('id, text\n1 ,"line1\nline2"')).toEqual([['id', 'text'], ['1', 'line1\nline2']])
  })
})

describe('validateInteractionImport', () => {
  it('reports missing and duplicate columns', () => {
    expect(validateInteractionImport('user_id,foo\nP1,x').errors).toEqual(['Missing required columns: video_id, event_type.'])
    expect(validateInteractionImport('user_id,video_id,event_type,User ID\nP1,v,rating,P1').errors).toEqual(['Duplicate CSV column: userid.'])
    expect(validateInteractionImport('').errors).toEqual(['The feedback CSV is empty.'])
  })

  it('validates rows and summarises a good file', () => {
    const bad = validateInteractionImport('interaction_id,user_id,video_id,event_type\ni1,P1,,rating\ni1,P2,v1,click\ni1,P3,v1,click')
    expect(bad.valid).toBe(false)
    expect(bad.errors).toEqual(['Row 2 is missing video_id.', 'Row 4 repeats interaction_id "i1".'])

    const good = validateInteractionImport('user_id,video_id,event_type,rating\nP1,v1,rating,4\nP2,v1,click,\n')
    expect(good).toEqual({ valid: true, rowCount: 2, userCount: 2, videoCount: 1, errors: [] })
  })

  it('refuses the youtube: form of a video id and counts videos by their study id', () => {
    const prefixed = validateInteractionImport([
      'user_id,video_id,event_type,recommended_video_ids',
      `P1,youtube:${YT},click,`,
      `P2,${YT},impression,${YT}| YouTube:${YT}`,
      `P3,${YT},click,${YT}`,
    ].join('\n'))
    expect(prefixed.valid).toBe(false)
    expect(prefixed.errors).toEqual([
      `Row 2 names a video as "youtube:${YT}"; use the bare 11-character YouTube id or the video URL.`,
      `Row 3 names a video as "YouTube:${YT}"; use the bare 11-character YouTube id or the video URL.`,
    ])
    // A URL and the bare id name the same video.
    const same = validateInteractionImport(`user_id,video_id,event_type\nP1,${YT},click\nP2,https://youtu.be/${YT},click`)
    expect(same).toMatchObject({ valid: true, videoCount: 1 })
  })
})

describe('parseInteractionRows', () => {
  it('infers columns from common header aliases and keeps extra columns as metadata', () => {
    const rows = parseInteractionRows(
      'participant,item,score,dwell_time_seconds,cohort\nP1,dQw4w9WgXcQ,4,2.5,A\n',
      draft(),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      userId: 'P1',
      videoId: YT,
      eventType: 'rating',
      rating: '4',
      watchTimeMs: '2500',
      source: 'imported',
      interactionId: 'imported-1',
    })
    expect(JSON.parse(rows[0]!.metadata)).toEqual({ cohort: 'A' })
  })

  it('maps like/dislike event types with generic values and positional rows without a header', () => {
    const liked = parseInteractionRows('user_id,video_id,event_type,feedback_value\nP1,v1,like,true', draft())
    expect(liked[0]).toMatchObject({ eventType: 'like', liked: 'true' })
    expect(JSON.parse(liked[0]!.metadata)).toEqual({ feedbackValue: 'true' })

    const positional = parseInteractionRows('P2,v9,3\nP3,,1', draft())
    expect(positional).toHaveLength(1)
    expect(positional[0]).toMatchObject({ userId: 'P2', videoId: 'v9', eventType: 'rating', rating: '3' })
  })

  it('names every video by its study video id, the id of the row the save creates for it', () => {
    const csv = [
      'user_id,video_id,event_type,recommended_video_ids',
      `P1,https://youtu.be/${YT},click,https://www.youtube.com/watch?v=${YT}| https://cdn.example/a.mp4 |`,
      'P2,https://cdn.example/a.mp4,rating,',
      'P3,item-42,rating,item-42',
    ].join('\n')
    const rows = parseInteractionRows(csv, draft())
    expect(rows.map((row) => [row.videoId, row.recommendedVideoIds])).toEqual([
      [YT, `${YT}|direct:https://cdn.example/a.mp4`],
      ['direct:https://cdn.example/a.mp4', ''],
      ['item-42', 'item-42'],
    ])
    const database = buildExperimentDatabase(draft({ datasetMode: 'interactions', videoIds: '', interactions: csv }))
    expect(database.videos.map((video) => [video.videoId, video.source])).toEqual([
      [YT, 'youtube'],
      ['direct:https://cdn.example/a.mp4', 'directUrl'],
      ['unsupported:2:item-42', 'unsupported'],
    ])
    const videoIds = new Set(database.videos.map((video) => video.videoId))
    expect(database.interactions.slice(0, 2).every((row) => videoIds.has(row.videoId))).toBe(true)
  })

  it('feeds the save payload: videos come from the interactions, users only from the imported participant list', () => {
    const database = buildExperimentDatabase(draft({ datasetMode: 'interactions', videoIds: '', interactions: 'user_id,video_id,event_type\nP1,dQw4w9WgXcQ,click' }))
    // One id per YouTube video everywhere: the bare id the API keeps in interactions.
    expect(database.videos.map((video) => video.videoId)).toEqual([YT])
    expect(database.interactions[0]!.videoId).toBe(YT)
    expect(database.users).toEqual([])
    expect(database.interactions).toHaveLength(1)
    expect(database.interactions[0]).toMatchObject({ source: 'imported', userId: 'P1' })
    // Only researcher imports are client rows (contract C15): the server derives arm and question rows.
    expect(Object.keys(database).sort()).toEqual(['interactions', 'users', 'videos'])

    const withParticipants = buildExperimentDatabase(draft({ userIds: 'participant_id,algorithm_id\nP9,popularity', algorithmAssignmentMode: 'manual' }))
    expect(withParticipants.users).toEqual([expect.objectContaining({ userId: 'P9', source: 'imported', algorithmId: 'popularity', assignmentSource: 'manual' })])
  })
})

describe('video identifiers and embed URLs', () => {
  it('extracts YouTube ids from ids and URL forms only', () => {
    expect(extractYouTubeId(YT)).toBe(YT)
    expect(extractYouTubeId(`https://www.youtube.com/watch?v=${YT}&t=1`)).toBe(YT)
    expect(extractYouTubeId(`https://youtu.be/${YT}`)).toBe(YT)
    expect(extractYouTubeId(`https://youtube.com/shorts/${YT}`)).toBe(YT)
    expect(extractYouTubeId('https://vimeo.com/12345')).toBeNull()
    expect(extractYouTubeId('javascript:alert(1)')).toBeNull()
  })

  it('classifies pasted lines and never accepts non-http schemes as streams', () => {
    const items = parseExternalVideoIds([
      `${YT} | Title`,
      'https://cdn.example/a.mp4',
      'javascript:alert(1)',
      'data:video/mp4;base64,AAAA.mp4',
    ].join('\n'))
    expect(items.map((item) => item.source)).toEqual(['youtube', 'directUrl', 'unsupported', 'unsupported'])
    expect(items.map((item) => item.id)).toEqual([YT, 'direct:https://cdn.example/a.mp4', 'unsupported:2:javascript:alert(1)', 'unsupported:3:data:video/mp4;base64'])
    expect(items[0]!.embedUrl).toBe(`https://www.youtube-nocookie.com/embed/${YT}?rel=0&playsinline=1`)
    expect(items[0]!.title).toBe('Title')
    expect(items[1]!.streamUrl).toBe('https://cdn.example/a.mp4')
    // A study video id names the same video it was derived from; `youtube:<id>` names none.
    expect(parseExternalVideoIds(`direct:https://cdn.example/a.mp4\nyoutube:${YT}`).map((item) => [item.id, item.source, item.streamUrl])).toEqual([
      ['direct:https://cdn.example/a.mp4', 'directUrl', 'https://cdn.example/a.mp4'],
      [`unsupported:1:youtube:${YT}`, 'unsupported', null],
    ])
  })

  it('builds embed URLs exclusively from validated ids on the fixed origin', () => {
    const url = youtubeEmbedUrl(YT, { autoplay: '1', origin: 'https://study.example' })
    expect(url?.startsWith(`https://www.youtube-nocookie.com/embed/${YT}?`)).toBe(true)
    expect(url).toContain('autoplay=1')
    expect(youtubeEmbedUrl('javascript:alert(1)')).toBeNull()
    expect(youtubeEmbedUrl(`${YT}/../evil`)).toBeNull()
    expect(youtubeEmbedUrl('')).toBeNull()
  })

  it('accepts only http(s) direct stream URLs', () => {
    expect(safeExternalStreamUrl('https://cdn.example/v.mp4')).toBe('https://cdn.example/v.mp4')
    expect(safeExternalStreamUrl('javascript:alert(1)')).toBeNull()
    expect(safeExternalStreamUrl('data:text/html,hi')).toBeNull()
    expect(safeExternalStreamUrl('not a url')).toBeNull()
    expect(safeExternalStreamUrl(null)).toBeNull()
  })

  it('rebuilds dataset embeds from ids and drops tampered stored URLs', () => {
    const items = existingDatasetVideoItems([
      videoRow({ url: 'javascript:alert(1)', providerUrl: 'javascript:alert(1)', thumbnailUrl: 'javascript:alert(2)' }),
      videoRow({ videoId: 'bad', sourceId: 'bad', url: 'javascript:alert(1)', position: 2 }),
      videoRow({ videoId: 'direct:x', source: 'directUrl', sourceId: 'javascript:alert(1)', url: 'javascript:alert(1)', position: 3 }),
      videoRow({ videoId: 'direct:ok', source: 'directUrl', sourceId: 'https://cdn.example/ok.mp4', url: 'https://cdn.example/ok.mp4', position: 4 }),
      videoRow({ videoId: 'platform-feed', source: 'platform', sourceId: 'platform-feed', position: 0 }),
    ])
    expect(items.map((item) => item.embedUrl)).toEqual([
      `https://www.youtube-nocookie.com/embed/${YT}?rel=0&playsinline=1`,
      null,
      null,
      null,
    ])
    expect(items.map((item) => item.streamUrl)).toEqual([null, null, null, 'https://cdn.example/ok.mp4'])
    expect(items.map((item) => item.playable)).toEqual([true, false, false, true])
    expect(items[0]!.thumbnailUrl).toBe(`https://i.ytimg.com/vi/${YT}/hqdefault.jpg`)
  })
})

describe('createExperimentCode', () => {
  it('derives a 4-letter prefix and a 6-character unbiased suffix', () => {
    expect(createExperimentCode('My Study 2026')).toMatch(/^MYST-[A-HJ-NP-Z2-9]{6}$/)
    expect(createExperimentCode('')).toMatch(/^XXXX-[A-HJ-NP-Z2-9]{6}$/)
    expect(createExperimentCode('Same')).not.toBe(createExperimentCode('Same'))
  })

  it('transliterates accented and special Latin letters instead of dropping them', () => {
    expect(createExperimentCode('Étude sur les vidéos')).toMatch(/^ETUD-/)
    expect(createExperimentCode('Straße')).toMatch(/^STRA-/)
    expect(createExperimentCode('ß test')).toMatch(/^SSTE-/)
    expect(createExperimentCode('Ærø')).toMatch(/^AERO-/)
    expect(createExperimentCode('Łódź')).toMatch(/^LODZ-/)
    expect(createExperimentCode('Ñu')).toMatch(/^NUXX-/)
    // Scripts without a Latin spelling still fall back to the padding.
    expect(createExperimentCode('日本')).toMatch(/^XXXX-/)
  })
})

function tablePage<T>(items: T[], nextCursor: string | null = null, total = items.length) {
  return { items, nextCursor, total }
}

function userRow(overrides: Partial<ExperimentUserRow>): ExperimentUserRow {
  return {
    experimentId: 'exp-1',
    userId: 'P1',
    source: 'imported',
    profile: '',
    contactAgain: false,
    algorithmId: '',
    assignmentSource: 'unassigned',
    joinedAt: '',
    ...overrides,
  }
}

function interactionRow(overrides: Partial<ExperimentInteractionRow>): ExperimentInteractionRow {
  return {
    experimentId: 'exp-1',
    interactionId: 'i-1',
    userId: 'P1',
    videoId: YT,
    eventType: 'click',
    rating: '',
    liked: '',
    watchTimeMs: '',
    algorithmId: '',
    rank: '',
    recommendationSetId: '',
    recommendedVideoIds: '',
    recommendationLatencyMs: '',
    textFeedback: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    source: 'imported',
    metadata: '',
    ...overrides,
  }
}

describe('loadExperimentsFromBackend', () => {
  it('replaces the local list cache with the server list (draft summaries)', async () => {
    saveExperiments([draft({ id: 'stale', syncVersion: 2 })], 'r1')
    const summary = { ...draft({ id: 'srv', syncVersion: 7 }) } as Partial<ExperimentDraft>
    delete summary.videoIds
    delete summary.interactions
    delete summary.metadata
    delete summary.userIds
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([summary as ExperimentDraft, { id: 'broken' } as ExperimentDraft])

    const experiments = await loadExperimentsFromBackend('r1')
    expect(experiments.map((experiment) => [experiment.id, experiment.syncVersion])).toEqual([['srv', 7]])
    expect(experiments[0]).toMatchObject({ videoIds: '', interactions: '', userIds: '' })
    expect(loadExperiments('r1').map((experiment) => experiment.id)).toEqual(['srv'])
    expect(vi.mocked(endpoints.saveResearchExperimentDatabase)).not.toHaveBeenCalled()
  })
})

describe('upsertExperiment / updateExperiment / deleteExperiment', () => {
  it('creates with every import and the status; echoes syncVersion', async () => {
    const save = vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 1, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    const { experiment: saved } = await upsertExperiment(draft({ syncVersion: 0, participantLanguage: 'fr' }), 'r1', { saved: null })
    const body = save.mock.calls[0]![1]
    expect(body.experiment.syncVersion).toBe(0)
    expect(body.experiment.participantLanguage).toBe('fr')
    // The strict save schema: exactly the writable fields, no server-owned ones.
    expect(Object.keys(body.experiment)).toEqual([...EXPERIMENT_SAVE_FIELDS])
    for (const serverOwned of ['researcherId', 'syntheticRunStatus', 'participantCount', 'createdAt', 'updatedAt', 'shareData', 'shareAlgorithm']) {
      expect(body.experiment).not.toHaveProperty(serverOwned)
    }
    expect(Object.keys(body.database).sort()).toEqual(['interactions', 'users', 'videos'])
    expect(body.database.videos!.map((video) => video.videoId)).toEqual([YT])
    // Identity only: the server owns the enrichment (REVIEW-3 C7).
    expect(Object.keys(body.database.videos![0]!).sort()).toEqual(['datasetName', 'inDataset', 'playable', 'position', 'providerUrl', 'source', 'sourceId', 'thumbnailUrl', 'title', 'url', 'videoId'])
    expect(saved.syncVersion).toBe(1)
    expect(loadExperiments('r1')[0]?.syncVersion).toBe(1)
  })

  it('saves an existing study without status (PATCH only) and only the imports that changed', async () => {
    const save = vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 4, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    const stored = draft({ syncVersion: 3, userIds: 'P1' })
    await upsertExperiment({ ...stored, name: 'Renamed' }, 'r1', { saved: stored })
    let body = save.mock.calls[0]![1]
    expect(body.experiment).not.toHaveProperty('status')
    for (const raw of ['videoIds', 'interactions', 'metadata', 'userIds']) expect(body.experiment).not.toHaveProperty(raw)
    expect(body.experiment.name).toBe('Renamed')
    // A name change sends no table at all (the server keeps them).
    expect(body.database).toEqual({})

    await upsertExperiment({ ...stored, userIds: 'P1\nP2' }, 'r1', { saved: stored })
    body = save.mock.calls[1]![1]
    expect(body.experiment.userIds).toBe('P1\nP2')
    expect(Object.keys(body.database)).toEqual(['users'])
    expect(body.database.users!.map((user) => user.userId)).toEqual(['P1', 'P2'])
  })

  it('takes the status the server kept: a save never unpublishes a published study', async () => {
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 9, status: 'published', createdAt: 'x', updatedAt: 'x', warnings: [{ code: 'GUESSABLE_PARTICIPANT_IDS', message: 'Guessable ids' }] })
    const stored = draft({ status: 'draft', syncVersion: 8 })
    const result = await upsertExperiment(stored, 'r1', { saved: stored })
    expect(result.experiment.status).toBe('published')
    expect(result.warnings).toEqual([{ code: 'GUESSABLE_PARTICIPANT_IDS', message: 'Guessable ids' }])
    expect(loadExperiments('r1')[0]?.status).toBe('published')
  })

  it('creates an existing-dataset study with the shared rows (enrichment copied), identities only when too large (REVIEW-3 C7)', async () => {
    const save = vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 1, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    const enriched = videoRow({ videoId: 'v-1', source: 'platform', sourceId: 'v-1', metadataJson: '{"k":1}', enrichmentStatus: 'complete', description: 'd'.repeat(5_000), position: 1 })
    const source = {
      videos: [enriched],
      users: [userRow({ userId: 'P1', algorithmId: 'popularity' }), userRow({ userId: 'bot', source: 'synthetic' })],
      interactions: [interactionRow({ interactionId: 'imp-1' })],
    }
    await upsertExperiment(draft({ datasetMode: 'existing', videoIds: '', syncVersion: 0 }), 'r1', { saved: null, source })
    let database = save.mock.calls[0]![1].database
    expect(database.videos).toEqual([expect.objectContaining({ videoId: 'v-1', metadataJson: '{"k":1}', enrichmentStatus: 'complete' })])
    // The save's row shapes: imported participants and interactions carry no source (the server stores them as imports).
    expect(database.users).toEqual([{ userId: 'P1', profile: '', algorithmId: 'popularity', assignmentSource: 'unassigned', joinedAt: '' }])
    expect(database.interactions!.map((row) => row.interactionId)).toEqual(['imp-1'])
    expect(database.interactions![0]).not.toHaveProperty('source')
    expect(database.interactions![0]).not.toHaveProperty('experimentId')

    const limits = SYNC_LIMITS as { maxBodyBytes: number }
    const original = limits.maxBodyBytes
    try {
      // Full rows over the limit: the video rows go as identities (the new study re-enriches).
      const fullBytes = new TextEncoder().encode(JSON.stringify(save.mock.calls[0]![1])).length
      limits.maxBodyBytes = fullBytes - 1_000
      await upsertExperiment(draft({ datasetMode: 'existing', videoIds: '', syncVersion: 0 }), 'r1', { saved: null, source })
      database = save.mock.calls[1]![1].database
      expect(database.videos![0]).not.toHaveProperty('description')
      expect(database.videos![0]).not.toHaveProperty('metadataJson')
      // Still over the limit: nothing is sent, the error says why.
      limits.maxBodyBytes = 500
      await expect(upsertExperiment(draft({ datasetMode: 'existing', videoIds: '', syncVersion: 0 }), 'r1', { saved: null, source }))
        .rejects.toBeInstanceOf(SaveTooLargeError)
      expect(save).toHaveBeenCalledTimes(2)
    } finally {
      limits.maxBodyBytes = original
    }
  })

  it('edits an existing-dataset study without reading its rows; a changed warm-up list re-sends every video as an identity', async () => {
    const save = vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 3, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    const readStoredVideos = vi.fn(async () => [videoRow({ videoId: 'v-1', source: 'platform', sourceId: 'v-1', metadataJson: '{"k":1}', position: 1 })])
    const stored = draft({ datasetMode: 'existing', videoIds: '', syncVersion: 2 })
    await upsertExperiment({ ...stored, name: 'Renamed' }, 'r1', { saved: stored, readStoredVideos })
    expect(readStoredVideos).not.toHaveBeenCalled()
    expect(save.mock.calls[0]![1].database).toEqual({})

    await upsertExperiment({ ...stored, warmupVideoIds: YT }, 'r1', { saved: stored, readStoredVideos })
    expect(readStoredVideos).toHaveBeenCalledTimes(1)
    const videos = save.mock.calls[1]![1].database.videos!
    expect(videos.map((video) => video.videoId)).toEqual(['v-1', YT])
    expect(videos[0]).not.toHaveProperty('metadataJson')
  })

  it('re-sends every import when an existing draft is rebuilt on a newly picked shared dataset', async () => {
    const save = vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 3, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    const stored = draft({ datasetMode: 'videoIds', syncVersion: 2 })
    const source = { videos: [videoRow({ videoId: 'shared-1', source: 'platform', sourceId: 'shared-1', position: 1 })], users: [], interactions: [interactionRow({ interactionId: 'imp-9' })] }
    await upsertExperiment({ ...stored, datasetMode: 'existing', videoIds: '' }, 'r1', { saved: stored, source })
    const body = save.mock.calls[0]![1]
    expect(body.experiment).not.toHaveProperty('status')
    expect(body.database.videos!.map((video) => video.videoId)).toEqual(['shared-1'])
    expect(body.database.interactions!.map((row) => row.interactionId)).toEqual(['imp-9'])
    expect(body.database.users).toEqual([])
  })

  it('retries a save the server is too busy to parse (503 SAVE_BUSY), after Retry-After', async () => {
    vi.useFakeTimers()
    try {
      const save = vi.mocked(endpoints.saveResearchExperimentDatabase)
        .mockRejectedValueOnce(new ApiError(503, 'SAVE_BUSY', 'busy', 2))
        .mockResolvedValue({ syncVersion: 1, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
      const onBusyRetry = vi.fn()
      const pending = upsertExperiment(draft({ syncVersion: 0 }), 'r1', { saved: null, onBusyRetry })
      await vi.advanceTimersByTimeAsync(1_900)
      expect(save).toHaveBeenCalledTimes(1)
      expect(onBusyRetry).toHaveBeenCalledWith(2, 1)
      await vi.advanceTimersByTimeAsync(200)
      await expect(pending).resolves.toMatchObject({ experiment: { syncVersion: 1 } })
      expect(save).toHaveBeenCalledTimes(2)
      // The same body again.
      expect(save.mock.calls[1]![1]).toEqual(save.mock.calls[0]![1])
    } finally {
      vi.useRealTimers()
    }
  })

  it('classifies 409 answers by error code (contract C11/C14), never by message text', async () => {
    expect(syncConflictKind('CONFLICT')).toBe('version')
    expect(syncConflictKind('CODE_TAKEN')).toBe('code')
    expect(syncConflictKind('EXPERIMENT_LOCKED')).toBe('locked')
    expect(syncConflictKind('SOMETHING_ELSE')).toBe('version')
    const create = { saved: null }

    vi.mocked(endpoints.saveResearchExperimentDatabase).mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', 'That study code is already in use'),
    )
    await expect(upsertExperiment(draft(), 'r1', create)).rejects.toMatchObject({ name: 'ExperimentSyncConflictError', kind: 'version' })
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockRejectedValueOnce(
      new ApiError(409, 'CODE_TAKEN', 'That study code is already in use'),
    )
    const codeConflict = await upsertExperiment(draft(), 'r1', create).catch((error: unknown) => error)
    expect(codeConflict).toBeInstanceOf(ExperimentSyncConflictError)
    expect((codeConflict as ExperimentSyncConflictError).kind).toBe('code')
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockRejectedValueOnce(
      new ApiError(409, 'EXPERIMENT_LOCKED', 'Structural synchronization is locked after data collection starts.'),
    )
    await expect(upsertExperiment(draft(), 'r1', create)).rejects.toMatchObject({ kind: 'locked' })
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockRejectedValueOnce(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'too large'))
    await expect(upsertExperiment(draft(), 'r1', create)).rejects.toBeInstanceOf(SaveTooLargeError)
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'boom'))
    await expect(upsertExperiment(draft(), 'r1', create)).rejects.toBeInstanceOf(ApiError)
  })

  it('patches with the strict body and drops a copy deleted elsewhere', async () => {
    saveExperiments([draft({ id: 'a', syncVersion: 1 })], 'r1')
    const patch = vi.mocked(endpoints.patchResearchExperiment).mockResolvedValueOnce({ experiment: draft({ id: 'a', syncVersion: 2, shareData: true }) })
    const updated = await updateExperiment('r1', 'a', { shareData: true })
    expect(patch.mock.calls[0]).toEqual(['a', { status: undefined, shareData: true, shareAlgorithm: undefined }])
    expect(updated).toMatchObject({ id: 'a', syncVersion: 2, shareData: true })

    vi.mocked(endpoints.patchResearchExperiment).mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', 'Experiment not found'))
    await expect(updateExperiment('r1', 'a', { status: 'archived' })).rejects.toThrow('no longer exists')
    expect(loadExperiments('r1')).toEqual([])
  })

  it('awaits the server before forgetting a local copy', async () => {
    saveExperiments([draft({ id: 'keep', syncVersion: 1 }), draft({ id: 'gone', syncVersion: 1 })], 'r1')
    vi.mocked(endpoints.deleteResearchExperiment).mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'boom'))
    await expect(deleteExperiment('r1', 'keep')).rejects.toBeInstanceOf(ApiError)
    expect(loadExperiments('r1').map((experiment) => experiment.id).sort()).toEqual(['gone', 'keep'])

    vi.mocked(endpoints.deleteResearchExperiment).mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', 'Experiment not found'))
    await deleteExperiment('r1', 'gone')
    expect(loadExperiments('r1').map((experiment) => experiment.id)).toEqual(['keep'])
  })
})

describe('owner study summary and paged tables (contract C15)', () => {
  it('loads the complete draft, the definition tables and the counts', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue({
      experiment: draft({ videoIds: YT, syncVersion: 3 }),
      database: {
        experiment: { id: 'exp-1', code: 'TEST-ABC234', name: 'Test study', status: 'draft', datasetMode: 'videoIds', videoFormat: 'long', preFilterMethods: [], postFilterMethods: [], customPreFilterName: '', customPostFilterName: '', createdAt: 'x', updatedAt: 'x' },
        videos: [],
        algorithms: [],
        feedbackQuestions: [],
      },
      counts: { videos: 1, users: 2, interactions: 3, questionnaireResponses: 0, syntheticLlmCalls: 0, rankingEvents: -4 } as never, unavailableVideos: [],
    })
    const study = await loadOwnedStudy('exp-1', 'r1')
    expect(study?.experiment).toMatchObject({ id: 'exp-1', videoIds: YT, syncVersion: 3 })
    expect(study?.counts).toEqual({ videos: 1, users: 2, interactions: 3, questionnaireResponses: 0, syntheticLlmCalls: 0, rankingEvents: 0 })
    expect(loadExperiments('r1').map((experiment) => experiment.id)).toEqual(['exp-1'])
  })

  it('reads every video row of a study page by page (the identities an existing-dataset edit re-sends)', async () => {
    const table = vi.mocked(endpoints.getResearchExperimentTable)
    table.mockImplementation(async (_id, _name, params) => (params?.cursor
      ? tablePage([videoRow({ videoId: 'v-2' })], null, 2)
      : tablePage([videoRow({ videoId: 'v-1' })], 'next', 2)) as never)
    const rows = await readStudyVideoRows('exp-1')
    expect(rows.map((video) => video.videoId)).toEqual(['v-1', 'v-2'])
    expect(table.mock.calls.map((call) => call[2])).toEqual([{ cursor: null, limit: 500 }, { cursor: 'next', limit: 500 }])
  })

  it('builds on a shared dataset without its synthetic participants or their interactions', async () => {
    const table = vi.mocked(endpoints.getSharedResearchDatasetTable)
    table.mockImplementation(async (_id, name, params) => {
      if (name === 'videos') return tablePage([videoRow({ videoId: 'v-1' })]) as never
      if (name === 'users') {
        return tablePage([
          userRow({ userId: 'participant-a', source: 'imported' }),
          userRow({ userId: 'participant-b', source: 'open' }),
          userRow({ userId: 'participant-s', source: 'synthetic' }),
        ]) as never
      }
      if (params?.source === 'imported') return tablePage([interactionRow({ interactionId: 'i-1', userId: 'participant-a', source: 'imported' })]) as never
      if (params?.source === 'runtime') {
        return tablePage([
          interactionRow({ interactionId: 'r-1', userId: 'participant-b', source: 'runtime' }),
          // Defensive: a row of a dropped synthetic participant is never copied.
          interactionRow({ interactionId: 'r-2', userId: 'participant-s', source: 'runtime' }),
        ]) as never
      }
      return tablePage([interactionRow({ interactionId: 's-1', userId: 'participant-s', source: 'synthetic' })]) as never
    })
    const rows = await loadSharedDatasetRows('shared-1')
    expect(rows.users.map((user) => user.userId)).toEqual(['participant-a', 'participant-b'])
    expect(rows.interactions.map((row) => row.interactionId)).toEqual(['i-1', 'r-1'])
    // Synthetic interactions are never even read: the server filters by source.
    expect(table.mock.calls.filter((call) => call[1] === 'interactions').map((call) => call[2]?.source)).toEqual(['imported', 'runtime'])
  })

  it('refuses a table larger than one study can import and stops on a repeated cursor', async () => {
    await expect(readAllTableRows('users', async () => tablePage([1, 2, 3]), { maxRows: 2 })).rejects.toBeInstanceOf(TableTooLargeError)
    const readPage = vi.fn(async () => tablePage([1], 'same'))
    expect(await readAllTableRows('users', readPage)).toEqual([1, 1])
    expect(readPage).toHaveBeenCalledTimes(2)
  })
})

describe('participant interactions under the server identity (contract C12)', () => {
  const participant: StudyParticipantIdentity = { participantId: 'p-0123456789abcdef0123', algorithmId: 'popularity' }
  const interaction = { videoId: YT, eventType: 'rating', rating: 4 }

  beforeEach(() => resetParticipantOutbox())

  it('sends the server-assigned participant id and arm, never a client-chosen one', async () => {
    const append = vi.mocked(endpoints.appendResearchExperimentInteraction)
    append.mockResolvedValue({ saved: true, interactionId: 'x', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false })
    const result = await recordExperimentInteraction(draft(), participant, { ...interaction, algorithmId: 'something-else' })
    expect(result).toMatchObject({ syncState: 'synced', completedVideoCount: 1 })
    const payload = append.mock.calls[0]![1]
    // The participant reference only: the row's profile and consent are set at assignment.
    expect(payload.user).toEqual({ experimentId: 'exp-1', userId: participant.participantId })
    expect(payload.interaction).toMatchObject({ userId: participant.participantId, algorithmId: 'popularity', source: 'runtime', rating: '4' })
    // The client time travels in the metadata (the server stamps its own createdAt).
    expect(JSON.parse(payload.interaction.metadata)).toMatchObject({ clientCreatedAt: expect.any(String) })
    expect(outboxKeys()).toHaveLength(0)
  })

  it('uses the slate id as the impression recommendationSetId (contract C13) and a caller-given idempotency id', async () => {
    const append = vi.mocked(endpoints.appendResearchExperimentInteraction)
    append.mockResolvedValue({ saved: true, interactionId: 'x', createdAt: 'now', completedVideoCount: 0, skippedVideoCount: 0, videoPhaseComplete: false })
    const interactionId = impressionInteractionId({ participantId: participant.participantId, slateId: 'slate-uuid', videoId: 'v-1', position: 1 })
    await recordExperimentInteraction(draft(), participant, {
      interactionId,
      videoId: 'v-1',
      eventType: 'impression',
      recommendationSetId: 'slate-uuid',
      recommendedVideos: [{ videoId: 'v-1' }, { videoId: ` ${YT} ` }, { videoId: '' }],
    })
    // The slate's study video ids, as they are.
    expect(append.mock.calls[0]![1].interaction).toMatchObject({ interactionId, recommendationSetId: 'slate-uuid', recommendedVideoIds: `v-1|${YT}` })
  })

  it('derives one impression id per (participant, slate, video, position)', () => {
    const base = { participantId: 'p-1', slateId: 'slate-1', videoId: 'v-1', position: 2 }
    const id = impressionInteractionId(base)
    expect(id).toMatch(/^impression-[0-9a-f]{32}$/)
    expect(impressionInteractionId({ ...base })).toBe(id)
    for (const other of [{ participantId: 'p-2' }, { slateId: 'slate-2' }, { videoId: 'v-2' }, { position: 3 }]) {
      expect(impressionInteractionId({ ...base, ...other })).not.toBe(id)
    }
    expect(id.length).toBeLessThanOrEqual(PARTICIPANT_LIMITS.interactionIdMaxLength)
  })

  it('keeps an event queued on this device when the server is unreachable and delivers it later', async () => {
    const append = vi.mocked(endpoints.appendResearchExperimentInteraction)
    append.mockRejectedValue(new TypeError('Failed to fetch'))
    const result = await recordExperimentInteraction(draft(), participant, interaction)
    expect(result.syncState).toBe('queued')
    expect(outboxKeys()).toHaveLength(1)
    append.mockResolvedValue({ saved: true, interactionId: 'x', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false })
    const drained = await flushParticipantOutbox(1_000)
    expect(drained).toMatchObject({ drained: true, pending: 0 })
    expect(outboxKeys()).toHaveLength(0)
    // The re-send carries the same interactionId: the server stores it once.
    expect(append.mock.calls[1]![1].interaction.interactionId).toBe(append.mock.calls[0]![1].interaction.interactionId)
  })

  it('drops (and counts) a row the server refuses for good instead of retrying it', async () => {
    vi.mocked(endpoints.appendResearchExperimentInteraction).mockRejectedValue(new ApiError(400, 'VALIDATION', 'Interactions may only reference videos that belong to this experiment'))
    const result = await recordExperimentInteraction(draft(), participant, interaction)
    expect(result.syncState).toBe('failed')
    expect(outboxKeys()).toHaveLength(0)
    expect(outboxStatus('exp-1')).toMatchObject({ pending: 0, dropped: 1 })
  })

  it('still delivers when browser storage refuses the outbox write', async () => {
    const append = vi.mocked(endpoints.appendResearchExperimentInteraction)
    append.mockResolvedValue({ saved: true, interactionId: 'x', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    const result = await recordExperimentInteraction(draft(), participant, interaction)
    expect(result.syncState).toBe('synced')
    expect(result.completedVideoCount).toBe(1)
    expect(append).toHaveBeenCalledTimes(1)
    setItem.mockRestore()
  })

  it('keeps an event in memory (never "saved", marked unsent) when neither storage nor the server accepts it (REVIEW-3 risk 5)', async () => {
    vi.mocked(endpoints.appendResearchExperimentInteraction).mockRejectedValue(new TypeError('Failed to fetch'))
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    const result = await recordExperimentInteraction(draft(), participant, interaction)
    expect(result.syncState).toBe('unsent')
    expect(outboxStatus('exp-1')).toMatchObject({ pending: 1, unstored: 1 })
    setItem.mockRestore()
  })
})

describe('questionnaire submission once per participant (contract C12)', () => {
  const participant: StudyParticipantIdentity = { participantId: 'p-1', algorithmId: 'popularity' }
  const answers = [{ questionId: 'q1', answerText: '', answerValue: 4 }]

  beforeEach(() => resetParticipantOutbox())

  it('sends the idempotency key through the outbox and returns the stored rows', async () => {
    const submit = vi.mocked(endpoints.submitResearchExperimentQuestionnaire).mockResolvedValue({
      responses: [{ experimentId: 'exp-1', participantId: 'p-1', questionId: 'q1', questionText: 'Q', questionType: 'likert', answerText: '4', answerValue: 4, submissionId: 'questionnaire-1', submittedAt: 'now' }],
    })
    const outcome = await recordExperimentQuestionnaireResponses(draft(), participant, answers, 'questionnaire-1')
    expect(outcome.status).toBe('submitted')
    expect(submit.mock.calls[0]![1]).toEqual({ submissionId: 'questionnaire-1', user: { experimentId: 'exp-1', userId: 'p-1' }, responses: answers })
    expect(outboxKeys()).toHaveLength(0)
  })

  it('treats 409 QUESTIONNAIRE_ALREADY_SUBMITTED as completion and a 400 as a refusal', async () => {
    vi.mocked(endpoints.submitResearchExperimentQuestionnaire).mockRejectedValue(
      new ApiError(409, 'QUESTIONNAIRE_ALREADY_SUBMITTED', 'This questionnaire has already been submitted for this participant.'),
    )
    await expect(recordExperimentQuestionnaireResponses(draft(), participant, answers, 'questionnaire-2')).resolves.toEqual({ status: 'alreadySubmitted' })
    vi.mocked(endpoints.submitResearchExperimentQuestionnaire).mockRejectedValue(new ApiError(400, 'VALIDATION', 'Answer every questionnaire question before submitting'))
    await expect(recordExperimentQuestionnaireResponses(draft(), participant, answers, 'questionnaire-3')).resolves.toMatchObject({ status: 'rejected' })
  })

  it('keeps offline answers in the outbox (pending) and completes once they are delivered', async () => {
    const submit = vi.mocked(endpoints.submitResearchExperimentQuestionnaire)
    submit.mockRejectedValue(new TypeError('Failed to fetch'))
    const outcome = await recordExperimentQuestionnaireResponses(draft(), participant, answers, 'questionnaire-4', 50)
    expect(outcome).toEqual({ status: 'pending' })
    expect(hasPendingQuestionnaire('exp-1', 'p-1')).toBe(true)
    submit.mockResolvedValue({ responses: [] })
    await expect(awaitPendingQuestionnaire(draft(), participant, 1_000)).resolves.toMatchObject({ status: 'submitted' })
    expect(hasPendingQuestionnaire('exp-1', 'p-1')).toBe(false)
  })
})

describe('enrichExperimentVideosFromBackend', () => {
  it('forces once, then loops bounded batches until nothing remains, handing over the updated rows', async () => {
    const enrich = vi.mocked(endpoints.enrichResearchExperimentVideos)
    const row = videoRow({ enrichmentStatus: 'complete', channelTitle: 'Channel' })
    enrich
      .mockResolvedValueOnce({ summary: { scanned: 25, enriched: 20, partial: 5, skipped: 0, failed: 0, remaining: 30 }, videos: [row] })
      .mockResolvedValueOnce({ summary: { scanned: 25, enriched: 25, partial: 0, skipped: 0, failed: 0, remaining: 5 }, videos: [] })
      .mockResolvedValueOnce({ summary: { scanned: 5, enriched: 4, partial: 0, skipped: 0, failed: 1, remaining: 0 }, videos: [] })
    const progress: number[] = []
    const updated: ExperimentVideoRow[] = []
    const totals = await enrichExperimentVideosFromBackend(draft(), 'key', (update, videos) => {
      progress.push(update.remaining)
      updated.push(...videos)
    })
    expect(enrich).toHaveBeenCalledTimes(3)
    expect(enrich.mock.calls.map((call) => call[1]?.force)).toEqual([true, false, false])
    expect(enrich.mock.calls.every((call) => call[1]?.limit === 25)).toBe(true)
    expect(totals).toMatchObject({ scanned: 55, enriched: 49, partial: 5, failed: 1, remaining: 0, batches: 3 })
    expect(progress).toEqual([30, 5, 0, 0])
    expect(updated).toEqual([row])
  })

  it('stops when a batch makes no progress', async () => {
    const enrich = vi.mocked(endpoints.enrichResearchExperimentVideos)
    enrich.mockResolvedValue({ summary: { scanned: 0, enriched: 0, partial: 0, skipped: 0, failed: 0, remaining: 10 }, videos: [] })
    const totals = await enrichExperimentVideosFromBackend(draft())
    expect(enrich).toHaveBeenCalledTimes(2)
    expect(totals.remaining).toBe(10)
  })

  it('merges enriched rows into the displayed ones by video id', () => {
    const shown = [{ videoId: 'a', title: 'old', viewCount: '' }, { videoId: 'b', title: 'keep', viewCount: '' }]
    const merged = mergeEnrichedVideos(shown, [videoRow({ videoId: 'a', title: 'new', viewCount: '12' })])
    expect(merged).toEqual([{ videoId: 'a', title: 'new', viewCount: '12' }, shown[1]])
  })
})

describe('draft payload validation (no compatibility with older payloads)', () => {
  it('requires the fields every current payload carries', () => {
    expect(isExperimentDraft(draft())).toBe(true)
    for (const field of ['customAlgorithmMode', 'customProjectFiles', 'customProjectEnvironmentId', 'participantLanguage', 'algorithms'] as const) {
      const stripped = { ...draft() } as Partial<ExperimentDraft>
      delete stripped[field]
      expect(isExperimentDraft(stripped), field).toBe(false)
    }
    expect(isExperimentDraft({ ...draft(), status: 'paused' })).toBe(false)
    expect(isExperimentDraft({ ...draft(), participantLanguage: 'es' })).toBe(false)
    expect(isExperimentDraft({ ...draft(), customProjectFiles: 'recommender.py' })).toBe(false)
    expect(isExperimentDraft({ ...draft(), customProjectFiles: { 'recommender.py': '' } })).toBe(true)
  })

  it('keeps project mode, sanitizes project files and keeps the environment id', () => {
    const normalized = normalizeExperimentDraft(draft({
      customAlgorithmMode: 'project',
      customAlgorithmName: 'my-project',
      customProjectFiles: { 'recommender.py': 'class Recommender: ...', 'weights.json': 7 as unknown as string },
      customProjectEnvironmentId: 'env-1',
    }))
    expect(normalized.customAlgorithmMode).toBe('project')
    expect(normalized.customProjectFiles).toEqual({ 'recommender.py': 'class Recommender: ...' })
    expect(normalized.customProjectEnvironmentId).toBe('env-1')
  })
})

describe('slim save and publish follow-ups (REVIEW-3B)', () => {
  const csv = 'participant_id,algorithm_id\nPX-7f3a9c21,popularity\nPX-0b44de98,random'

  it('re-sends the participant rows when only the assignment mode changes (N2)', async () => {
    const saved = draft({ algorithms: ['popularity', 'random'], algorithmAssignmentMode: 'roundRobin', userIds: csv, syncVersion: 2 })
    const edited = { ...saved, algorithmAssignmentMode: 'manual' as const }
    const body = await buildSaveBody(edited, { saved })
    expect(body.database.users?.map((user) => [user.userId, user.algorithmId, user.assignmentSource])).toEqual([
      ['PX-7f3a9c21', 'popularity', 'manual'],
      ['PX-0b44de98', 'random', 'manual'],
    ])
    expect(body.experiment).toHaveProperty('userIds', csv)
  })

  it('re-sends the participant rows when an arm the CSV names is added, and not when nothing they depend on changed (N2)', async () => {
    const saved = draft({ algorithms: ['popularity'], algorithmAssignmentMode: 'manual', userIds: csv, syncVersion: 2 })
    const armAdded = await buildSaveBody({ ...saved, algorithms: ['popularity', 'random'] }, { saved })
    expect(armAdded.database.users?.map((user) => user.algorithmId)).toEqual(['popularity', 'random'])
    const renamed = await buildSaveBody({ ...saved, name: 'Renamed' }, { saved })
    expect(renamed.database.users).toBeUndefined()
  })

  it('drops a warm-up video removed from an existing-dataset study instead of merging it back (R5)', async () => {
    const save = vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 4, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    const stored = draft({ datasetMode: 'existing', videoIds: '', warmupVideoIds: YT, syncVersion: 3 })
    const readStoredVideos = vi.fn(async () => [
      videoRow({ videoId: 'v-1', source: 'platform', sourceId: 'v-1', position: 1 }),
      videoRow({ videoId: YT, source: 'youtube', sourceId: YT, position: 2, inDataset: false }),
    ])
    await upsertExperiment({ ...stored, warmupVideoIds: '' }, 'r1', { saved: stored, readStoredVideos })
    expect(save.mock.calls[0]![1].database.videos!.map((video) => video.videoId)).toEqual(['v-1'])
  })

  it('keeps a dataset video in the study when the warm-up list stops naming it; only list-only videos leave (FIX-2B edge)', async () => {
    const YT2 = 'aBcDeFgHiJk'
    const YT3 = 'zYxWvUtSrQp'
    // A study built on a shared dataset holding YT and YT2; the warm-up list names YT (a dataset video) and YT3 (list only).
    const created = draft({ datasetMode: 'existing', videoIds: '', warmupVideoIds: `${YT}\n${YT3}` })
    const createdTables = buildExperimentDatabaseFromExistingDataset(created, {
      videos: [
        videoRow({ videoId: YT, sourceId: YT, title: 'Dataset A', enrichmentStatus: 'complete', position: 1 }),
        videoRow({ videoId: YT2, sourceId: YT2, title: 'Dataset B', position: 2, inDataset: false }),
      ],
      users: [],
      interactions: [],
    })
    // The dataset keeps its own row for YT (not the list's placeholder); every source video is a dataset video here.
    expect(createdTables.videos.map((video) => [video.videoId, video.title, video.inDataset, video.position])).toEqual([
      [YT, 'Dataset A', true, 1],
      [YT2, 'Dataset B', true, 2],
      [YT3, `Study video 2 (${YT3})`, false, 3],
    ])

    // Later edit: the warm-up list drops both. The stored rows say which videos are the dataset's.
    const save = vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 4, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    const saved = { ...created, syncVersion: 3 }
    const readStoredVideos = vi.fn(async () => createdTables.videos)
    await upsertExperiment({ ...saved, warmupVideoIds: '' }, 'r1', { saved, readStoredVideos })
    const sent = save.mock.calls[0]![1].database.videos!
    expect(sent.map((video) => [video.videoId, video.inDataset, video.position])).toEqual([[YT, true, 1], [YT2, true, 2]])

    // Naming a new list-only video adds it after the dataset; naming a dataset video adds nothing.
    save.mockClear()
    await upsertExperiment({ ...saved, warmupVideoIds: `${YT2}\n${YT3}\nhttps://cdn.test/w.mp4` }, 'r1', {
      saved: { ...saved, warmupVideoIds: '' },
      readStoredVideos: vi.fn(async () => createdTables.videos.filter((video) => video.inDataset)),
    })
    expect(save.mock.calls[0]![1].database.videos!.map((video) => [video.videoId, video.inDataset, video.position])).toEqual([
      [YT, true, 1],
      [YT2, true, 2],
      [YT3, false, 3],
      ['direct:https://cdn.test/w.mp4', false, 4],
    ])
  })

  it('marks list-only videos of imported-id studies (inDataset) and rebuilds the table from the draft', () => {
    const YT2 = 'aBcDeFgHiJk'
    const tables = buildExperimentDatabase(draft({ datasetMode: 'videoIds', videoIds: `${YT}\n${YT2}`, warmupVideoIds: `${YT2}\nhttps://cdn.test/w.mp4` }))
    expect(tables.videos.map((video) => [video.videoId, video.inDataset])).toEqual([
      [YT2, true],
      ['direct:https://cdn.test/w.mp4', false],
      [YT, true],
    ])
  })

  it('imports an interaction log only in an interaction-log study, never text left over from another mode', () => {
    const log = `user_id,video_id,event_type\nP1,${YT},click`
    for (const datasetMode of ['videoIds', 'platform', 'existing'] as const) {
      const tables = buildExperimentDatabase(draft({ datasetMode, videoIds: YT, interactions: log }))
      expect(tables.interactions, datasetMode).toEqual([])
    }
    expect(buildExperimentDatabase(draft({ datasetMode: 'interactions', interactions: log })).interactions).toHaveLength(1)
  })

  it('builds a platform-video study from the picked platform ids (the API-only rows of FE-A, now from the builder)', () => {
    const selection = [
      { id: '11111111-1111-4111-8111-111111111111', title: 'Stimulus | one\nline' },
      { id: '22222222-2222-4222-8222-222222222222', title: '' },
    ]
    // Ids only: a video's details live with the catalog, never in the draft.
    const videoIds = serializePlatformVideoSelection(selection)
    expect(videoIds).toBe('11111111-1111-4111-8111-111111111111\n22222222-2222-4222-8222-222222222222')
    // `id | title` lines (API clients) still read, the title as a label.
    expect(parsePlatformVideoSelection(`11111111-1111-4111-8111-111111111111 | Stimulus | one\n# comment\n22222222-2222-4222-8222-222222222222\n11111111-1111-4111-8111-111111111111 | duplicate`)).toEqual([
      { id: '11111111-1111-4111-8111-111111111111', title: 'Stimulus one' },
      { id: '22222222-2222-4222-8222-222222222222', title: '' },
    ])
    // A reloaded selection takes its labels from the study rows (blank: deleted or private).
    expect(labelPlatformVideoSelection(parsePlatformVideoSelection(videoIds), [
      { videoId: '11111111-1111-4111-8111-111111111111', title: 'Stimulus one line' },
      { videoId: '22222222-2222-4222-8222-222222222222', title: '' },
    ])).toEqual([
      { id: '11111111-1111-4111-8111-111111111111', title: 'Stimulus one line' },
      { id: '22222222-2222-4222-8222-222222222222', title: '' },
    ])
    const study = draft({
      datasetMode: 'platform',
      datasetName: 'Stimuli',
      videoIds,
      // A picked video in the warm-up list is that dataset video; a YouTube line is a list-only video.
      warmupVideoIds: `22222222-2222-4222-8222-222222222222\n${YT}`,
      // A leftover interaction log of another mode is not imported.
      interactions: `user_id,video_id,event_type\nP1,${YT},click`,
    })
    const tables = buildExperimentDatabase(study)
    expect(tables.interactions).toEqual([])
    expect(tables.videos.map((video) => ({
      videoId: video.videoId, source: video.source, sourceId: video.sourceId, title: video.title, url: video.url,
      position: video.position, playable: video.playable, inDataset: video.inDataset, enrichmentStatus: video.enrichmentStatus,
    }))).toEqual([
      {
        videoId: '11111111-1111-4111-8111-111111111111', source: 'platform', sourceId: '11111111-1111-4111-8111-111111111111',
        title: 'Platform video 1', url: '/watch/11111111-1111-4111-8111-111111111111', position: 1, playable: true, inDataset: true,
        enrichmentStatus: 'pending',
      },
      {
        videoId: '22222222-2222-4222-8222-222222222222', source: 'platform', sourceId: '22222222-2222-4222-8222-222222222222',
        title: 'Platform video 2', url: '/watch/22222222-2222-4222-8222-222222222222', position: 2, playable: true, inDataset: true,
        enrichmentStatus: 'pending',
      },
      {
        videoId: YT, source: 'youtube', sourceId: YT, title: `Study video 2 (${YT})`, url: `https://www.youtube-nocookie.com/embed/${YT}?rel=0&playsinline=1`,
        position: 3, playable: true, inDataset: false, enrichmentStatus: 'pending',
      },
    ])
  })

  it('saves an edited platform selection as a new video table, and nothing when only the name changed', async () => {
    const picked = draft({ datasetMode: 'platform', videoIds: 'p-1\np-2', syncVersion: 2 })
    const renamed = await buildSaveBody({ ...picked, name: 'Renamed' }, { saved: picked })
    expect(renamed.database.videos).toBeUndefined()
    expect(renamed.experiment).not.toHaveProperty('videoIds')
    const reordered = await buildSaveBody({ ...picked, videoIds: 'p-2\np-3' }, { saved: picked })
    expect(reordered.experiment).toMatchObject({ videoIds: 'p-2\np-3', datasetMode: 'platform' })
    expect(reordered.database.videos!.map((video) => [video.videoId, video.source, video.position, video.inDataset])).toEqual([
      ['p-2', 'platform', 1, true],
      ['p-3', 'platform', 2, true],
    ])
  })

  it('shows a platform video with the platform\'s own thumbnail only', () => {
    const items = existingDatasetVideoItems([
      videoRow({ videoId: 'p-1', source: 'platform', sourceId: 'p-1', thumbnailUrl: '/media/videos/p-1/thumb', position: 1 }),
      videoRow({ videoId: 'p-2', source: 'platform', sourceId: 'p-2', thumbnailUrl: '/media/videos/p-1/thumb', position: 2 }),
      videoRow({ videoId: 'p-3', source: 'platform', sourceId: 'p-3', thumbnailUrl: 'javascript:alert(1)', position: 3 }),
    ])
    expect(items.map((item) => [item.id, item.thumbnailUrl, item.playable])).toEqual([
      ['p-1', '/media/videos/p-1/thumb', true],
      ['p-2', null, true],
      ['p-3', null, true],
    ])
  })

  it('saves the sharing choice with the draft and publishes with a bare status PATCH: the server applies it, from any browser (R4)', async () => {
    // The choice is a draft field of every save…
    expect(toSaveDraft(draft({ shareDataOnPublish: true }), { isNew: false })).toMatchObject({ shareDataOnPublish: true })
    expect(toSaveDraft(draft({ shareData: true }), { isNew: false })).not.toHaveProperty('shareData')
    // …and publishing sends none: the server applies the stored choice in the same update.
    const summary = { ...draft({ status: 'published', shareData: true, shareDataOnPublish: true, syncVersion: 5 }) }
    const patch = vi.mocked(endpoints.patchResearchExperiment).mockResolvedValue({ experiment: summary } as never)
    const published = await updateExperiment('r1', 'exp-1', { status: 'published' })
    expect(patch).toHaveBeenCalledWith('exp-1', { status: 'published', shareData: undefined, shareAlgorithm: undefined })
    expect(published).toMatchObject({ shareData: true, shareDataOnPublish: true })
    // Nothing about it lives in this browser.
    expect(Object.keys(localStorage).filter((key) => /share/i.test(key))).toEqual([])
  })

  it('drops from the list an experiment deleted elsewhere (nit)', () => {
    const kept = draft({ id: 'exp-kept', updatedAt: '2026-01-02T00:00:00.000Z' })
    const deleted = draft({ id: 'exp-deleted', updatedAt: '2026-01-01T00:00:00.000Z' })
    expect(mergeRecentExperiments([kept, deleted], [kept], 'r1').map((experiment) => experiment.id)).toEqual(['exp-kept'])
  })

  it('re-sends a large (gated) save whose connection dropped (the 60 s body deadline)', async () => {
    const save = vi.mocked(endpoints.saveResearchExperimentDatabase)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ syncVersion: 2, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    const body = { experiment: { name: 'x'.repeat(SAVE_GATE_MIN_BYTES) }, database: {} } as never
    const waits: number[] = []
    await putWithBusyRetry('exp-1', body, undefined, async (ms) => {
      waits.push(ms)
    })
    expect(save).toHaveBeenCalledTimes(2)
    expect(waits).toEqual([5_000])
    // A small save is not re-sent: a network failure surfaces at once.
    save.mockReset()
    save.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(putWithBusyRetry('exp-1', { experiment: {}, database: {} } as never, undefined, async () => undefined)).rejects.toBeInstanceOf(TypeError)
    expect(save).toHaveBeenCalledTimes(1)
  })
})

