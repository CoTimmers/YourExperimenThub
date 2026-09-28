import {
  experimentAlgorithmIds,
  isAssignmentSource,
  knownAlgorithmId,
  parseUserRows,
  publishedAlgorithmArmId,
} from './algorithms.ts'
import { BASELINE_ALGORITHMS } from './catalog.ts'
import { normalizeRecommendedVideoIds, parseInteractionRows } from './csv.ts'
import { databaseStorageKey, migrateResearchStorage, parseStoredDatabase, readStorage, writeStorage } from './storage.ts'
import type {
  ExperimentAlgorithmRow,
  ExperimentDatabase,
  ExperimentDisplayVideoItem,
  ExperimentDraft,
  ExperimentFeedbackQuestionRow,
  ExperimentInteractionRow,
  ExperimentRankingEventRow,
  ExperimentTableName,
  ExperimentUserRow,
  ExperimentVideoRow,
  ExternalVideoItem,
} from './types.ts'
import {
  YOUTUBE_ID_RE,
  extractYouTubeId,
  parseExternalVideoIds,
  safeExternalStreamUrl,
  youtubeEmbedUrl,
  youtubeThumbnailUrl,
} from './videoSources.ts'

/** Schema tag written by experimentDatabaseJson(); unrelated to the browser cache version. */
export const EXPERIMENT_DATABASE_EXPORT_SCHEMA = 'yeh.experiment.database.v3'

function videoEnrichmentDefaults(status = 'pending'): Pick<
  ExperimentVideoRow,
  | 'providerUrl'
  | 'description'
  | 'channelTitle'
  | 'publishedAt'
  | 'durationSeconds'
  | 'viewCount'
  | 'likeCount'
  | 'commentCount'
  | 'tags'
  | 'metadataJson'
  | 'enrichmentStatus'
  | 'enrichedAt'
  | 'enrichmentError'
> {
  return {
    providerUrl: '',
    description: '',
    channelTitle: '',
    publishedAt: '',
    durationSeconds: 0,
    viewCount: '',
    likeCount: '',
    commentCount: '',
    tags: '',
    metadataJson: '',
    enrichmentStatus: status,
    enrichedAt: '',
    enrichmentError: '',
  }
}

function videoRowsForExperiment(
  experiment: ExperimentDraft,
  interactions: ExperimentInteractionRow[],
): ExperimentVideoRow[] {
  const trainingVideoIds = experiment.experimentPurpose === 'training'
    ? experiment.trainingVideoIds
    : ''
  const configuredVideos = parseExternalVideoIds(
    `${experiment.warmupVideoIds}\n${trainingVideoIds}`,
  )

  if (experiment.datasetMode === 'existing') {
    return [
      {
        experimentId: experiment.id,
        videoId: 'platform-feed',
        source: 'platform',
        sourceId: 'platform-feed',
        title: experiment.datasetName || 'Platform video dataset',
        url: '/videos?sort=recommended',
        ...videoEnrichmentDefaults('skipped'),
        thumbnailUrl: '',
        datasetName: experiment.datasetName || 'Platform dataset',
        position: 1,
        playable: true,
      },
      ...configuredVideos
        .filter((video) => video.source !== 'unsupported')
        .map((video, index) => ({
          experimentId: experiment.id,
          videoId: video.id,
          source: video.source,
          sourceId: video.sourceId,
          title: video.title,
          url: video.streamUrl ?? video.embedUrl ?? video.raw,
          ...videoEnrichmentDefaults('pending'),
          providerUrl: video.raw,
          thumbnailUrl: video.thumbnailUrl ?? '',
          datasetName: experiment.datasetName,
          position: index + 2,
          playable: true,
        })),
    ]
  }

  const importedInteractionVideoIds = experiment.datasetMode === 'interactions'
    ? interactions.map((interaction) => interaction.videoId).filter(Boolean).join('\n')
    : ''
  const videos = parseExternalVideoIds(
    `${experiment.warmupVideoIds}\n${trainingVideoIds}\n${experiment.videoIds}\n${importedInteractionVideoIds}`,
  )
  const uniqueVideos = Array.from(new Map(videos.map((video) => [video.id, video])).values())
  return uniqueVideos.map((video, index) => ({
    experimentId: experiment.id,
    videoId: video.id,
    source: video.source,
    sourceId: video.sourceId,
    title: video.title,
    url: video.streamUrl ?? video.embedUrl ?? video.raw,
    ...videoEnrichmentDefaults(video.source === 'unsupported' ? 'skipped' : 'pending'),
    providerUrl: video.raw,
    thumbnailUrl: video.thumbnailUrl ?? '',
    datasetName: experiment.datasetName,
    position: index + 1,
    playable: video.source !== 'unsupported',
  }))
}

