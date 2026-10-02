import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestUser, type TestUser } from './helpers/integration.js';
import { jsonResponse } from './helpers/research.js';
import { buildTestAppWith } from './helpers/session.js';
import { PLAYLIST_IMPORT_LIMITS, fetchYouTubePlaylist, parsePlaylistId } from '../src/modules/research/youtube-playlist.js';

// POST /research/youtube/playlist-items: a playlist read with the researcher's
// own YouTube Data API key, against a mocked YouTube Data API.

const KEY = 'AIzaSyTestKey_0123456789-abcdefghijklmn';
const PLAYLIST = 'PLabcdefghijklmnopqrstuvwxyz012345';

const videoId = (index: number) => `v${String(index).padStart(10, '0')}`;

type Entry = {
  snippet?: { title?: string; position?: number; resourceId?: { videoId?: string } };
  contentDetails?: { videoId?: string };
  status?: { privacyStatus?: string };
};

function entry(id: string, position: number, overrides: { title?: string; privacyStatus?: string } = {}): Entry {
  return {
    snippet: { title: overrides.title ?? `Title ${id}`, position, resourceId: { videoId: id } },
    contentDetails: { videoId: id },
    status: { privacyStatus: overrides.privacyStatus ?? 'public' },
  };
}

/** A fetch double that serves `entries` 50 per page and the playlist title; records the requested URLs. */
function stubYouTube(entries: Entry[], options: { title?: string } = {}) {
  const urls: URL[] = [];
  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.pathname.endsWith('/playlists')) {
      return jsonResponse({ items: options.title ? [{ snippet: { title: options.title } }] : [] });
    }
    const start = Number(url.searchParams.get('pageToken') ?? 0);
    const size = Number(url.searchParams.get('maxResults'));
    const next = start + size < entries.length ? String(start + size) : undefined;
    return jsonResponse({
      pageInfo: { totalResults: entries.length, resultsPerPage: size },
      items: entries.slice(start, start + size),
      ...(next ? { nextPageToken: next } : {}),
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, urls, itemPages: () => urls.filter((url) => url.pathname.endsWith('/playlistItems')) };
}

/** A YouTube error answer in Google's JSON error format. */
function googleError(status: number, reason: string, message = 'error', detailReason?: string) {
  return jsonResponse({
    error: {
      code: status,
      message,
      errors: [{ message, domain: 'youtube', reason }],
      ...(detailReason ? { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: detailReason }] } : {}),
    },
  }, status);
}

describe('playlist ids', () => {
  it.each([
    [PLAYLIST, PLAYLIST],
    [`  ${PLAYLIST}  `, PLAYLIST],
    [`https://www.youtube.com/playlist?list=${PLAYLIST}`, PLAYLIST],
    [`https://youtube.com/playlist?list=${PLAYLIST}&si=share123`, PLAYLIST],
    [`https://m.youtube.com/playlist?list=${PLAYLIST}`, PLAYLIST],
    [`https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=${PLAYLIST}&index=3`, PLAYLIST],
    [`https://youtu.be/dQw4w9WgXcQ?list=${PLAYLIST}`, PLAYLIST],
    [`https://music.youtube.com/playlist?list=OLAK5uy_kZ0123456789abcdefghijklmnopqrstu`, 'OLAK5uy_kZ0123456789abcdefghijklmnopqrstu'],
    [`www.youtube.com/playlist?list=${PLAYLIST}`, PLAYLIST],
    [`youtube.com/playlist?list=${PLAYLIST}`, PLAYLIST],
    [`https://www.youtube-nocookie.com/embed/videoseries?list=${PLAYLIST}`, PLAYLIST],
    ['UUabcdefghijklmnopqrstuv', 'UUabcdefghijklmnopqrstuv'],
    // A mix is passed on: YouTube decides, and its 404 explains mixes.
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ', 'RDdQw4w9WgXcQ'],
  ])('reads %s', (input, expected) => {
    expect(parsePlaylistId(input)).toBe(expected);
  });

  it.each([
    ['', /playlist link/],
    ['not a playlist', /playlist link/],
    ['https://vimeo.com/playlist?list=PLabcdefghijklmnop', /playlist link/],
    ['javascript:alert(1)//youtube.com?list=PLabcdefghijklmnop', /playlist link/],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', /no playlist/],
    ['https://www.youtube.com/playlist?list=PL<script>', /playlist link/],
    ['https://www.youtube.com/playlist?list=short', /playlist link/],
    ['https://www.youtube.com/playlist?list=WL', /Watch later/],
    ['LL', /Watch later/],
    ['x'.repeat(101), /playlist link/],
  ])('refuses %s', (input, message) => {
    expect(() => parsePlaylistId(input)).toThrow(message);
  });
});

