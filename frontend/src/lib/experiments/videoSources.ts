import { YOUTUBE_VIDEO_ID_PATTERN } from '../experimentContract.ts'
import type { DatasetMode, ExperimentDraft, ExternalVideoItem } from './types.ts'

const DIRECT_VIDEO_URL_RE = /^https?:\/\/.+\.(mp4|m4v|webm|ogg)(\?.*)?$/i
const DIRECT_ID_PREFIX = 'direct:'
const PREFIXED_YOUTUBE_ID_RE = /^\s*youtube:/i
const YOUTUBE_EMBED_ORIGIN = 'https://www.youtube-nocookie.com'

function parseMaybeJsonLine(line: string): { id: string; title?: string } | null {
  if (!line.startsWith('{')) return null
  try {
    const parsed = JSON.parse(line) as { id?: unknown; videoId?: unknown; url?: unknown; title?: unknown }
    const id =
      typeof parsed.id === 'string'
        ? parsed.id
        : typeof parsed.videoId === 'string'
          ? parsed.videoId
          : typeof parsed.url === 'string'
            ? parsed.url
            : ''
    if (!id.trim()) return null
    return { id: id.trim(), title: typeof parsed.title === 'string' ? parsed.title.trim() : undefined }
  } catch {
    return null
  }
}

function splitVideoLine(line: string): { id: string; title?: string } {
  const json = parseMaybeJsonLine(line)
  if (json) return json

  const separator = line.includes('|') ? '|' : !line.startsWith('http') && line.includes(',') ? ',' : null
  if (!separator) return { id: line.trim() }

  const [id, ...titleParts] = line.split(separator)
  return { id: id.trim(), title: titleParts.join(separator).trim() || undefined }
}

/**
 * Builds a YouTube embed URL exclusively from a validated 11-character video id
 * on the fixed privacy-enhanced origin. Anything else yields null, so a stored
 * `javascript:` or foreign URL can never reach an iframe `src`.
 */
export function youtubeEmbedUrl(
  videoId: string,
  params: Record<string, string> = {},
): string | null {
  const id = videoId.trim()
  if (!YOUTUBE_VIDEO_ID_PATTERN.test(id)) return null
  const url = new URL(`/embed/${id}`, YOUTUBE_EMBED_ORIGIN)
  url.searchParams.set('rel', '0')
  url.searchParams.set('playsinline', '1')
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url.toString()
}

export function youtubeThumbnailUrl(videoId: string): string | null {
  const id = videoId.trim()
  return YOUTUBE_VIDEO_ID_PATTERN.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null
}

/** Accepts only absolute http(s) URLs for direct `<video src>`; rejects every other scheme. */
export function safeExternalStreamUrl(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

export function extractYouTubeId(value: string): string | null {
  const trimmed = value.trim()
  if (YOUTUBE_VIDEO_ID_PATTERN.test(trimmed)) return trimmed

  try {
    const url = new URL(trimmed)
    const host = url.hostname.replace(/^www\./, '')
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
      const watchId = url.searchParams.get('v')
      if (watchId && YOUTUBE_VIDEO_ID_PATTERN.test(watchId)) return watchId

      const parts = url.pathname.split('/').filter(Boolean)
      const marker = parts.findIndex((part) => part === 'shorts' || part === 'embed' || part === 'live')
      const pathId = marker >= 0 ? parts[marker + 1] : null
      if (pathId && YOUTUBE_VIDEO_ID_PATTERN.test(pathId)) return pathId
    }

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0]
      if (id && YOUTUBE_VIDEO_ID_PATTERN.test(id)) return id
    }
  } catch {
    /* Not a URL; fall through to unsupported. */
  }

  return null
}

function externalVideoTitle(sourceId: string, index: number, title?: string): string {
  const clean = title?.trim()
  return clean || `Study video ${index + 1} (${sourceId})`
}

/** A direct stream URL named by a video reference (`https://….mp4` or its id `direct:https://….mp4`). */
function directVideoUrl(reference: string): string | null {
  const url = reference.startsWith(DIRECT_ID_PREFIX) ? reference.slice(DIRECT_ID_PREFIX.length) : reference
  return DIRECT_VIDEO_URL_RE.test(url) ? url : null
}

/** The `youtube:<id>` form, which is not a video id: the API refuses it (400). */
export function isPrefixedYouTubeId(value: string): boolean {
  return PREFIXED_YOUTUBE_ID_RE.test(value)
}

/**
 * The study video id a researcher-typed reference names (API-CONTRACT.md
 * "Video ids"): a YouTube id or URL is the bare 11-character YouTube id, a
 * direct stream URL is `direct:<url>`, anything else (a platform or dataset
 * id) is kept as typed. The video rows `parseExternalVideoIds` builds carry
 * exactly these ids, so interactions, rankings, progress and the video table
 * name a video the same way. Ids pass through unchanged.
 */
export function studyVideoId(reference: string): string {
  const trimmed = reference.trim()
  const youtubeId = extractYouTubeId(trimmed)
  if (youtubeId) return youtubeId
  const directUrl = directVideoUrl(trimmed)
  return directUrl ? `${DIRECT_ID_PREFIX}${directUrl}` : trimmed
}

/** `studyVideoId` of every entry of a `|`-separated list, blanks dropped. */
export function studyVideoIdList(references: string): string {
  return references.split('|').map(studyVideoId).filter(Boolean).join('|')
}