function userRowsForExperiment(experiment: ExperimentDraft, interactions: ExperimentInteractionRow[]): ExperimentUserRow[] {
  const users = parseUserRows(experiment.userIds, experiment)
  const seen = new Set(users.map((user) => user.userId))
  const algorithmIds = experimentAlgorithmIds(experiment)
  for (const interaction of interactions) {
    if (!interaction.userId || seen.has(interaction.userId)) continue
    seen.add(interaction.userId)
    const algorithmId = knownAlgorithmId(interaction.algorithmId, algorithmIds)
    users.push({
      experimentId: experiment.id,
      userId: interaction.userId,
      source: 'interaction',
      profile: '',
      contactAgain: false,
      algorithmId,
      assignmentSource: algorithmId ? 'manual' : 'unassigned',
      joinedAt: interaction.createdAt,
    })
  }
  if (experiment.participantMode === 'synthetic') {
    for (const persona of experiment.syntheticPersonas) {
      for (let run = 1; run <= persona.runCount; run += 1) {
        users.push({
          experimentId: experiment.id,
          userId: `synthetic-${persona.id}-run-${run}`,
          source: 'synthetic',
          profile: `${persona.name}: ${persona.description}`,
          contactAgain: false,
          algorithmId: '',
          assignmentSource: 'unassigned',
          joinedAt: '',
        })
      }
    }
  }
  if (users.length === 0 && experiment.participantMode === 'openCode') {
    users.push({
      experimentId: experiment.id,
      userId: 'open-code-participants',
      source: 'open',
      profile: 'Participants join with the experiment code.',
      contactAgain: false,
      algorithmId: '',
      assignmentSource: 'unassigned',
      joinedAt: '',
    })
  }
  return users
}

function algorithmRowsForExperiment(experiment: ExperimentDraft): ExperimentAlgorithmRow[] {
  const baselineRows = experiment.algorithms.map((algorithmId) => ({
    experimentId: experiment.id,
    algorithmId,
    label: BASELINE_ALGORITHMS.find((algorithm) => algorithm.id === algorithmId)?.label ?? algorithmId,
    source: 'baseline',
    shared: experiment.shareAlgorithm,
    trainBeforeStart: experiment.trainBeforeStart,
    warmupInteractions: experiment.warmupInteractions,
  }) satisfies ExperimentAlgorithmRow)

  const publishedRows = experiment.publishedAlgorithms.map((algorithm) => ({
    experimentId: experiment.id,
    algorithmId: publishedAlgorithmArmId(algorithm.id),
    label: `${algorithm.name} v${algorithm.version}`,
    source: 'published',
    shared: true,
    trainBeforeStart: experiment.trainBeforeStart,
    warmupInteractions: experiment.warmupInteractions,
  }) satisfies ExperimentAlgorithmRow)

  if (!experiment.customAlgorithmName.trim()) return [...baselineRows, ...publishedRows]
  return [
    ...baselineRows,
    ...publishedRows,
    {
      experimentId: experiment.id,
      algorithmId: experiment.customAlgorithmName.trim(),
      label: experiment.customAlgorithmName.trim(),
      source: 'custom',
      shared: experiment.shareAlgorithm,
      trainBeforeStart: experiment.trainBeforeStart,
      warmupInteractions: experiment.warmupInteractions,
    },
  ]
}

function feedbackQuestionRowsForExperiment(experiment: ExperimentDraft): ExperimentFeedbackQuestionRow[] {
  return experiment.questions.map((question, index) => ({
    experimentId: experiment.id,
    questionId: question.id,
    text: question.text,
    type: question.type,
    position: index + 1,
  }))
}

