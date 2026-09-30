import { parseUserRows } from './algorithms.ts'
import { parseInteractionRows } from './csv.ts'
import type {
  ExistingDatasetSource,
  ExperimentDefinitionTables,
  ExperimentDisplayVideoItem,
  ExperimentDraft,
  ExperimentImportTables,
  ExperimentInteractionRow,
  ExperimentUserRow,
  ExperimentVideoRow,
  ExperimentVideoSummaryRow,
  ExternalVideoItem,
} from './types.ts'
import { YOUTUBE_VIDEO_ID_PATTERN } from '../experimentContract.ts'
import {
  extractYouTubeId,
  parseExternalVideoIds,
  safeExternalStreamUrl,
  youtubeEmbedUrl,
  youtubeThumbnailUrl,
} from './videoSources.ts'

/*
 * The experiment "database" as the client sees it (contract C15):
 * - a save (`PUT …/database`) sends the draft plus the researcher's imports,
 *   derived here from the complete draft (raw import fields) or, for an
 *   "existing dataset" study, from imported rows read from the server; the
 *   server derives the arm and questionnaire rows itself;
 * - studies are served with their definition tables only (videos without
 *   provider metadata, arms, questions); result tables are paged or exported
 *   by the server and never cached in the browser.
 */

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

/**
 * Video rows derived from the draft. They carry no enrichment: the server
 * keeps the stored enrichment (and playability) of every video id it already
 * has (`preserveExistingEnrichment`), so a save never wipes provider metadata
 * the client did not load.
 */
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

/**
 * The researcher imports of a save, derived from a complete draft: videos
 * from the video lists, imported participants from `userIds`, imported
 * interactions from the interaction CSV. Only researcher imports are sent —
 * arm and questionnaire rows are derived by the server from the draft, and
 * participant, questionnaire, LLM and ranking rows are written by the server
 * alone.
 */
export function buildExperimentDatabase(experiment: ExperimentDraft): ExperimentImportTables {
  const interactions = parseInteractionRows(experiment.interactions, experiment)
  return {
    videos: videoRowsForExperiment(experiment, interactions),
    users: parseUserRows(experiment.userIds, experiment),
    interactions,
  }
}

/**
 * The `database` of an "existing dataset" study: the source's videos (plus the
 * configured warm-up/training videos), its human participants and all its
 * interactions, stored as this study's researcher imports. The source is a
 * shared dataset's tables on creation, or this study's own imported rows when
 * it is edited (so a save never drops rows the builder did not load).
 */
export function buildExperimentDatabaseFromExistingDataset(
  experiment: ExperimentDraft,
  source: ExistingDatasetSource,
): ExperimentImportTables {
  const base = buildExperimentDatabase(experiment)
  const sourceUsers = source.users
    .filter((user) => user.source !== 'synthetic')
    .map((user): ExperimentUserRow => ({
      experimentId: experiment.id,
      userId: user.userId,
      source: 'imported',
      profile: user.profile,
      contactAgain: false,
      algorithmId: user.algorithmId,
      assignmentSource: 'unassigned',
      joinedAt: user.joinedAt,
    }))
  const sourceVideos = source.videos.map((video) => ({
    ...video,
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
    users: mergeRows(sourceUsers, base.users, (row) => row.userId),
    // Server rows: their video ids are already the study's ids.
    interactions: source.interactions.map((interaction, index) => ({
      ...interaction,
      experimentId: experiment.id,
      interactionId: interaction.interactionId || `imported-${index + 1}`,
      source: 'imported' as const,
    })),
  }
}

/** Later rows win on equal keys; rows without a key are dropped. */
export function mergeRows<T>(baseRows: T[], laterRows: T[] | undefined, getKey: (row: T) => string): T[] {
  const rows = new Map<string, T>()
  for (const row of baseRows) {
    const key = getKey(row)
    if (key) rows.set(key, row)
  }
  for (const row of laterRows ?? []) {
    const key = getKey(row)
    if (key) rows.set(key, row)
  }
  return Array.from(rows.values())
}

/** Structural check of a payload's `database` (definition tables; contract C15). */
export function isExperimentDefinitionTables(value: unknown): value is ExperimentDefinitionTables {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<ExperimentDefinitionTables>
  return Boolean(candidate.experiment && typeof candidate.experiment === 'object')
    && Array.isArray(candidate.videos)
    && Array.isArray(candidate.algorithms)
    && Array.isArray(candidate.feedbackQuestions)
}

/** The study videos in dataset order, playable only when a safe player URL can be rebuilt. */
export function existingDatasetVideoItems(videos: readonly ExperimentVideoSummaryRow[]): ExperimentDisplayVideoItem[] {
  return videos
    .filter((row) => row.videoId !== 'platform-feed')
    .slice()
    .sort((left, right) => left.position - right.position)
    .map((row, index) => {
      const providerValue = row.providerUrl || row.sourceId || row.url
      // Stored URLs are data, never trusted for playback: YouTube embeds are
      // rebuilt from a validated id on the fixed origin and direct streams must
      // be http(s). Rows failing both stay listed but unplayable.
      const youtubeId = row.source === 'youtube'
        ? (YOUTUBE_VIDEO_ID_PATTERN.test(row.sourceId.trim()) ? row.sourceId.trim() : extractYouTubeId(providerValue))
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
        enrichmentStatus: row.enrichmentStatus,
        enrichedAt: row.enrichedAt,
        enrichmentError: row.enrichmentError,
        playable: row.playable && (row.source === 'platform' || Boolean(embedUrl) || Boolean(streamUrl)),
      }
    })
}

/** Parsed external video ids enriched with the study's video rows (titles, thumbnails, playability). */
export function hydrateExternalVideoItems(
  videos: readonly ExperimentVideoSummaryRow[],
  items: ExternalVideoItem[],
): ExperimentDisplayVideoItem[] {
  const byVideoId = new Map(videos.map((video) => [video.videoId, video]))
  const bySource = new Map(videos.map((video) => [`${video.source}:${video.sourceId}`, video]))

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
      enrichmentStatus: row?.enrichmentStatus ?? 'pending',
      enrichedAt: row?.enrichedAt ?? '',
      enrichmentError: row?.enrichmentError ?? '',
      playable: row?.playable ?? item.source !== 'unsupported',
    }
  })
}
