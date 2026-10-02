import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { config } from '../../config.js';
import { readExternalResponseJson } from '../../lib/http-response.js';
import { prisma } from '../../lib/prisma.js';
import { jsonValue, mapWithConcurrency, nullableJson } from './shared.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { syncPlatformVideoCopies } from './platform-video-copies.js';
import { PLATFORM_FEED_VIDEO_ID, isPlatformSource } from './study-payload.js';

const FETCH_TIMEOUT_MS = 3500;
/** Largest batch one request or worker tick processes. */
export const MAX_ENRICHMENT_BATCH_SIZE = 25;
/** Rows enriched in parallel within a batch. */
const ROW_CONCURRENCY = 5;
/** No new row starts after this; unstarted claims are released. Keeps one batch well under 30 s. */
const BATCH_START_DEADLINE_MS = 20_000;
/** A row claimed longer ago than this belongs to a dead worker and is claimable again. */
export const ENRICHMENT_CLAIM_STALE_MS = 10 * 60 * 1000;
/**
 * How long an experiment call that found nothing to claim waits for batches
 * other claimants hold (the batch started by a save, the worker, another
 * replica), so a client loop sees their results instead of stopping early.
 */
export const ENRICHMENT_IN_FLIGHT_WAIT_MS = 20_000;
const ENRICHMENT_IN_FLIGHT_POLL_MS = 500;

type ResearchVideoRow = Prisma.ResearchExperimentVideoGetPayload<{}>;
type EnrichmentStatus = 'complete' | 'partial' | 'skipped' | 'error';

export interface VideoEnrichmentSummary {
  scanned: number;
  enriched: number;
  partial: number;
  skipped: number;
  failed: number;
  /** Rows still waiting for enrichment after this batch (in the same scope). */
  remaining: number;
}

interface EnrichmentOptions {
  force?: boolean;
  limit?: number;
  logger?: FastifyBaseLogger;
  youtubeApiKey?: string;
  /** Aborts in-flight metadata fetches (server shutdown / interrupted run). */
  signal?: AbortSignal;
  /** Experiment calls only: wait for other claimants' batches (default ENRICHMENT_IN_FLIGHT_WAIT_MS). */
  inFlightWaitMs?: number;
}

interface VideoMetadata {
  title?: string;
  providerUrl?: string;
  thumbnailUrl?: string;
  description?: string;
  channelTitle?: string;
  publishedAt?: string;
  durationSeconds?: number;
  viewCount?: string;
  likeCount?: string;
  commentCount?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  playable?: boolean;
  status: Exclude<EnrichmentStatus, 'error'>;
  error?: string;
}

interface YouTubeVideosResponse {
  items?: Array<{
    id?: string;
    snippet?: {
      title?: string;
      description?: string;
      channelTitle?: string;
      publishedAt?: string;
      tags?: string[];
      thumbnails?: Record<string, { url?: string }>;
    };
    statistics?: {
      viewCount?: string;
      likeCount?: string;
      commentCount?: string;
    };
    contentDetails?: {
      duration?: string;
    };
    status?: {
      uploadStatus?: string;
      privacyStatus?: string;
      embeddable?: boolean;
    };
  }>;
}

interface YouTubeOembedResponse {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
}

function emptySummary(): VideoEnrichmentSummary {
  return { scanned: 0, enriched: 0, partial: 0, skipped: 0, failed: 0, remaining: 0 };
}

function summarizeStatus(summary: VideoEnrichmentSummary, status: EnrichmentStatus): void {
  if (status === 'complete') summary.enriched += 1;
  if (status === 'partial') summary.partial += 1;
  if (status === 'skipped') summary.skipped += 1;
  if (status === 'error') summary.failed += 1;
}

function clipped(value: string | undefined, max: number): string {
  if (!value) return '';
  return value.length > max ? value.slice(0, max) : value;
}

function firstThumbnail(thumbnails: Record<string, { url?: string }> | undefined): string {
  if (!thumbnails) return '';
  return thumbnails.maxres?.url ?? thumbnails.standard?.url ?? thumbnails.high?.url ?? thumbnails.medium?.url ?? thumbnails.default?.url ?? '';
}

function youtubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

function parseIsoDuration(value: string | undefined): number {
  if (!value) return 0;
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(value);
  if (!match) return 0;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const response = await fetch(url, {
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    headers: { accept: 'application/json', 'user-agent': 'YourExperimentHub/1.0' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await readExternalResponseJson<T>(response);
}

function activeYouTubeApiKey(options: EnrichmentOptions): string {
  return options.youtubeApiKey?.trim() ?? '';
}

async function enrichYouTubeWithApi(videoId: string, options: EnrichmentOptions): Promise<VideoMetadata | null> {
  const apiKey = activeYouTubeApiKey(options);
  if (!apiKey) return null;
  const url = new URL('https://www.googleapis.com/youtube/v3/videos');
  url.searchParams.set('part', 'snippet,statistics,contentDetails,status');
  url.searchParams.set('id', videoId);
  url.searchParams.set('key', apiKey);
  const data = await fetchJson<YouTubeVideosResponse>(url.toString(), options.signal);
  const item = data.items?.[0];
  if (!item) {
    return {
      providerUrl: youtubeWatchUrl(videoId),
      playable: false,
      status: 'skipped',
      error: 'YouTube video was not found or is not accessible through the API.',
    };
  }

  const uploadStatus = item.status?.uploadStatus ?? '';
  const privacyStatus = item.status?.privacyStatus ?? '';
  const playable = item.status?.embeddable !== false
    && privacyStatus !== 'private'
    && !['deleted', 'failed', 'rejected'].includes(uploadStatus);

  return {
    title: item.snippet?.title,
    providerUrl: youtubeWatchUrl(videoId),
    thumbnailUrl: firstThumbnail(item.snippet?.thumbnails),
    description: item.snippet?.description,
    channelTitle: item.snippet?.channelTitle,
    publishedAt: item.snippet?.publishedAt,
    durationSeconds: parseIsoDuration(item.contentDetails?.duration),
    viewCount: item.statistics?.viewCount,
    likeCount: item.statistics?.likeCount,
    commentCount: item.statistics?.commentCount,
    tags: item.snippet?.tags ?? [],
    metadata: {
      provider: 'youtube-data-api',
      youtubeId: item.id ?? videoId,
      fetchedParts: ['snippet', 'statistics', 'contentDetails', 'status'],
      uploadStatus,
      privacyStatus,
      embeddable: item.status?.embeddable,
    },
    playable,
    status: playable ? 'complete' : 'skipped',
    error: playable ? '' : 'YouTube reports that this video cannot be embedded or played.',
  };
}

async function enrichYouTubeWithOembed(
  videoId: string,
  hasApiKey: boolean,
  signal?: AbortSignal,
): Promise<VideoMetadata> {
  const providerUrl = youtubeWatchUrl(videoId);
  const url = new URL('https://www.youtube.com/oembed');
  url.searchParams.set('url', providerUrl);
  url.searchParams.set('format', 'json');
  const data = await fetchJson<YouTubeOembedResponse>(url.toString(), signal);
  return {
    title: data.title,
    providerUrl,
    thumbnailUrl: data.thumbnail_url,
    channelTitle: data.author_name,
    metadata: {
      provider: 'youtube-oembed',
      youtubeId: videoId,
    },
    status: 'partial',
    error: hasApiKey ? '' : 'Provide a YouTube API key to enrich view counts, duration, and publish dates.',
  };
}

function directUrlMetadata(row: ResearchVideoRow): VideoMetadata {
  const providerUrl = row.sourceId || row.url;
  return {
    providerUrl,
    // A direct http(s) URL is playable by the browser (REVIEW-1B B3: a
    // corrected row must not keep an earlier unplayable verdict).
    playable: /^https?:\/\/\S+$/i.test(providerUrl.trim()),
    metadata: { provider: 'direct-url' },
    status: 'partial',
    error: 'Direct video URLs do not expose title or engagement metadata automatically.',
  };
}

/**
 * A video hosted on this platform: its catalog row is the metadata source
 * (no network, no key). Its title, description, tags, thumbnail and channel
 * name are not taken here: the catalog copies are written by
 * `syncPlatformVideoCopies` right after (blanked while the video is deleted or
 * private). Playability is not decided here either: a deleted or private
 * platform video is served `playable: false` from its live visibility when the
 * study is read (study-payload.ts), and plays again if it becomes public or
 * unlisted again.
 */
async function platformVideoMetadata(row: ResearchVideoRow): Promise<VideoMetadata> {
  if (row.videoId === PLATFORM_FEED_VIDEO_ID) {
    return { providerUrl: row.providerUrl || row.url, status: 'skipped', error: '' };
  }
  const video = await prisma.video.findUnique({
    where: { id: row.videoId },
    select: {
      id: true, visibility: true, durationSec: true, viewCount: true, likeCount: true, commentCount: true, publishedAt: true,
    },
  });
  if (!video || video.visibility === 'private') {
    return {
      providerUrl: row.providerUrl || row.url,
      metadata: { provider: 'platform' },
      status: 'partial',
      error: 'This platform video was deleted or made private: participants cannot play it.',
    };
  }
  return {
    providerUrl: `/watch/${video.id}`,
    publishedAt: video.publishedAt.toISOString(),
    durationSeconds: video.durationSec,
    viewCount: String(video.viewCount),
    likeCount: String(video.likeCount),
    commentCount: String(video.commentCount),
    metadata: { provider: 'platform', videoId: video.id },
    status: 'complete',
    error: '',
  };
}

/** A real platform video row (not the platform-feed pseudo row): its details are catalog copies. */
function isPlatformCopy(row: ResearchVideoRow): boolean {
  return isPlatformSource(row.source) && row.videoId !== PLATFORM_FEED_VIDEO_ID;
}

async function enrichVideo(row: ResearchVideoRow, options: EnrichmentOptions): Promise<VideoMetadata> {
  const source = row.source.toLowerCase();
  if (source === 'platform') return platformVideoMetadata(row);
  if (source === 'youtube') {
    const youtubeId = row.sourceId.trim();
    if (!youtubeId) {
      return { providerUrl: row.providerUrl || row.url, status: 'skipped', error: 'Missing YouTube video id.' };
    }
    const hasApiKey = Boolean(activeYouTubeApiKey(options));
    let apiError = '';
    try {
      const apiMetadata = await enrichYouTubeWithApi(youtubeId, options);
      if (apiMetadata) return apiMetadata;
    } catch (err) {
      apiError = err instanceof Error ? err.message : 'Unknown YouTube API error';
    }

    try {
      const oembedMetadata = await enrichYouTubeWithOembed(youtubeId, hasApiKey, options.signal);
      return {
        ...oembedMetadata,
        error: apiError ? `YouTube API failed: ${apiError}` : oembedMetadata.error,
      };
    } catch (err) {
      if (!apiError) throw err;
      const oembedError = err instanceof Error ? err.message : 'Unknown oEmbed error';
      throw new Error(`YouTube API failed: ${apiError}; oEmbed failed: ${oembedError}`);
    }
  }

  if (source === 'directurl') return directUrlMetadata(row);

  return {
    providerUrl: row.providerUrl || row.url,
    metadata: { provider: source || 'unknown' },
    status: row.playable ? 'partial' : 'skipped',
    error: row.playable ? 'This source does not expose automatic metadata.' : 'Unsupported video source.',
  };
}

function enrichmentUpdate(
  row: ResearchVideoRow,
  metadata: VideoMetadata,
): Prisma.ResearchExperimentVideoUpdateManyMutationInput {
  // A platform row's details are catalog copies (syncPlatformVideoCopies):
  // never written from this row's (possibly stale) values.
  const details = isPlatformCopy(row) ? {} : {
    title: clipped(metadata.title, 1000) || row.title,
    thumbnailUrl: clipped(metadata.thumbnailUrl, 2000) || row.thumbnailUrl,
    description: clipped(metadata.description, 10000) || row.description,
    channelTitle: clipped(metadata.channelTitle, 1000) || row.channelTitle,
    tags: clipped((metadata.tags ?? []).join('|'), 10000) || row.tags,
  };
  return {
    ...details,
    providerUrl: clipped(metadata.providerUrl, 2000) || row.providerUrl || row.url,
    publishedAt: clipped(metadata.publishedAt, 80) || row.publishedAt,
    durationSeconds: Math.max(0, Math.floor(metadata.durationSeconds ?? row.durationSeconds ?? 0)),
    viewCount: clipped(metadata.viewCount, 40) || row.viewCount,
    likeCount: clipped(metadata.likeCount, 40) || row.likeCount,
    commentCount: clipped(metadata.commentCount, 40) || row.commentCount,
    metadataJson: nullableJson(jsonValue(metadata.metadata ?? {})),
    enrichmentStatus: metadata.status,
    enrichedAt: new Date().toISOString(),
    enrichmentError: clipped(metadata.error, 2000),
    playable: metadata.playable ?? row.playable,
  };
}

const RELEASED_CLAIM = { enrichmentClaimId: '', enrichmentClaimedAt: null } as const;

/** Rows that may be claimed: never enriched, re-marked, or abandoned by a dead claimant. */
function claimableWhere(now: Date): Prisma.ResearchExperimentVideoWhereInput {
  return {
    OR: [
      { enrichmentStatus: '' },
      { enrichmentStatus: 'pending' },
      {
        enrichmentStatus: 'enriching',
        OR: [
          { enrichmentClaimedAt: null },
          { enrichmentClaimedAt: { lt: new Date(now.getTime() - ENRICHMENT_CLAIM_STALE_MS) } },
        ],
      },
    ],
  };
}

/** Rows another claimant is enriching right now (fresh claim). */
function inFlightWhere(now: Date): Prisma.ResearchExperimentVideoWhereInput {
  return {
    enrichmentStatus: 'enriching',
    enrichmentClaimedAt: { gte: new Date(now.getTime() - ENRICHMENT_CLAIM_STALE_MS) },
  };
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Test seam: awaited at every poll of the in-flight wait, so a test can finish
 * another claimant's batch exactly while a call waits (never set in production).
 */
export const enrichmentWaitHooks: { onPoll?: (experimentId: string) => Promise<void> } = {};

async function waitForInFlightClaims(experimentId: string, waitMs: number, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + waitMs;
  while (!signal?.aborted && Date.now() < deadline) {
    await enrichmentWaitHooks.onPoll?.(experimentId);
    const inFlight = await prisma.researchExperimentVideo.count({
      where: { AND: [{ experimentId }, inFlightWhere(new Date())] },
    });
    if (inFlight === 0) return;
    await pause(Math.min(ENRICHMENT_IN_FLIGHT_POLL_MS, Math.max(0, deadline - Date.now())), signal);
  }
}

function batchSize(limit: number | undefined): number {
  const requested = limit ?? config.VIDEO_ENRICHMENT_BATCH_SIZE;
  return Math.max(1, Math.min(MAX_ENRICHMENT_BATCH_SIZE, requested));
}

/**
 * Atomically moves up to `limit` claimable rows to `enriching` under a fresh
 * claim id and returns exactly the rows this caller won. Replicas racing on
 * the same rows each keep only the rows their conditional update matched.
 */
async function claimRows(
  scope: Prisma.ResearchExperimentVideoWhereInput,
  orderBy: Prisma.ResearchExperimentVideoOrderByWithRelationInput[],
  limit: number,
): Promise<{ claimId: string; rows: ResearchVideoRow[] }> {
  const now = new Date();
  const candidates = await prisma.researchExperimentVideo.findMany({
    where: { AND: [scope, claimableWhere(now)] },
    orderBy,
    take: limit,
    select: { experimentId: true, videoId: true },
  });
  const claimId = randomUUID();
  if (candidates.length === 0) return { claimId, rows: [] };
  await prisma.researchExperimentVideo.updateMany({
    where: {
      AND: [
        claimableWhere(now),
        { OR: candidates.map((row) => ({ experimentId: row.experimentId, videoId: row.videoId })) },
      ],
    },
    data: { enrichmentStatus: 'enriching', enrichmentClaimId: claimId, enrichmentClaimedAt: now },
  });
  const rows = await prisma.researchExperimentVideo.findMany({ where: { enrichmentClaimId: claimId }, orderBy });
  return { claimId, rows };
}

async function persistClaimedRow(
  row: ResearchVideoRow,
  claimId: string,
  data: Prisma.ResearchExperimentVideoUpdateManyMutationInput,
): Promise<void> {
  // Conditional on the claim so a re-synced or re-claimed row is never
  // overwritten by a slow worker holding stale metadata.
  await prisma.researchExperimentVideo.updateMany({
    where: { experimentId: row.experimentId, videoId: row.videoId, enrichmentClaimId: claimId },
    data: { ...data, ...RELEASED_CLAIM },
  });
}

async function releaseRows(rows: ResearchVideoRow[], claimId: string): Promise<void> {
  if (rows.length === 0) return;
  await prisma.researchExperimentVideo.updateMany({
    where: {
      enrichmentClaimId: claimId,
      OR: rows.map((row) => ({ experimentId: row.experimentId, videoId: row.videoId })),
    },
    data: { enrichmentStatus: 'pending', ...RELEASED_CLAIM },
  });
}

async function enrichClaimedRows(
  claim: { claimId: string; rows: ResearchVideoRow[] },
  options: EnrichmentOptions,
): Promise<VideoEnrichmentSummary> {
  const summary = emptySummary();
  const startedAt = Date.now();
  const unstarted: ResearchVideoRow[] = [];

  await mapWithConcurrency(claim.rows, ROW_CONCURRENCY, async (row) => {
    if (options.signal?.aborted || Date.now() - startedAt > BATCH_START_DEADLINE_MS) {
      unstarted.push(row);
      return;
    }
    summary.scanned += 1;
    try {
      const metadata = await enrichVideo(row, options);
      await persistClaimedRow(row, claim.claimId, enrichmentUpdate(row, metadata));
      if (isPlatformCopy(row)) {
        await prisma.$transaction(
          (tx) => syncPlatformVideoCopies(tx, { experimentId: row.experimentId, videoIds: [row.videoId] }),
          SHORT_TRANSACTION,
        );
      }
      summarizeStatus(summary, metadata.status);
    } catch (err) {
      if (options.signal?.aborted) {
        summary.scanned -= 1;
        unstarted.push(row);
        return;
      }
      const message = err instanceof Error ? err.message : 'Unknown enrichment error';
      options.logger?.warn({ err, experimentId: row.experimentId, videoId: row.videoId }, 'video enrichment failed');
      await persistClaimedRow(row, claim.claimId, {
        enrichmentStatus: 'error',
        enrichedAt: new Date().toISOString(),
        enrichmentError: clipped(message, 2000),
      });
      summarizeStatus(summary, 'error');
    }
  });

  await releaseRows(unstarted, claim.claimId);
  return summary;
}

export async function countPendingResearchVideos(experimentId?: string): Promise<number> {
  return prisma.researchExperimentVideo.count({
    where: { AND: [experimentId ? { experimentId } : {}, claimableWhere(new Date())] },
  });
}

/** Videos of an experiment not enriched yet: claimable or being enriched by someone. */
async function countOutstandingResearchVideos(experimentId: string): Promise<number> {
  const now = new Date();
  return prisma.researchExperimentVideo.count({
    where: { AND: [{ experimentId }, { OR: [claimableWhere(now), inFlightWhere(now)] }] },
  });
}

/**
 * Enriches one bounded batch of an experiment's videos. `force` first marks
 * every video of the experiment for re-enrichment (also revoking any claim in
 * flight) and then processes a single batch like a normal call. When nothing
 * was claimable because other claimants hold the rows, the call waits for them
 * (bounded) so the returned database reflects their results. `remaining`
 * counts every video not enriched yet, including rows still in flight.
 */
export async function enrichResearchExperimentVideos(
  experimentId: string,
  options: EnrichmentOptions = {},
): Promise<VideoEnrichmentSummary> {
  return (await enrichResearchExperimentVideoBatch(experimentId, options)).summary;
}

/**
 * `enrichResearchExperimentVideos` plus the ids of the rows this batch
 * processed, so the route can answer with just those rows (contract C15).
 */
export async function enrichResearchExperimentVideoBatch(
  experimentId: string,
  options: EnrichmentOptions = {},
): Promise<{ summary: VideoEnrichmentSummary; videoIds: string[] }> {
  if (options.force) {
    await prisma.researchExperimentVideo.updateMany({
      where: { experimentId },
      data: { enrichmentStatus: 'pending', ...RELEASED_CLAIM },
    });
  }
  const claim = await claimRows(
    { experimentId },
    options.force
      ? [{ enrichedAt: 'asc' }, { position: 'asc' }, { videoId: 'asc' }]
      : [{ position: 'asc' }, { videoId: 'asc' }],
    batchSize(options.limit),
  );
  const summary = await enrichClaimedRows(claim, options);
  if (summary.scanned === 0) {
    await waitForInFlightClaims(experimentId, options.inFlightWaitMs ?? ENRICHMENT_IN_FLIGHT_WAIT_MS, options.signal);
  }
  summary.remaining = await countOutstandingResearchVideos(experimentId);
  return { summary, videoIds: claim.rows.map((row) => row.videoId) };
}

/**
 * Drains an experiment's pending videos batch by batch (used before a
 * synthetic run snapshot). `onBatch` runs between batches so the caller can
 * heartbeat; the loop stops when nothing is left, no progress is made, or
 * the cap of batches is reached.
 */
export async function enrichAllResearchExperimentVideos(
  experimentId: string,
  options: EnrichmentOptions & { maxBatches?: number; onBatch?: () => Promise<void> } = {},
): Promise<void> {
  const maxBatches = options.maxBatches ?? 40;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    if (options.signal?.aborted) return;
    const summary = await enrichResearchExperimentVideos(experimentId, { ...options, force: false });
    await options.onBatch?.();
    if (summary.remaining === 0 || summary.scanned === 0) return;
  }
}

export async function enrichPendingResearchVideos(options: EnrichmentOptions = {}): Promise<VideoEnrichmentSummary> {
  const claim = await claimRows(
    {},
    [{ experimentId: 'asc' }, { position: 'asc' }, { videoId: 'asc' }],
    batchSize(options.limit),
  );
  const summary = await enrichClaimedRows(claim, options);
  summary.remaining = await countPendingResearchVideos();
  return summary;
}

export function startResearchVideoEnrichmentWorker(logger: FastifyBaseLogger) {
  const controller = new AbortController();
  let current: Promise<void> | null = null;
  const run = (): Promise<void> => {
    if (current || controller.signal.aborted) return current ?? Promise.resolve();
    current = (async () => {
      try {
        const summary = await enrichPendingResearchVideos({ logger, signal: controller.signal });
        if (summary.scanned > 0) logger.info({ summary }, 'video enrichment worker completed');
      } catch (err) {
        logger.warn({ err }, 'video enrichment worker failed');
      } finally {
        current = null;
      }
    })();
    return current;
  };

  const interval = setInterval(() => {
    void run();
  }, config.VIDEO_ENRICHMENT_INTERVAL_MS);
  interval.unref();
  void run();

  return {
    /** Stops scheduling, aborts fetches and waits (bounded) for the batch to release or persist its rows. */
    stop: async (waitMs = 5_000): Promise<void> => {
      clearInterval(interval);
      controller.abort();
      if (current) await Promise.race([current, pause(waitMs)]);
    },
    run,
  };
}
