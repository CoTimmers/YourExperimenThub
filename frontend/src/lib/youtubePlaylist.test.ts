import { describe, expect, it } from 'vitest'
import { ApiError } from '../api/client'
import type { YouTubePlaylistImport } from '../api/endpoints'
import { appendPlaylistVideos, playlistImportProblem, playlistImportSummary } from './youtubePlaylist'

const YT1 = 'dQw4w9WgXcQ'
const YT2 = 'M7lc1UVf-VE'
const YT3 = 'aqz-KE-bpKQ'
const YT4 = 'ScMzIvxBSi4'

function playlist(overrides: Partial<YouTubePlaylistImport> = {}): YouTubePlaylistImport {
  return {
    playlistId: 'PLabcdefghijklmnop',
    title: 'Pilot videos',
    items: [],
    skipped: { private: 0, deleted: 0, duplicate: 0 },
    truncated: false,
    total: 0,
    ...overrides,
  }
}

describe('appending playlist videos to the video list', () => {
  it('appends in playlist order as id | title lines, leaving out videos the list already names (by id or URL)', () => {
    const current = `${YT1} | Mine\nhttps://www.youtube.com/watch?v=${YT2}\n`
    const result = appendPlaylistVideos(current, [
      { videoId: YT3, title: 'Third | with a pipe\nand a line break' },
      { videoId: YT1, title: 'Already there' },
      { videoId: YT2, title: 'Also there, as a URL' },
      { videoId: YT4, title: '' },
    ])
    expect(result).toEqual({
      videoIds: `${YT1} | Mine\nhttps://www.youtube.com/watch?v=${YT2}\n${YT3} | Third with a pipe and a line break\n${YT4}`,
      added: 2,
      alreadyInList: 2,
      overLimit: 0,
      titlesDropped: false,
    })
  })

  it('starts an empty list without a blank first line, and leaves the list unchanged when nothing is new', () => {
    expect(appendPlaylistVideos('', [{ videoId: YT1, title: 'One' }]).videoIds).toBe(`${YT1} | One`)
    const unchanged = appendPlaylistVideos(`${YT1}\n\n`, [{ videoId: YT1, title: 'One' }])
    expect(unchanged).toMatchObject({ videoIds: `${YT1}\n\n`, added: 0, alreadyInList: 1 })
  })

  it('stops at the study video limit', () => {
    const result = appendPlaylistVideos(YT1, [
      { videoId: YT2, title: 'a' },
      { videoId: YT3, title: 'b' },
      { videoId: YT4, title: 'c' },
    ], { maxRows: 3, maxLength: 1_000 })
    expect(result).toMatchObject({ videoIds: `${YT1}\n${YT2} | a\n${YT3} | b`, added: 2, overLimit: 1 })
  })

  it('drops the titles first, then the videos that still do not fit the character limit', () => {
    const items = [YT2, YT3, YT4].map((videoId) => ({ videoId, title: 'A long title that does not fit' }))
    const withoutTitles = appendPlaylistVideos(YT1, items, { maxRows: 100, maxLength: 47 })
    expect(withoutTitles).toMatchObject({ videoIds: `${YT1}\n${YT2}\n${YT3}\n${YT4}`, added: 3, overLimit: 0, titlesDropped: true })
    const cut = appendPlaylistVideos(YT1, items, { maxRows: 100, maxLength: 35 })
    expect(cut).toMatchObject({ videoIds: `${YT1}\n${YT2}\n${YT3}`, added: 2, overLimit: 1, titlesDropped: true })
    expect(cut.videoIds.length).toBeLessThanOrEqual(35)
  })
})

describe('the import summary', () => {
  it('says what was added and why entries were left out', () => {
    const result = playlist({ skipped: { private: 1, deleted: 2, duplicate: 1 }, total: 8 })
    const lines = playlistImportSummary(result, { videoIds: '', added: 3, alreadyInList: 1, overLimit: 0, titlesDropped: false })
    expect(lines).toEqual([
      'Added 3 videos from “Pilot videos” to the end of the list.',
      'Skipped: 1 private, 2 deleted, 1 repeat within the playlist, 1 already in your list.',
    ])
  })

  it('tells about a truncated playlist, the study limit and dropped titles', () => {
    const result = playlist({ title: undefined, truncated: true, total: 30_000, items: [{ videoId: YT1, title: '', position: 0 }] })
    const lines = playlistImportSummary(result, { videoIds: '', added: 1, alreadyInList: 0, overLimit: 2, titlesDropped: true })
    expect(lines[0]).toBe('Added 1 video from the playlist to the end of the list.')
    expect(lines.join(' ')).toMatch(/The playlist has 30,000 entries: one import stops at 25,000 videos .* only its first 1 video were read/)
    expect(lines.join(' ')).toMatch(/2 videos did not fit: a study has at most 25,000 videos/)
    expect(lines.join(' ')).toMatch(/Titles were left out/)
  })
})

describe('import problems', () => {
  it('points at the field to fix and keeps the server message', () => {
    expect(playlistImportProblem(new ApiError(400, 'YOUTUBE_KEY_INVALID', 'YouTube rejected this API key'))).toEqual({ message: 'YouTube rejected this API key', field: 'key' })
    expect(playlistImportProblem(new ApiError(404, 'PLAYLIST_NOT_FOUND', 'Not found, or private'))).toEqual({ message: 'Not found, or private', field: 'playlist' })
    expect(playlistImportProblem(new ApiError(400, 'VALIDATION', 'This link has no playlist'))).toEqual({ message: 'This link has no playlist', field: 'playlist' })
    expect(playlistImportProblem(new ApiError(429, 'YOUTUBE_QUOTA_EXCEEDED', 'Quota spent'))).toEqual({ message: 'Quota spent', field: null })
    expect(playlistImportProblem(new ApiError(503, 'YOUTUBE_UNAVAILABLE', 'YouTube could not be reached'))).toEqual({ message: 'YouTube could not be reached', field: null })
    expect(playlistImportProblem(new ApiError(429, 'RATE_LIMITED', 'slow down', 12)).message).toBe('Too many imports in a short time: try again in 12 seconds.')
    expect(playlistImportProblem(new TypeError('Failed to fetch')).message).toMatch(/could not be reached/)
  })
})