export function buildExperimentDatabase(experiment: ExperimentDraft): ExperimentDatabase {
  const interactions = parseInteractionRows(experiment.interactions, experiment)
  const videos = videoRowsForExperiment(experiment, interactions)
  return {
    experiment: {
      id: experiment.id,
      code: experiment.code,
      name: experiment.name,
      researcherId: experiment.researcherId ?? '',
      status: experiment.status,
      datasetMode: experiment.datasetMode,
      videoFormat: experiment.videoFormat,
      preFilterMethods: experiment.preFilterMethods,
      postFilterMethods: experiment.postFilterMethods,
      customPreFilterName: experiment.customPreFilterName,
      customPostFilterName: experiment.customPostFilterName,
      createdAt: experiment.createdAt,
      updatedAt: experiment.updatedAt,
    },
    videos,
    users: userRowsForExperiment(experiment, interactions),
    interactions,
    algorithms: algorithmRowsForExperiment(experiment),
    feedbackQuestions: feedbackQuestionRowsForExperiment(experiment),
    questionnaireResponses: [],
    syntheticLlmCalls: [],
    rankingEvents: [],
  }
}

export function buildExperimentDatabaseFromExistingDataset(
  experiment: ExperimentDraft,
  sourceDatabase: ExperimentDatabase,
): ExperimentDatabase {
  const base = buildExperimentDatabase(experiment)
  const sourceUsers = sourceDatabase.users
    .filter((user) => user.source !== 'open' && user.source !== 'synthetic')
    .map((user) => ({
      ...user,
      experimentId: experiment.id,
      source: 'imported' as const,
      contactAgain: false,
      assignmentSource: 'unassigned' as const,
    }))
  const sourceVideos = sourceDatabase.videos.map((video) => ({
    ...normalizeExperimentVideoRow(video),
    experimentId: experiment.id,
    datasetName: experiment.datasetName,
  }))
  const configuredVideos = base.videos.filter((video) => video.videoId !== 'platform-feed')

  return {
    ...base,
    videos: mergeRows(sourceVideos, configuredVideos, (row) => row.videoId).map((video, index) => ({
      ...video,
      position: index + 1,
    })),
    users: mergeRows(base.users, sourceUsers, (row) => row.userId),
    interactions: sourceDatabase.interactions.map((interaction, index) => ({
      ...normalizeExperimentInteractionRow(interaction),
      experimentId: experiment.id,
      interactionId: interaction.interactionId || `imported-${index + 1}`,
      source: 'imported' as const,
    })),
  }
}

export function mergeRows<T>(baseRows: T[], storedRows: T[] | undefined, getKey: (row: T) => string): T[] {
  const rows = new Map<string, T>()
  for (const row of baseRows) {
    const key = getKey(row)
    if (key) rows.set(key, row)
  }
  for (const row of storedRows ?? []) {
    const key = getKey(row)
    if (key) rows.set(key, row)
  }
  return Array.from(rows.values())
}

function normalizeExperimentUserRow(row: ExperimentUserRow): ExperimentUserRow {
  const assignmentSource = isAssignmentSource(row.assignmentSource) ? row.assignmentSource : 'unassigned'
  return {
    ...row,
    algorithmId: row.algorithmId ?? '',
    assignmentSource,
    joinedAt: row.joinedAt ?? '',
  }
}

function normalizeExperimentVideoRow(row: ExperimentVideoRow): ExperimentVideoRow {
  return {
    ...videoEnrichmentDefaults(row.enrichmentStatus || 'pending'),
    ...row,
    providerUrl: row.providerUrl ?? '',
    description: row.description ?? '',
    channelTitle: row.channelTitle ?? '',
    publishedAt: row.publishedAt ?? '',
    durationSeconds: Number.isFinite(row.durationSeconds) ? row.durationSeconds : 0,
    viewCount: row.viewCount ?? '',
    likeCount: row.likeCount ?? '',
    commentCount: row.commentCount ?? '',
    tags: row.tags ?? '',
    metadataJson: row.metadataJson ?? '',
    enrichmentStatus: row.enrichmentStatus ?? 'pending',
    enrichedAt: row.enrichedAt ?? '',
    enrichmentError: row.enrichmentError ?? '',
  }
}

