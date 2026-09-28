import type { DatasetMode, ExperimentDraft, ExternalVideoItem } from './types.ts'

export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/
const DIRECT_VIDEO_URL_RE = /^https?:\/\/.+\.(mp4|m4v|webm|ogg)(\?.*)?$/i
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
  if (!YOUTUBE_ID_RE.test(id)) return null
  const url = new URL(`/embed/${id}`, YOUTUBE_EMBED_ORIGIN)
  url.searchParams.set('rel', '0')
  url.searchParams.set('playsinline', '1')
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url.toString()
}

export function youtubeThumbnailUrl(videoId: string): string | null {
  const id = videoId.trim()
  return YOUTUBE_ID_RE.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null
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
  if (YOUTUBE_ID_RE.test(trimmed)) return trimmed

  try {
    const url = new URL(trimmed)
    const host = url.hostname.replace(/^www\./, '')
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
      const watchId = url.searchParams.get('v')
      if (watchId && YOUTUBE_ID_RE.test(watchId)) return watchId

      const parts = url.pathname.split('/').filter(Boolean)
      const marker = parts.findIndex((part) => part === 'shorts' || part === 'embed' || part === 'live')
      const pathId = marker >= 0 ? parts[marker + 1] : null
      if (pathId && YOUTUBE_ID_RE.test(pathId)) return pathId
    }

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0]
      if (id && YOUTUBE_ID_RE.test(id)) return id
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
          id: `youtube:${youtubeId}`,
          source: 'youtube',
          sourceId: youtubeId,
          raw: parsed.id,
          title: externalVideoTitle(youtubeId, index, parsed.title),
          thumbnailUrl: youtubeThumbnailUrl(youtubeId),
          embedUrl: youtubeEmbedUrl(youtubeId),
          streamUrl: null,
        } satisfies ExternalVideoItem
      }

      const streamUrl = DIRECT_VIDEO_URL_RE.test(parsed.id) ? safeExternalStreamUrl(parsed.id) : null
      if (streamUrl) {
        return {
          id: `direct:${parsed.id}`,
          source: 'directUrl',
          sourceId: parsed.id,
          raw: parsed.id,
          title: externalVideoTitle(parsed.id, index, parsed.title),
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

function configuredVideoIds(datasetMode: DatasetMode, values: string): string[] {
  const ids = datasetMode === 'existing'
    ? values
        .split('\n')
        .map((line) => splitVideoLine(line.trim()).id)
        .map((id) => {
          const youtubeId = extractYouTubeId(id)
          if (youtubeId) return `youtube:${youtubeId}`
          if (DIRECT_VIDEO_URL_RE.test(id)) return `direct:${id}`
          return id
        })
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