describe('reading a playlist', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('follows the pages in playlist order, with the key and the parts it needs, and returns the playlist title', async () => {
    const entries = Array.from({ length: 120 }, (_, index) => entry(videoId(index), index));
    const { itemPages, urls } = stubYouTube(entries, { title: 'Lab playlist' });

    const result = await fetchYouTubePlaylist(PLAYLIST, KEY);
    expect(result).toMatchObject({ playlistId: PLAYLIST, title: 'Lab playlist', truncated: false, total: 120 });
    expect(result.skipped).toEqual({ private: 0, deleted: 0, duplicate: 0 });
    expect(result.items.map((item) => item.videoId)).toEqual(entries.map((_, index) => videoId(index)));
    expect(result.items[119]).toEqual({ videoId: videoId(119), title: `Title ${videoId(119)}`, position: 119 });

    expect(itemPages().map((url) => url.searchParams.get('pageToken'))).toEqual([null, '50', '100']);
    for (const url of itemPages()) {
      expect(url.origin + url.pathname).toBe('https://www.googleapis.com/youtube/v3/playlistItems');
      expect(url.searchParams.get('playlistId')).toBe(PLAYLIST);
      expect(url.searchParams.get('maxResults')).toBe('50');
      expect(url.searchParams.get('part')).toBe('snippet,contentDetails,status');
      expect(url.searchParams.get('key')).toBe(KEY);
    }
    // One more unit for the title.
    expect(urls.filter((url) => url.pathname.endsWith('/playlists'))).toHaveLength(1);
  });

  it('skips private, deleted and repeated videos and counts each reason', async () => {
    const entries = [
      entry(videoId(0), 0),
      entry(videoId(1), 1, { title: 'Private video', privacyStatus: 'private' }),
      entry(videoId(2), 2, { title: 'Deleted video', privacyStatus: 'privacyStatusUnspecified' }),
      entry(videoId(0), 3),
      entry(videoId(4), 4, { privacyStatus: 'unlisted' }),
      // Without a status part: the placeholder titles still tell.
      { snippet: { title: 'Private video', position: 5, resourceId: { videoId: videoId(5) } } },
      { snippet: { title: 'Deleted video', position: 6, resourceId: { videoId: videoId(6) } } },
      // No usable video id.
      { snippet: { title: 'Broken', position: 7, resourceId: {} }, status: { privacyStatus: 'public' } },
      entry(videoId(8), 8),
    ];
    stubYouTube(entries);

    const result = await fetchYouTubePlaylist(PLAYLIST, KEY);
    expect(result.items.map((item) => [item.videoId, item.position])).toEqual([[videoId(0), 0], [videoId(4), 4], [videoId(8), 8]]);
    expect(result.skipped).toEqual({ private: 2, deleted: 3, duplicate: 1 });
    expect(result).toMatchObject({ truncated: false, total: 9 });
    expect(result).not.toHaveProperty('title');
  });

  it('stops at the study video limit and says the playlist was truncated', async () => {
    const entries = Array.from({ length: 200 }, (_, index) => entry(videoId(index), index));
    const { itemPages } = stubYouTube(entries);

    const partial = await fetchYouTubePlaylist(PLAYLIST, KEY, { maxItems: 120 });
    expect(partial.items).toHaveLength(120);
    expect(partial).toMatchObject({ truncated: true, total: 200 });
    expect(itemPages()).toHaveLength(3);

    // Exactly at the limit with nothing left: not truncated.
    stubYouTube(entries.slice(0, 100));
    expect(await fetchYouTubePlaylist(PLAYLIST, KEY, { maxItems: 100 })).toMatchObject({ truncated: false, total: 100 });
    // At the limit at a page boundary with more pages: truncated without reading them.
    const more = stubYouTube(entries);
    expect(await fetchYouTubePlaylist(PLAYLIST, KEY, { maxItems: 100 })).toMatchObject({ truncated: true });
    expect(more.itemPages()).toHaveLength(2);
  });

  it('never reads more than the study maximum, however long the playlist', async () => {
    let served = 0;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/playlists')) return jsonResponse({ items: [] });
      const page = Array.from({ length: 50 }, () => entry(videoId(served), served++));
      return jsonResponse({ pageInfo: { totalResults: 1_000_000 }, items: page, nextPageToken: `p${served}` });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchYouTubePlaylist(PLAYLIST, KEY);
    expect(result.items).toHaveLength(PLAYLIST_IMPORT_LIMITS.maxItems);
    expect(result).toMatchObject({ truncated: true, total: 1_000_000 });
    expect(fetchMock.mock.calls.length).toBe(PLAYLIST_IMPORT_LIMITS.maxItems / 50 + 1);
  });

  it('returns what it read when the import deadline passes, and 503 when nothing was read', async () => {
    const entries = Array.from({ length: 120 }, (_, index) => entry(videoId(index), index));
    const hangAfterFirstPage = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/playlists')) return jsonResponse({ items: [] });
      if (!url.searchParams.get('pageToken')) {
        return jsonResponse({ pageInfo: { totalResults: 120 }, items: entries.slice(0, 50), nextPageToken: '50' });
      }
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
    });
    vi.stubGlobal('fetch', hangAfterFirstPage);
    const partial = await fetchYouTubePlaylist(PLAYLIST, KEY, { deadlineMs: 100 });
    expect(partial.items).toHaveLength(50);
    expect(partial).toMatchObject({ truncated: true, total: 120 });

    vi.stubGlobal('fetch', vi.fn((_input: string | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    })));
    await expect(fetchYouTubePlaylist(PLAYLIST, KEY, { deadlineMs: 100 })).rejects.toMatchObject({
      statusCode: 503,
      code: 'YOUTUBE_UNAVAILABLE',
    });
  });
});

