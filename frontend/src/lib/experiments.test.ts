// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import {
  ExperimentSyncConflictError,
  buildExperimentDatabase,
  createExperimentCode,
  deleteExperiment,
  enrichExperimentVideosFromBackend,
  existingDatasetVideoItems,
  experimentTableRows,
  extractYouTubeId,
  flushParticipantInteractionOutbox,
  loadExperimentDatabase,
  loadExperiments,
  loadExperimentsFromBackend,
  normalizeExperimentDatabase,
  parseCsv,
  parseExternalVideoIds,
  parseInteractionRows,
  reconcileExperiments,
  recordExperimentInteraction,
  safeExternalStreamUrl,
  saveExperimentDatabase,
  saveExperiments,
  syncConflictKind,
  upsertExperiment,
  validateInteractionImport,
  youtubeEmbedUrl,
  type ExperimentDraft,
  type ExperimentVideoRow,
} from './experiments'
import { normalizeExperimentDraft } from './experiments/drafts'

vi.mock('../api/endpoints', () => ({
  assignResearchExperimentParticipant: vi.fn(),
  appendResearchExperimentInteraction: vi.fn(),
  deleteResearchExperiment: vi.fn(),
  enrichResearchExperimentVideos: vi.fn(),
  getResearchExperimentByCode: vi.fn(),
  getResearchExperimentDatabase: vi.fn(),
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
    participantInstructions: '',
    datasetMode: 'videoIds',
    datasetName: 'dataset',
    videoIds: YT,
    interactions: '',
    metadata: '',
    videoFormat: 'long',
    userIds: '',
    participantMode: 'openCode',
    participantEmails: [],
    syntheticUsers: false,
    openRouterModel: '',
    syntheticPersonas: [],
    syntheticSystemPrompt: '',
    syntheticChoicePrompt: '',
    syntheticDecisionPrompt: '',
    syntheticQuestionnairePrompt: '',
    syntheticPromptVersion: 1,
    algorithms: ['popularity'],
    publishedAlgorithms: [],
    algorithmAssignmentMode: 'roundRobin',
    customAlgorithmName: '',
    customAlgorithmCode: '',
    customAlgorithmMode: 'function',
    customProjectFiles: {},
    customProjectEnvironmentId: '',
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
    videoId: `youtube:${YT}`,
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
    ...overrides,
  }
}

function outboxItems(): unknown[] {
  const key = Object.keys(localStorage).find((item) => item.startsWith('yeh.research.interactionOutbox.'))
  return key ? (JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[]) : []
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

  it('feeds the derived database (videos and users come from the interactions)', () => {
    const database = buildExperimentDatabase(draft({ datasetMode: 'interactions', videoIds: '', interactions: 'user_id,video_id,event_type\nP1,dQw4w9WgXcQ,click' }))
    expect(database.videos.map((video) => video.videoId)).toEqual([`youtube:${YT}`])
    expect(database.users.map((user) => user.userId)).toEqual(['P1'])
    expect(database.interactions).toHaveLength(1)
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
    expect(items[0]!.embedUrl).toBe(`https://www.youtube-nocookie.com/embed/${YT}?rel=0&playsinline=1`)
    expect(items[0]!.title).toBe('Title')
    expect(items[1]!.streamUrl).toBe('https://cdn.example/a.mp4')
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
    const experiment = draft({ datasetMode: 'existing', videoIds: '' })
    const base = buildExperimentDatabase(experiment)
    saveExperimentDatabase({
      ...base,
      videos: [
        videoRow({ url: 'javascript:alert(1)', providerUrl: 'javascript:alert(1)', thumbnailUrl: 'javascript:alert(2)' }),
        videoRow({ videoId: 'youtube:bad', sourceId: 'bad', url: 'javascript:alert(1)', position: 2 }),
        videoRow({ videoId: 'direct:x', source: 'directUrl', sourceId: 'javascript:alert(1)', url: 'javascript:alert(1)', position: 3 }),
        videoRow({ videoId: 'direct:ok', source: 'directUrl', sourceId: 'https://cdn.example/ok.mp4', url: 'https://cdn.example/ok.mp4', position: 4 }),
      ],
    })
    const items = existingDatasetVideoItems(experiment)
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
})

describe('reconcileExperiments', () => {
  it('lets the server win, drops remotely deleted copies and keeps never-synced drafts', () => {
    const local = [
      draft({ id: 'a', syncVersion: 2, name: 'local a' }),
      draft({ id: 'b', syncVersion: 3, name: 'deleted elsewhere' }),
      draft({ id: 'c', syncVersion: 0, name: 'never synced' }),
      draft({ id: 'e', syncVersion: 9, name: 'local ahead' }),
    ]
    const server = [
      draft({ id: 'a', syncVersion: 5, name: 'server a' }),
      draft({ id: 'd', syncVersion: 1, name: 'server only' }),
      draft({ id: 'e', syncVersion: 4, name: 'server behind' }),
    ]
    const result = reconcileExperiments(local, server)
    expect(result.experiments.map((experiment) => [experiment.id, experiment.name]).sort()).toEqual([
      ['a', 'server a'],
      ['c', 'never synced'],
      ['d', 'server only'],
      ['e', 'local ahead'],
    ])
    expect(result.deletedRemotely.map((experiment) => experiment.id)).toEqual(['b'])
    expect(result.neverSynced.map((experiment) => experiment.id)).toEqual(['c'])
  })

  it('uploads never-synced drafts once and forgets remotely deleted ones', async () => {
    saveExperiments([draft({ id: 'gone', syncVersion: 2 }), draft({ id: 'new', syncVersion: 0 })], 'r1')
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([draft({ id: 'srv', syncVersion: 7 })])
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 1 })

    const experiments = await loadExperimentsFromBackend('r1')
    expect(experiments.map((experiment) => [experiment.id, experiment.syncVersion]).sort()).toEqual([['new', 1], ['srv', 7]])
    expect(vi.mocked(endpoints.saveResearchExperimentDatabase)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(endpoints.saveResearchExperimentDatabase).mock.calls[0]![0]).toBe('new')
    expect(loadExperiments('r1').map((experiment) => experiment.id).sort()).toEqual(['new', 'srv'])
  })
})

