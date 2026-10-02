import { z } from 'zod';
import { AppError, badRequest } from '../../lib/errors.js';
import { readExternalResponseJson, readExternalResponseTextPrefix } from '../../lib/http-response.js';
import { MAX_ROWS, RESEARCH_ERROR_CODES } from './schemas.js';
import { YOUTUBE_VIDEO_ID_PATTERN } from './video-ids.js';

// `POST /research/youtube/playlist-items` (API-CONTRACT.md "Importing a
// YouTube playlist"): the videos of a YouTube playlist, read with the
// researcher's own YouTube Data API key (sent with this request only, never
// stored; the logger redacts `youtubeApiKey` and `key=` query parameters).
// The builder appends them to the study's video list.

export const PLAYLIST_IMPORT_LIMITS = {
  /** Videos one import returns at most: a study's video table holds MAX_ROWS rows. */
  maxItems: MAX_ROWS,
  /** `playlist` (a link or an id). */
  playlistMaxLength: 2_000,
  /** `youtubeApiKey` (the enrichment route's bound). */
  youtubeApiKeyMaxLength: 300,
} as const;

/**
 * The request body (strict). A missing or empty key is not a validation error
 * but `400 YOUTUBE_KEY_INVALID`, like a key YouTube refuses.
 */
export const PlaylistImportSchema = z.object({
  playlist: z.string().trim().min(1, 'Enter a YouTube playlist link or id').max(PLAYLIST_IMPORT_LIMITS.playlistMaxLength),
  youtubeApiKey: z.string().trim().max(PLAYLIST_IMPORT_LIMITS.youtubeApiKeyMaxLength).default(''),
}).strict();

/** `playlistItems.list` pages (50 items, 1 quota unit each). */
const PAGE_SIZE = 50;
/** Hard bound on the pages of one import (and so on the quota it spends). */
const MAX_PAGES = Math.ceil(MAX_ROWS / PAGE_SIZE);
/** One YouTube request. */
const REQUEST_TIMEOUT_MS = 8_000;
/** The whole import, well under nginx's 75 s read timeout; what was read by then is returned (truncated). */
const IMPORT_DEADLINE_MS = 25_000;
/** A page of 50 items with full descriptions stays far below this. */
const MAX_PAGE_BYTES = 2 * 1024 * 1024;

const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3';
const PLAYLIST_ID_PATTERN = /^[A-Za-z0-9_-]{10,100}$/;
const API_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'youtube-nocookie.com']);
/** The account's own lists: only its owner can read them (OAuth), never with an API key. */
const PERSONAL_LISTS = new Set(['WL', 'LL', 'HL', 'LM']);

export interface PlaylistImportItem {
  videoId: string;
  title: string;
  /** 0-based position in the playlist. */
  position: number;
}

export interface PlaylistImportResult {
  playlistId: string;
  title?: string;
  items: PlaylistImportItem[];
  skipped: { private: number; deleted: number; duplicate: number };
  /** The playlist has more videos than this import returned (study limit, page cap or time limit). */
  truncated: boolean;
  /** Entries in the playlist as YouTube counts them (private and deleted ones included). */
  total: number;
}

interface PlaylistItemsPage {
  nextPageToken?: string;
  pageInfo?: { totalResults?: number };
  items?: Array<{
    snippet?: { title?: string; position?: number; resourceId?: { videoId?: string } };
    contentDetails?: { videoId?: string; videoPublishedAt?: string };
    status?: { privacyStatus?: string };
  }>;
}

interface PlaylistsPage {
  items?: Array<{ snippet?: { title?: string } }>;
}

const INVALID_PLAYLIST_MESSAGE =
  'Enter a YouTube playlist link (https://www.youtube.com/playlist?list=…) or a playlist id.';

/**
 * The playlist id a researcher pasted: a bare id, or the `list` parameter of
 * a YouTube link (`/playlist?list=`, `/watch?v=…&list=`, `youtu.be/…?list=`,
 * music.youtube.com, the scheme may be left out). Anything else is
 * `400 VALIDATION` with a message saying what to paste.
 */
export function parsePlaylistId(input: string): string {
  const value = input.trim();
  let id = value;
  if (!PLAYLIST_ID_PATTERN.test(value) && !PERSONAL_LISTS.has(value)) {
    let url: URL;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    } catch {
      throw badRequest(INVALID_PLAYLIST_MESSAGE);
    }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!['http:', 'https:'].includes(url.protocol) || !YOUTUBE_HOSTS.has(host)) {
      throw badRequest(INVALID_PLAYLIST_MESSAGE);
    }
    const list = url.searchParams.get('list');
    if (!list) {
      throw badRequest('This link has no playlist in it: open the playlist on YouTube and copy the link that contains "list=".');
    }
    id = list.trim();
  }
  if (PERSONAL_LISTS.has(id)) {
    throw badRequest('Watch later, Liked videos and History are private to your YouTube account: copy the videos to a public or unlisted playlist and import that one.');
  }
  if (!PLAYLIST_ID_PATTERN.test(id)) throw badRequest(INVALID_PLAYLIST_MESSAGE);
  return id;
}