describe('POST /research/youtube/playlist-items', () => {
  let app: FastifyInstance;
  let researcher: TestUser;
  const logLines: string[] = [];

  beforeAll(async () => {
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        logLines.push(String(chunk));
        callback();
      },
    });
    app = await buildTestAppWith({ logStream: sink });
    researcher = await createTestUser({ accountType: 'researcher' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await app.close();
    // Whatever happened, the key never reached a log line.
    expect(logLines.join('\n')).not.toContain(KEY);
  });

  function importPlaylist(payload: unknown, user: TestUser = researcher) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/research/youtube/playlist-items',
      headers: user.headers,
      payload: payload as Record<string, unknown>,
    });
  }

  it('answers the playlist videos for a researcher, and never echoes the key', async () => {
    const entries = [entry(videoId(0), 0), entry(videoId(1), 1, { privacyStatus: 'private', title: 'Private video' }), entry(videoId(2), 2)];
    stubYouTube(entries, { title: 'Pilot videos' });

    const response = await importPlaylist({ playlist: `https://www.youtube.com/playlist?list=${PLAYLIST}`, youtubeApiKey: ` ${KEY} ` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      playlistId: PLAYLIST,
      title: 'Pilot videos',
      items: [
        { videoId: videoId(0), title: `Title ${videoId(0)}`, position: 0 },
        { videoId: videoId(2), title: `Title ${videoId(2)}`, position: 2 },
      ],
      skipped: { private: 1, deleted: 0, duplicate: 0 },
      truncated: false,
      total: 3,
    });
    expect(response.body).not.toContain(KEY);
  });

  it('requires a researcher with a confirmed email address, and a strict body', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const participant = await createTestUser({ accountType: 'participant' });
    const unconfirmed = await createTestUser({ accountType: 'researcher', emailVerified: false });
    const body = { playlist: PLAYLIST, youtubeApiKey: KEY };

    const anonymous = await app.inject({ method: 'POST', url: '/api/v1/research/youtube/playlist-items', payload: body });
    expect(anonymous.statusCode).toBe(401);
    expect((await importPlaylist(body, participant)).json().error.code).toBe('FORBIDDEN');
    const notConfirmed = await importPlaylist(body, unconfirmed);
    expect(notConfirmed.statusCode).toBe(403);
    expect(notConfirmed.json().error.code).toBe('EMAIL_NOT_VERIFIED');

    const unknownField = await importPlaylist({ ...body, maxItems: 5 });
    expect(unknownField.statusCode).toBe(400);
    expect(unknownField.json().error.code).toBe('VALIDATION');
    const badPlaylist = await importPlaylist({ ...body, playlist: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    expect(badPlaylist.statusCode).toBe(400);
    expect(badPlaylist.json().error).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/no playlist/) });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 400 YOUTUBE_KEY_INVALID for a missing or malformed key without calling YouTube', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    for (const payload of [{ playlist: PLAYLIST }, { playlist: PLAYLIST, youtubeApiKey: '   ' }, { playlist: PLAYLIST, youtubeApiKey: 'AIza key with spaces' }]) {
      const response = await importPlaylist(payload);
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('YOUTUBE_KEY_INVALID');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['an invalid key', () => googleError(400, 'badRequest', 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID'), 400, 'YOUTUBE_KEY_INVALID', /copied the whole key/],
    ['an API not enabled for the key', () => googleError(403, 'accessNotConfigured', 'YouTube Data API v3 has not been used in project 123456 before', 'SERVICE_DISABLED'), 400, 'YOUTUBE_KEY_INVALID', /not enabled/],
    ['a key restricted to other callers', () => googleError(403, 'forbidden', 'Requests from this client are blocked.', 'API_KEY_IP_ADDRESS_BLOCKED'), 400, 'YOUTUBE_KEY_INVALID', /restrictions/],
    ['a missing playlist', () => googleError(404, 'playlistNotFound'), 404, 'PLAYLIST_NOT_FOUND', /not found, or it is private/],
    ['a private playlist', () => googleError(403, 'playlistItemsNotAccessible'), 404, 'PLAYLIST_NOT_FOUND', /private/],
    ['a spent quota', () => googleError(403, 'quotaExceeded', 'The request cannot be completed because you have exceeded your quota.'), 429, 'YOUTUBE_QUOTA_EXCEEDED', /quota/],
    ['YouTube failing', () => googleError(500, 'backendError'), 503, 'YOUTUBE_UNAVAILABLE', /could not be reached/],
    ['a network error', () => Promise.reject(new TypeError(`fetch failed for https://www.googleapis.com/youtube/v3/playlistItems?key=${KEY}`)), 503, 'YOUTUBE_UNAVAILABLE', /network error/],
  ])('maps %s', async (_label, answer, status, code, message) => {
    vi.stubGlobal('fetch', vi.fn(async () => answer()));
    const response = await importPlaylist({ playlist: PLAYLIST, youtubeApiKey: KEY });
    expect(response.statusCode).toBe(status);
    expect(response.json().error).toMatchObject({ code, message: expect.stringMatching(message) });
    // Google's own text (which can name the key's project) is not passed on.
    expect(response.body).not.toContain('123456');
    expect(response.body).not.toContain(KEY);
  });

  it('explains that mixes cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => googleError(404, 'playlistNotFound')));
    const response = await importPlaylist({ playlist: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ', youtubeApiKey: KEY });
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toMatchObject({ code: 'PLAYLIST_NOT_FOUND', message: expect.stringMatching(/mixes/) });
  });
});