describe('upsertExperiment / deleteExperiment', () => {
  it('echoes syncVersion to the server and stores the returned one', async () => {
    const save = vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 4 })
    const saved = await upsertExperiment(draft({ syncVersion: 3 }), 'r1')
    expect(save.mock.calls[0]![1].experiment.syncVersion).toBe(3)
    expect(saved.syncVersion).toBe(4)
    expect(loadExperiments('r1')[0]?.syncVersion).toBe(4)
  })

  it('classifies 409 answers by error code (contract C11), never by message text', async () => {
    expect(syncConflictKind('CONFLICT')).toBe('version')
    expect(syncConflictKind('CODE_TAKEN')).toBe('code')
    expect(syncConflictKind('EXPERIMENT_LOCKED')).toBe('locked')
    expect(syncConflictKind('SOMETHING_ELSE')).toBe('version')

    vi.mocked(endpoints.saveResearchExperimentDatabase).mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', 'That study code is already in use'),
    )
    await expect(upsertExperiment(draft(), 'r1')).rejects.toMatchObject({ name: 'ExperimentSyncConflictError', kind: 'version' })
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockRejectedValueOnce(
      new ApiError(409, 'CODE_TAKEN', 'That study code is already in use'),
    )
    const codeConflict = await upsertExperiment(draft(), 'r1').catch((error: unknown) => error)
    expect(codeConflict).toBeInstanceOf(ExperimentSyncConflictError)
    expect((codeConflict as ExperimentSyncConflictError).kind).toBe('code')
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockRejectedValueOnce(
      new ApiError(409, 'EXPERIMENT_LOCKED', 'Structural synchronization is locked after data collection starts.'),
    )
    await expect(upsertExperiment(draft(), 'r1')).rejects.toMatchObject({ kind: 'locked' })
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'boom'))
    await expect(upsertExperiment(draft(), 'r1')).rejects.toBeInstanceOf(ApiError)
  })

  it('keeps server ranking events in the merged database and tolerates payloads without them', () => {
    const experiment = draft()
    const base = buildExperimentDatabase(experiment)
    expect(base.rankingEvents).toEqual([])
    const events = [{
      id: 'evt-1', experimentId: 'exp-1', participantId: 'P1', algorithmId: 'popularity', outcome: 'fallback' as const,
      reason: 'capacity' as const, warnings: '[]', candidateCount: 5, returnedCount: 5, latencyMs: 12, source: 'participant' as const,
      createdAt: '2026-09-01T00:00:00.000Z',
    }]
    saveExperimentDatabase({ ...base, rankingEvents: events })
    expect(loadExperimentDatabase(experiment).rankingEvents).toEqual(events)
    expect(experimentTableRows(loadExperimentDatabase(experiment), 'rankingEvents')).toHaveLength(1)

    const participantPayload = { ...base } as Partial<typeof base>
    delete participantPayload.rankingEvents
    expect(normalizeExperimentDatabase(participantPayload as typeof base).rankingEvents).toEqual([])
    expect(experimentTableRows(participantPayload as typeof base, 'rankingEvents')).toEqual([])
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

describe('participant interaction outbox', () => {
  const interaction = { userId: 'P1', videoId: `youtube:${YT}`, eventType: 'rating', rating: 4, algorithmId: 'popularity' }

  it('queues when the server is unreachable and flushes later', async () => {
    const append = vi.mocked(endpoints.appendResearchExperimentInteraction)
    append.mockRejectedValue(new Error('offline'))
    const experiment = draft()

    const result = await recordExperimentInteraction(experiment, interaction)
    expect(result.syncState).toBe('queued')
    expect(outboxItems()).toHaveLength(1)
    expect(loadExperimentDatabase(experiment).interactions.filter((row) => row.source === 'runtime')).toHaveLength(1)

    // Two attempts happened while recording (initial flush + the post-queue retry).
    expect(append).toHaveBeenCalledTimes(2)
    append.mockResolvedValue({ saved: true, completedVideoCount: 1, videoPhaseComplete: false })
    await flushParticipantInteractionOutbox()
    expect(outboxItems()).toHaveLength(0)
    expect(append).toHaveBeenCalledTimes(3)
  })

  it('sends directly when browser storage refuses the outbox write', async () => {
    const append = vi.mocked(endpoints.appendResearchExperimentInteraction)
    append.mockResolvedValue({ saved: true, completedVideoCount: 1 })
    const experiment = draft()
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })

    const result = await recordExperimentInteraction(experiment, interaction)
    expect(result.syncState).toBe('synced')
    expect(result.completedVideoCount).toBe(1)
    expect(append).toHaveBeenCalledTimes(1)
    expect(append.mock.calls[0]![1].interaction.algorithmId).toBe('popularity')
    expect(saveExperiments([experiment], 'r1')).toBe(false)
    setItem.mockRestore()
  })

  it('reports a failure instead of pretending when neither storage nor the server accepts the row', async () => {
    vi.mocked(endpoints.appendResearchExperimentInteraction).mockRejectedValue(new Error('offline'))
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    const result = await recordExperimentInteraction(draft(), interaction)
    expect(result.syncState).toBe('failed')
    expect(result.message).toContain('could not be sent')
    setItem.mockRestore()
  })
})