/** YouTube mixes ("RD…") are generated per viewer; the Data API cannot list most of them. */
function isMix(playlistId: string): boolean {
  return playlistId.startsWith('RD');
}

function youtubeKeyInvalid(message: string): AppError {
  return new AppError(400, RESEARCH_ERROR_CODES.youtubeKeyInvalid, message);
}

function playlistNotFound(playlistId: string): AppError {
  return new AppError(
    404,
    RESEARCH_ERROR_CODES.playlistNotFound,
    isMix(playlistId)
      ? 'YouTube mixes ("RD…" lists) are generated for each viewer and cannot be read through the YouTube Data API: save the videos to a playlist of your own (public or unlisted) and import that one.'
      : 'This playlist was not found, or it is private: make it public or unlisted on YouTube, then import it again.',
  );
}

function youtubeQuotaExceeded(): AppError {
  return new AppError(
    429,
    RESEARCH_ERROR_CODES.youtubeQuotaExceeded,
    'Your YouTube Data API key has used up its quota (10 000 units per day by default, reset at midnight Pacific time). Try again later or use another key.',
  );
}

function youtubeUnavailable(detail: string): AppError {
  return new AppError(503, RESEARCH_ERROR_CODES.youtubeUnavailable, `YouTube could not be reached (${detail}). Try again in a moment.`);
}

/** The import deadline passed: what was read so far is returned, truncated. */
class ImportDeadlineReached extends Error {}

const QUOTA_REASONS = new Set([
  'quotaExceeded', 'dailyLimitExceeded', 'dailyLimitExceededUnreg', 'rateLimitExceeded', 'userRateLimitExceeded',
  'RATE_LIMIT_EXCEEDED', 'RESOURCE_EXHAUSTED',
]);
const PLAYLIST_REASONS = new Set([
  'playlistNotFound', 'playlistItemsNotAccessible', 'playlistOperationUnsupported', 'watchLaterNotAccessible',
  'watchHistoryNotAccessible',
]);
const KEY_DISABLED_REASONS = new Set(['accessNotConfigured', 'SERVICE_DISABLED']);
const KEY_BLOCKED_REASONS = new Set([
  'ipRefererBlocked', 'API_KEY_SERVICE_BLOCKED', 'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_IP_ADDRESS_BLOCKED',
  'API_KEY_ANDROID_APP_BLOCKED', 'API_KEY_IOS_APP_BLOCKED',
]);
const KEY_INVALID_REASONS = new Set(['keyInvalid', 'keyExpired', 'API_KEY_INVALID', 'API_KEY_EXPIRED']);

/**
 * The error a failed YouTube answer becomes. Google's messages are not passed
 * on (they can name the key's Google Cloud project); the reason codes decide.
 */
async function youtubeError(response: Response, playlistId: string): Promise<AppError> {
  const text = await readExternalResponseTextPrefix(response).catch(() => '');
  const reasons = new Set<string>();
  let message = '';
  try {
    const body = JSON.parse(text) as {
      error?: { message?: unknown; errors?: Array<{ reason?: unknown }>; details?: Array<{ reason?: unknown }> };
    };
    for (const entry of [...(body.error?.errors ?? []), ...(body.error?.details ?? [])]) {
      if (typeof entry?.reason === 'string') reasons.add(entry.reason);
    }
    if (typeof body.error?.message === 'string') message = body.error.message;
  } catch {
    /* Not JSON: decided by the status alone. */
  }
  const has = (set: Set<string>) => [...reasons].some((reason) => set.has(reason));
  const status = response.status;

  if (status === 429 || has(QUOTA_REASONS)) return youtubeQuotaExceeded();
  if (status === 404 || has(PLAYLIST_REASONS)) return playlistNotFound(playlistId);
  if (has(KEY_DISABLED_REASONS)) {
    return youtubeKeyInvalid('The YouTube Data API v3 is not enabled for this key\'s Google Cloud project: enable it in the Google Cloud console, then try again.');
  }
  if (has(KEY_BLOCKED_REASONS)) {
    return youtubeKeyInvalid('This key\'s restrictions block requests from this server: use a key without application restrictions (restricting it to the YouTube Data API v3 is fine).');
  }
  if (has(KEY_INVALID_REASONS) || status === 401 || status === 403 || (status === 400 && /api key/i.test(message))) {
    return youtubeKeyInvalid('YouTube rejected this API key: check that you copied the whole key (it usually starts with "AIza").');
  }
  return youtubeUnavailable(`HTTP ${status}${reasons.size > 0 ? `, ${[...reasons].join(', ')}` : ''}`);
}

