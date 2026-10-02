import { ApiError } from '../api/client.ts'
import type { YouTubePlaylistImport, YouTubePlaylistItem } from '../api/endpoints.ts'
import { DATABASE_LIMITS, EXPERIMENT_LIMITS, RESEARCH_ERROR_CODES } from './experimentContract.ts'
import { parseExternalVideoIds } from './experiments/videoSources.ts'

/*
 * Importing a YouTube playlist into the builder's video list (dataset mode
 * "Import video IDs"): the server reads the playlist with the researcher's own
 * YouTube Data API key (`POST /research/youtube/playlist-items`); these pure
 * helpers append the videos to the list and word the outcome.
 */

export interface PlaylistAppendResult {
  /** The new video list. */
  videoIds: string
  added: number
  /** Playlist videos the list already had. */
  alreadyInList: number
  /** Videos left out because the list reached the study's video limit. */
  overLimit: number
  /** The titles were left out so the list fits its character limit. */
  titlesDropped: boolean
}

/** A title as a label of the `id | title` line format: one line, no `|`. */
function lineTitle(title: string): string {
  return title.replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
}

/**
 * Appends playlist videos to the researcher's video list, in playlist order,
 * as `id | title` lines. Videos the list already names (by id or URL) are not
 * added again. The list keeps within the study limits: at most
 * `maxRows` videos, and `maxLength` characters (titles are dropped first,
 * then the videos that still do not fit).
 */
export function appendPlaylistVideos(
  current: string,
  items: readonly Pick<YouTubePlaylistItem, 'videoId' | 'title'>[],
  limits: { maxRows: number; maxLength: number } = {
    maxRows: DATABASE_LIMITS.maxRowsPerTable,
    maxLength: EXPERIMENT_LIMITS.videoIdsMaxLength,
  },
): PlaylistAppendResult {
  const ids = new Set(parseExternalVideoIds(current).map((video) => video.id))
  const room = Math.max(0, limits.maxRows - ids.size)
  const fresh: Array<Pick<YouTubePlaylistItem, 'videoId' | 'title'>> = []
  let alreadyInList = 0
  for (const item of items) {
    if (ids.has(item.videoId)) {
      alreadyInList += 1
      continue
    }
    ids.add(item.videoId)
    fresh.push(item)
  }
  let taken = fresh.slice(0, room)

  const base = current.replace(/\s+$/, '')
  const prefix = base ? `${base}\n` : ''
  const budget = limits.maxLength - prefix.length
  const linesLength = (lines: string[]) => lines.reduce((sum, line) => sum + line.length, 0) + Math.max(0, lines.length - 1)
  let lines = taken.map((item) => {
    const title = lineTitle(item.title)
    return title ? `${item.videoId} | ${title}` : item.videoId
  })
  let titlesDropped = false
  if (linesLength(lines) > budget) {
    titlesDropped = lines.some((line, index) => line !== taken[index]!.videoId)
    lines = taken.map((item) => item.videoId)
    let used = 0
    let fits = 0
    for (const line of lines) {
      const next = used + (fits > 0 ? 1 : 0) + line.length
      if (next > budget) break
      used = next
      fits += 1
    }
    lines = lines.slice(0, fits)
    taken = taken.slice(0, fits)
  }

  return {
    videoIds: lines.length > 0 ? `${prefix}${lines.join('\n')}` : current,
    added: lines.length,
    alreadyInList,
    overLimit: fresh.length - taken.length,
    titlesDropped,
  }
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

/** The outcome of an import, one sentence per fact. */
export function playlistImportSummary(result: YouTubePlaylistImport, append: PlaylistAppendResult): string[] {
  const name = result.title ? `“${result.title}”` : 'the playlist'
  const lines = [
    append.added > 0
      ? `Added ${plural(append.added, 'video')} from ${name} to the end of the list.`
      : `No video was added from ${name}.`,
  ]
  const skipped: string[] = []
  if (result.skipped.private > 0) skipped.push(`${result.skipped.private} private`)
  if (result.skipped.deleted > 0) skipped.push(`${result.skipped.deleted} deleted`)
  if (result.skipped.duplicate > 0) skipped.push(`${plural(result.skipped.duplicate, 'repeat')} within the playlist`)
  if (append.alreadyInList > 0) skipped.push(`${append.alreadyInList} already in your list`)
  if (skipped.length > 0) lines.push(`Skipped: ${skipped.join(', ')}.`)
  if (result.truncated) {
    lines.push(`The playlist has ${result.total.toLocaleString('en')} entries: one import stops at ${DATABASE_LIMITS.maxRowsPerTable.toLocaleString('en')} videos or after about 25 seconds, so only its first ${plural(result.items.length, 'video')} were read.`)
  }
  if (append.overLimit > 0) {
    lines.push(`${plural(append.overLimit, 'video')} did not fit: a study has at most ${DATABASE_LIMITS.maxRowsPerTable.toLocaleString('en')} videos and ${EXPERIMENT_LIMITS.videoIdsMaxLength.toLocaleString('en')} characters of video list.`)
  }
  if (append.titlesDropped) lines.push('Titles were left out to keep the list within its size limit; they are looked up after saving.')
  return lines
}

export interface PlaylistImportProblem {
  message: string
  /** The field to fix, when one is at fault. */
  field: 'playlist' | 'key' | null
}

/** What to tell the researcher when an import failed (403 EMAIL_NOT_VERIFIED is the confirmation dialog's). */
export function playlistImportProblem(error: unknown): PlaylistImportProblem {
  if (!(error instanceof ApiError)) {
    return { message: 'The server could not be reached. Check your connection and try again.', field: null }
  }
  switch (error.code) {
    case RESEARCH_ERROR_CODES.youtubeKeyInvalid:
      return { message: error.message, field: 'key' }
    case RESEARCH_ERROR_CODES.playlistNotFound:
    case RESEARCH_ERROR_CODES.validation:
      return { message: error.message, field: 'playlist' }
    case RESEARCH_ERROR_CODES.youtubeQuotaExceeded:
    case RESEARCH_ERROR_CODES.youtubeUnavailable:
      return { message: error.message, field: null }
    case RESEARCH_ERROR_CODES.rateLimited:
      return {
        message: `Too many imports in a short time: try again in ${error.retryAfterSeconds ?? 60} seconds.`,
        field: null,
      }
    default:
      return { message: error.message || 'The playlist could not be imported.', field: null }
  }
}