describe('enrichExperimentVideosFromBackend', () => {
  const database = buildExperimentDatabase(draft())

  it('forces once, then loops bounded batches until nothing remains', async () => {
    const enrich = vi.mocked(endpoints.enrichResearchExperimentVideos)
    enrich
      .mockResolvedValueOnce({ summary: { scanned: 25, enriched: 20, partial: 5, skipped: 0, failed: 0, remaining: 30 }, database })
      .mockResolvedValueOnce({ summary: { scanned: 25, enriched: 25, partial: 0, skipped: 0, failed: 0, remaining: 5 }, database })
      .mockResolvedValueOnce({ summary: { scanned: 5, enriched: 4, partial: 0, skipped: 0, failed: 1, remaining: 0 }, database })
    const progress: number[] = []
    const totals = await enrichExperimentVideosFromBackend(draft(), 'key', (update) => progress.push(update.remaining))
    expect(enrich).toHaveBeenCalledTimes(3)
    expect(enrich.mock.calls.map((call) => call[1]?.force)).toEqual([true, false, false])
    expect(enrich.mock.calls.every((call) => call[1]?.limit === 25)).toBe(true)
    expect(totals).toMatchObject({ scanned: 55, enriched: 49, partial: 5, failed: 1, remaining: 0, batches: 3 })
    expect(progress).toEqual([30, 5, 0, 0])
  })

  it('stops when a batch makes no progress', async () => {
    const enrich = vi.mocked(endpoints.enrichResearchExperimentVideos)
    enrich.mockResolvedValue({ summary: { scanned: 0, enriched: 0, partial: 0, skipped: 0, failed: 0, remaining: 10 }, database })
    const totals = await enrichExperimentVideosFromBackend(draft())
    expect(enrich).toHaveBeenCalledTimes(2)
    expect(totals.remaining).toBe(10)
  })
})