async function youtubeGet<T>(
  resource: 'playlistItems' | 'playlists',
  params: Record<string, string>,
  context: { apiKey: string; playlistId: string; deadline: AbortSignal },
): Promise<T> {
  const url = new URL(`${YOUTUBE_API}/${resource}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  url.searchParams.set('key', context.apiKey);
  const signal = AbortSignal.any([context.deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  try {
    const response = await fetch(url, {
      signal,
      headers: { accept: 'application/json', 'user-agent': 'YourExperimentHub/1.0' },
    });
    if (!response.ok) throw await youtubeError(response, context.playlistId);
    return await readExternalResponseJson<T>(response, MAX_PAGE_BYTES);
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (context.deadline.aborted) throw new ImportDeadlineReached();
    // Never the error's own text: a network error could quote the URL (and the key).
    throw youtubeUnavailable(signal.aborted ? 'no answer in time' : 'network error or malformed answer');
  }
}

async function playlistTitle(
  context: { apiKey: string; playlistId: string; deadline: AbortSignal },
): Promise<string | undefined> {
  try {
    const page = await youtubeGet<PlaylistsPage>('playlists', { part: 'snippet', id: context.playlistId }, context);
    const title = page.items?.[0]?.snippet?.title;
    return typeof title === 'string' && title.trim() ? title.trim().slice(0, 1_000) : undefined;
  } catch {
    // The title is a nicety: the items request decides success and errors.
    return undefined;
  }
}

type Entry = NonNullable<PlaylistItemsPage['items']>[number];

/** Why an entry is not imported, or null to keep it. */
function skipReason(entry: Entry, videoId: string): 'private' | 'deleted' | null {
  const privacy = entry.status?.privacyStatus;
  const title = entry.snippet?.title;
  if (privacy === 'private' || (!privacy && title === 'Private video')) return 'private';
  if (!YOUTUBE_VIDEO_ID_PATTERN.test(videoId) || privacy === 'privacyStatusUnspecified' || title === 'Deleted video') {
    return 'deleted';
  }
  return null;
}

/**
 * Reads a playlist page by page (50 entries, 1 quota unit each, plus 1 for the
 * title) in playlist order. Private and deleted entries and repeated videos
 * are skipped and counted. Stops at `maxItems` videos, after MAX_PAGES pages
 * or at the import deadline (what was read is returned with
 * `truncated: true`; a deadline before the first page is a 503).
 */
export async function fetchYouTubePlaylist(
  playlistId: string,
  apiKey: string,
  options: { maxItems?: number; deadlineMs?: number } = {},
): Promise<PlaylistImportResult> {
  const key = apiKey.trim();
  if (!key) throw youtubeKeyInvalid('Enter your YouTube Data API key: this server has none, each researcher uses their own.');
  if (!API_KEY_PATTERN.test(key)) {
    throw youtubeKeyInvalid('This is not a YouTube Data API key: it is a single word of letters, digits, "-" and "_", usually starting with "AIza".');
  }
  const maxItems = Math.max(1, Math.min(PLAYLIST_IMPORT_LIMITS.maxItems, options.maxItems ?? PLAYLIST_IMPORT_LIMITS.maxItems));
  const context = { apiKey: key, playlistId, deadline: AbortSignal.timeout(options.deadlineMs ?? IMPORT_DEADLINE_MS) };
  const title = playlistTitle(context);

  const items: PlaylistImportItem[] = [];
  const skipped = { private: 0, deleted: 0, duplicate: 0 };
  const seen = new Set<string>();
  let total = 0;
  let truncated = false;
  let pageToken: string | undefined;
  let pages = 0;

  reading: do {
    if (pages >= MAX_PAGES) {
      truncated = true;
      break;
    }
    let page: PlaylistItemsPage;
    try {
      page = await youtubeGet<PlaylistItemsPage>('playlistItems', {
        part: 'snippet,contentDetails,status',
        playlistId,
        maxResults: String(PAGE_SIZE),
        ...(pageToken ? { pageToken } : {}),
      }, context);
    } catch (err) {
      if (!(err instanceof ImportDeadlineReached)) throw err;
      if (pages === 0) throw youtubeUnavailable('no answer in time');
      truncated = true;
      break;
    }
    pages += 1;
    if (pages === 1 && Number.isSafeInteger(page.pageInfo?.totalResults)) total = page.pageInfo!.totalResults!;
    for (const [index, entry] of (page.items ?? []).entries()) {
      if (items.length >= maxItems) {
        truncated = true;
        break reading;
      }
      const videoId = (entry.contentDetails?.videoId ?? entry.snippet?.resourceId?.videoId ?? '').trim();
      const reason = skipReason(entry, videoId);
      if (reason) {
        skipped[reason] += 1;
        continue;
      }
      if (seen.has(videoId)) {
        skipped.duplicate += 1;
        continue;
      }
      seen.add(videoId);
      const position = entry.snippet?.position;
      items.push({
        videoId,
        title: (entry.snippet?.title ?? '').trim().slice(0, 1_000),
        position: Number.isSafeInteger(position) ? position! : (pages - 1) * PAGE_SIZE + index,
      });
    }
    pageToken = typeof page.nextPageToken === 'string' && page.nextPageToken ? page.nextPageToken : undefined;
    if (pageToken && items.length >= maxItems) {
      truncated = true;
      break;
    }
  } while (pageToken);

  const playlistTitleText = await title;
  return {
    playlistId,
    ...(playlistTitleText ? { title: playlistTitleText } : {}),
    items,
    skipped,
    truncated,
    total: Math.max(total, items.length + skipped.private + skipped.deleted + skipped.duplicate),
  };
}