function normalizeExperimentInteractionRow(row: ExperimentInteractionRow): ExperimentInteractionRow {
  const normalized = { ...row } as ExperimentInteractionRow & { recommendedVideoTitles?: string }
  delete normalized.recommendedVideoTitles
  normalized.recommendedVideoIds = normalizeRecommendedVideoIds(normalized.recommendedVideoIds ?? '')
  return normalized
}

export function mergeExperimentDatabases(base: ExperimentDatabase, stored: ExperimentDatabase | null): ExperimentDatabase {
  if (!stored) return base
  const storedInteractions = (stored.interactions ?? []).filter(
    (row) => row.source === 'runtime' || base.interactions.length === 0,
  )
  return {
    ...base,
    videos: mergeRows(base.videos, stored.videos, (row) => row.videoId).map(normalizeExperimentVideoRow),
    users: mergeRows(base.users, stored.users, (row) => row.userId).map(normalizeExperimentUserRow),
    interactions: mergeRows(base.interactions, storedInteractions, (row) => row.interactionId).map(normalizeExperimentInteractionRow),
    algorithms: mergeRows(base.algorithms, stored.algorithms, (row) => row.algorithmId),
    feedbackQuestions: mergeRows(base.feedbackQuestions, stored.feedbackQuestions, (row) => row.questionId),
    questionnaireResponses: mergeRows(
      base.questionnaireResponses,
      stored.questionnaireResponses,
      (row) => `${row.participantId}:${row.questionId}`,
    ),
    syntheticLlmCalls: mergeRows(
      base.syntheticLlmCalls,
      stored.syntheticLlmCalls,
      (row) => row.callId,
    ),
    // Server-owned audit rows: the newest payload replaces the cache wholesale.
    rankingEvents: Array.isArray(stored.rankingEvents) ? stored.rankingEvents.filter(isRankingEventRow) : base.rankingEvents,
  }
}

function isRankingEventRow(value: unknown): value is ExperimentRankingEventRow {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<ExperimentRankingEventRow>
  return typeof row.id === 'string'
    && typeof row.algorithmId === 'string'
    && (row.outcome === 'python' || row.outcome === 'fallback')
    && typeof row.reason === 'string'
    && typeof row.createdAt === 'string'
}

/**
 * Fills tables that older servers or participant/public payloads omit so
 * consumers can rely on every array of ExperimentDatabase being present.
 */
export function normalizeExperimentDatabase(database: ExperimentDatabase): ExperimentDatabase {
  return {
    ...database,
    questionnaireResponses: database.questionnaireResponses ?? [],
    syntheticLlmCalls: database.syntheticLlmCalls ?? [],
    rankingEvents: Array.isArray(database.rankingEvents) ? database.rankingEvents.filter(isRankingEventRow) : [],
  }
}

/** Local cache view of an experiment database (server-owned tables merged over the derived definition). */
export function loadExperimentDatabase(experiment: ExperimentDraft): ExperimentDatabase {
  migrateResearchStorage()
  return mergeExperimentDatabases(
    buildExperimentDatabase(experiment),
    parseStoredDatabase(readStorage(databaseStorageKey(experiment.id))),
  )
}

/** Refreshes the local cache; false when storage refused (the server copy remains authoritative). */
export function saveExperimentDatabase(database: ExperimentDatabase): boolean {
  return writeStorage(databaseStorageKey(database.experiment.id), JSON.stringify({
    ...database,
    interactions: database.interactions.map(normalizeExperimentInteractionRow),
  }))
}

export function isExperimentDatabase(value: unknown): value is ExperimentDatabase {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<ExperimentDatabase>
  return Boolean(candidate.experiment) &&
    Array.isArray(candidate.videos) &&
    Array.isArray(candidate.users) &&
    Array.isArray(candidate.interactions) &&
    Array.isArray(candidate.algorithms) &&
    Array.isArray(candidate.feedbackQuestions) &&
    Array.isArray(candidate.questionnaireResponses) &&
    Array.isArray(candidate.syntheticLlmCalls)
}