describe('storage migration', () => {
  it('upgrades v1 experiment lists and database caches explicitly', async () => {
    vi.resetModules()
    localStorage.setItem(
      'yeh.researcher.experiments.v1.user.r1',
      JSON.stringify([{ ...draft({ id: 'legacy' }), status: 'paused', syncVersion: undefined }]),
    )
    localStorage.setItem('yeh.experiment.database.v1.legacy', JSON.stringify(buildExperimentDatabase(draft({ id: 'legacy' }))))
    const fresh = await import('./experiments')

    const experiments = fresh.loadExperiments('r1')
    expect(experiments).toHaveLength(1)
    expect(experiments[0]).toMatchObject({ id: 'legacy', status: 'archived', syncVersion: 0 })
    expect(localStorage.getItem('yeh.researcher.experiments.v1.user.r1')).toBeNull()
    expect(localStorage.getItem('yeh.experiment.database.v1.legacy')).toBeNull()
    expect(localStorage.getItem('yeh.experiment.database.v2.r1.legacy')).not.toBeNull()
    expect(localStorage.getItem('yeh.research.storage.version')).toBe('2')
  })
})

describe('normalizeExperimentDraft Python project fields (contract P5)', () => {
  it('defaults missing or malformed project fields', () => {
    const legacy = draft()
    const stripped = { ...legacy } as Partial<ExperimentDraft>
    delete stripped.customAlgorithmMode
    delete stripped.customProjectFiles
    delete stripped.customProjectEnvironmentId
    const normalized = normalizeExperimentDraft(stripped as ExperimentDraft)
    expect(normalized.customAlgorithmMode).toBe('function')
    expect(normalized.customProjectFiles).toEqual({})
    expect(normalized.customProjectEnvironmentId).toBe('')

    const malformed = normalizeExperimentDraft({
      ...legacy,
      customAlgorithmMode: 'script' as ExperimentDraft['customAlgorithmMode'],
      customProjectFiles: ['recommender.py'] as unknown as Record<string, string>,
      customProjectEnvironmentId: 42 as unknown as string,
    })
    expect(malformed.customAlgorithmMode).toBe('function')
    expect(malformed.customProjectFiles).toEqual({})
    expect(malformed.customProjectEnvironmentId).toBe('')
  })

  it('keeps project mode, string files and the environment id', () => {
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

  it('drops payloads whose project files are not an object', async () => {
    const { isExperimentDraft } = await import('./experiments')
    expect(isExperimentDraft({ ...draft(), customProjectFiles: 'recommender.py' })).toBe(false)
    expect(isExperimentDraft({ ...draft(), customProjectFiles: { 'recommender.py': '' } })).toBe(true)
  })
})