/**
 * Parses the researcher's video list into video rows named by their study
 * video id (`studyVideoId`): YouTube videos by the bare id, direct URLs by
 * `direct:<url>`; unusable lines get an `unsupported:` id (not playable).
 */
export function parseExternalVideoIds(videoIds: string): ExternalVideoItem[] {
  return videoIds
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line, index) => {
      const parsed = splitVideoLine(line)
      const youtubeId = extractYouTubeId(parsed.id)
      if (youtubeId) {
        return {
          id: youtubeId,
          source: 'youtube',
          sourceId: youtubeId,
          raw: parsed.id,
          title: externalVideoTitle(youtubeId, index, parsed.title),
          thumbnailUrl: youtubeThumbnailUrl(youtubeId),
          embedUrl: youtubeEmbedUrl(youtubeId),
          streamUrl: null,
        } satisfies ExternalVideoItem
      }

      const directUrl = directVideoUrl(parsed.id)
      const streamUrl = directUrl ? safeExternalStreamUrl(directUrl) : null
      if (directUrl && streamUrl) {
        return {
          id: `${DIRECT_ID_PREFIX}${directUrl}`,
          source: 'directUrl',
          sourceId: directUrl,
          raw: directUrl,
          title: externalVideoTitle(directUrl, index, parsed.title),
          thumbnailUrl: null,
          embedUrl: null,
          streamUrl,
        } satisfies ExternalVideoItem
      }

      return {
        id: `unsupported:${index}:${parsed.id}`,
        source: 'unsupported',
        sourceId: parsed.id,
        raw: parsed.id,
        title: externalVideoTitle(parsed.id, index, parsed.title),
        thumbnailUrl: null,
        embedUrl: null,
        streamUrl: null,
      } satisfies ExternalVideoItem
    })
}

/* ---------- videos hosted on this platform (dataset mode `platform`) ---------- */

/**
 * One picked platform video: its platform id and a label for the builder (the
 * title shown by the picker, or the study row's catalog title after a reload;
 * never saved: the server keeps a video's details with the catalog).
 */
export interface PlatformVideoSelection {
  id: string
  title: string
}

/** Titles are labels on one line: no line breaks, no `|` (the line separator), at most 200 characters. */
function selectionTitle(title: string): string {
  return title.replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
}

/**
 * The platform videos a `platform` study uses, from the draft's `videoIds`:
 * one id per line, in study order (an `id | title` line is read too: the
 * title becomes the label; `#` lines and duplicates are ignored).
 */
export function parsePlatformVideoSelection(videoIds: string): PlatformVideoSelection[] {
  const seen = new Set<string>()
  const selection: PlatformVideoSelection[] = []
  for (const raw of videoIds.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const [id = '', ...title] = line.split('|')
    const videoId = id.trim()
    if (!videoId || seen.has(videoId)) continue
    seen.add(videoId)
    selection.push({ id: videoId, title: selectionTitle(title.join('|')) })
  }
  return selection
}

/**
 * The draft's `videoIds` of a `platform` study: the picked ids, one per line,
 * in study order. Titles are not saved (the server stores ids only, and a
 * study's rows copy each video's details from the catalog, blank while it is
 * deleted or private).
 */
export function serializePlatformVideoSelection(selection: readonly PlatformVideoSelection[]): string {
  return selection
    .map((video) => video.id.trim())
    .filter(Boolean)
    .join('\n')
}

/** A reloaded selection labelled with the study's video rows (their catalog titles; blank while unavailable). */
export function labelPlatformVideoSelection(
  selection: readonly PlatformVideoSelection[],
  rows: ReadonlyArray<{ videoId: string; title: string }>,
): PlatformVideoSelection[] {
  const titles = new Map(rows.map((row) => [row.videoId, row.title]))
  return selection.map((video) => ({ id: video.id, title: video.title || selectionTitle(titles.get(video.id) ?? '') }))
}

/** The platform's own thumbnail path of a platform video (same origin; public and unlisted videos need no token). */
export function platformThumbnailPath(videoId: string): string {
  return `/media/videos/${encodeURIComponent(videoId)}/thumb`
}

/** The platform's watch path of a platform video. */
export function platformWatchPath(videoId: string): string {
  return `/watch/${encodeURIComponent(videoId)}`
}

/**
 * Studies whose dataset is a set of stored video rows named by id — a copy of
 * a shared dataset (`existing`) or videos hosted on this platform
 * (`platform`) — rather than parsed from YouTube/direct references. Their
 * warm-up and training lists name dataset videos by id, and participants see
 * their platform videos in the platform's own feed and watch pages.
 */
export function isStoredDatasetMode(datasetMode: DatasetMode): boolean {
  return datasetMode === 'existing' || datasetMode === 'platform'
}

function configuredVideoIds(datasetMode: DatasetMode, values: string): string[] {
  const ids = isStoredDatasetMode(datasetMode)
    ? values
        .split('\n')
        .map((line) => studyVideoId(splitVideoLine(line.trim()).id))
        .filter(Boolean)
    : parseExternalVideoIds(values).map((video) => video.id)
  return Array.from(new Set(ids))
}

export function experimentWarmupVideoIds(
  experiment: Pick<ExperimentDraft, 'datasetMode' | 'warmupVideoIds'>,
): string[] {
  return configuredVideoIds(experiment.datasetMode, experiment.warmupVideoIds)
}

export function experimentTrainingVideoIds(
  experiment: Pick<ExperimentDraft, 'datasetMode' | 'trainingVideoIds'>,
): string[] {
  return configuredVideoIds(experiment.datasetMode, experiment.trainingVideoIds)
}