export function hydrateExternalVideoItemsFromDatabase(
  experiment: ExperimentDraft,
  items: ExternalVideoItem[],
): ExperimentDisplayVideoItem[] {
  const database = loadExperimentDatabase(experiment)
  const byVideoId = new Map(database.videos.map((video) => [video.videoId, video]))
  const bySource = new Map(database.videos.map((video) => [`${video.source}:${video.sourceId}`, video]))

  return items.map((item) => {
    const row = byVideoId.get(item.id) ?? bySource.get(`${item.source}:${item.sourceId}`)
    return {
      ...item,
      title: row?.title || item.title,
      thumbnailUrl: row?.thumbnailUrl || item.thumbnailUrl,
      providerUrl: row?.providerUrl || item.raw,
      description: row?.description ?? '',
      channelTitle: row?.channelTitle ?? '',
      publishedAt: row?.publishedAt ?? '',
      durationSeconds: row?.durationSeconds ?? 0,
      viewCount: row?.viewCount ?? '',
      likeCount: row?.likeCount ?? '',
      commentCount: row?.commentCount ?? '',
      tags: row?.tags ?? '',
      metadataJson: row?.metadataJson ?? '',
      enrichmentStatus: row?.enrichmentStatus ?? 'pending',
      enrichedAt: row?.enrichedAt ?? '',
      enrichmentError: row?.enrichmentError ?? '',
      playable: row?.playable ?? item.source !== 'unsupported',
    }
  })
}

export function existingDatasetVideoItems(experiment: ExperimentDraft): ExperimentDisplayVideoItem[] {
  return loadExperimentDatabase(experiment).videos
    .filter((row) => row.videoId !== 'platform-feed')
    .sort((left, right) => left.position - right.position)
    .map((row, index) => {
      const providerValue = row.providerUrl || row.sourceId || row.url
      // Stored URLs are data, never trusted for playback: YouTube embeds are
      // rebuilt from a validated id on the fixed origin and direct streams must
      // be http(s). Rows failing both stay listed but unplayable.
      const youtubeId = row.source === 'youtube'
        ? (YOUTUBE_ID_RE.test(row.sourceId.trim()) ? row.sourceId.trim() : extractYouTubeId(providerValue))
        : null
      const embedUrl = youtubeId ? youtubeEmbedUrl(youtubeId) : null
      const streamUrl = row.source === 'directUrl'
        ? safeExternalStreamUrl(row.sourceId) ?? safeExternalStreamUrl(row.url) ?? safeExternalStreamUrl(row.providerUrl)
        : null
      return {
        id: row.videoId,
        source: row.source,
        sourceId: row.sourceId,
        raw: providerValue,
        title: row.title || `Dataset video ${index + 1}`,
        thumbnailUrl: safeExternalStreamUrl(row.thumbnailUrl) ?? (youtubeId ? youtubeThumbnailUrl(youtubeId) : null),
        embedUrl,
        streamUrl,
        providerUrl: row.providerUrl,
        description: row.description,
        channelTitle: row.channelTitle,
        publishedAt: row.publishedAt,
        durationSeconds: row.durationSeconds,
        viewCount: row.viewCount,
        likeCount: row.likeCount,
        commentCount: row.commentCount,
        tags: row.tags,
        metadataJson: row.metadataJson,
        enrichmentStatus: row.enrichmentStatus,
        enrichedAt: row.enrichedAt,
        enrichmentError: row.enrichmentError,
        playable: row.playable && (row.source === 'platform' || Boolean(embedUrl) || Boolean(streamUrl)),
      }
    })
}

export function experimentTableRows(database: ExperimentDatabase, table: ExperimentTableName): Array<Record<string, unknown>> {
  if (table === 'videos') return database.videos as unknown as Array<Record<string, unknown>>
  if (table === 'users') return database.users as unknown as Array<Record<string, unknown>>
  if (table === 'interactions') return database.interactions as unknown as Array<Record<string, unknown>>
  if (table === 'algorithms') return database.algorithms as unknown as Array<Record<string, unknown>>
  if (table === 'feedbackQuestions') return database.feedbackQuestions as unknown as Array<Record<string, unknown>>
  if (table === 'questionnaireResponses') return database.questionnaireResponses as unknown as Array<Record<string, unknown>>
  if (table === 'rankingEvents') return (database.rankingEvents ?? []) as unknown as Array<Record<string, unknown>>
  return database.syntheticLlmCalls as unknown as Array<Record<string, unknown>>
}

export function experimentDatabaseJson(database: ExperimentDatabase): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      schema: EXPERIMENT_DATABASE_EXPORT_SCHEMA,
      database,
    },
    null,
    2,
  )
}
