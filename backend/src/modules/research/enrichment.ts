import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { config } from '../../config.js';
import { readExternalResponseJson } from '../../lib/http-response.js';
import { prisma } from '../../lib/prisma.js';

const FETCH_TIMEOUT_MS = 3500;

type ResearchVideoRow = Prisma.ResearchExperimentVideoGetPayload<{}>;
type EnrichmentStatus = 'complete' | 'partial' | 'skipped' | 'error';

export interface VideoEnrichmentSummary {
  scanned: number;
  enriched: number;
  partial: number;
  skipped: number;
  failed: number;
}

interface EnrichmentOptions {
  force?: boolean;
  limit?: number;
  logger?: FastifyBaseLogger;
  youtubeApiKey?: string;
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
  return { scanned: 0, enriched: 0, partial: 0, skipped: 0, failed: 0 };
}

function summarizeStatus(summary: VideoEnrichmentSummary, status: EnrichmentStatus): void {
  if (status === 'complete') summary.enriched += 1;
  if (status === 'partial') summary.partial += 1;
  if (status === 'skipped') summary.skipped += 1;
  if (status === 'error') summary.failed += 1;
}

function stringifyJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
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

async function fetchJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'YourExperimentHub/1.0' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await readExternalResponseJson<T>(response);
  } finally {
    clearTimeout(timeout);
  }
}

function activeYouTubeApiKey(options: EnrichmentOptions): string {
  return options.youtubeApiKey?.trim() || config.YOUTUBE_API_KEY;
}

async function enrichYouTubeWithApi(videoId: string, options: EnrichmentOptions): Promise<VideoMetadata | null> {
  const apiKey = activeYouTubeApiKey(options);
  if (!apiKey) return null;
  const url = new URL('https://www.googleapis.com/youtube/v3/videos');
  url.searchParams.set('part', 'snippet,statistics,contentDetails,status');
  url.searchParams.set('id', videoId);
  url.searchParams.set('key', apiKey);
  const data = await fetchJson<YouTubeVideosResponse>(url.toString());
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

async function enrichYouTubeWithOembed(videoId: string, hasApiKey: boolean): Promise<VideoMetadata> {
  const providerUrl = youtubeWatchUrl(videoId);
  const url = new URL('https://www.youtube.com/oembed');
  url.searchParams.set('url', providerUrl);
  url.searchParams.set('format', 'json');
  const data = await fetchJson<YouTubeOembedResponse>(url.toString());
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
    metadata: { provider: 'direct-url' },
    status: 'partial',
    error: 'Direct video URLs do not expose title or engagement metadata automatically.',
  };
}

async function enrichVideo(row: ResearchVideoRow, options: EnrichmentOptions): Promise<VideoMetadata> {
  const source = row.source.toLowerCase();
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
      const oembedMetadata = await enrichYouTubeWithOembed(youtubeId, hasApiKey);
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

function enrichmentUpdate(row: ResearchVideoRow, metadata: VideoMetadata): Prisma.ResearchExperimentVideoUpdateInput {
  return {
    title: clipped(metadata.title, 1000) || row.title,
    providerUrl: clipped(metadata.providerUrl, 2000) || row.providerUrl || row.url,
    thumbnailUrl: clipped(metadata.thumbnailUrl, 2000) || row.thumbnailUrl,
    description: clipped(metadata.description, 10000) || row.description,
    channelTitle: clipped(metadata.channelTitle, 1000) || row.channelTitle,
    publishedAt: clipped(metadata.publishedAt, 80) || row.publishedAt,
    durationSeconds: Math.max(0, Math.floor(metadata.durationSeconds ?? row.durationSeconds ?? 0)),
    viewCount: clipped(metadata.viewCount, 40) || row.viewCount,
    likeCount: clipped(metadata.likeCount, 40) || row.likeCount,
    commentCount: clipped(metadata.commentCount, 40) || row.commentCount,
    tags: clipped((metadata.tags ?? []).join('|'), 10000) || row.tags,
    metadataJson: clipped(stringifyJson(metadata.metadata ?? {}), 20000) || row.metadataJson,
    enrichmentStatus: metadata.status,
    enrichedAt: new Date().toISOString(),
    enrichmentError: clipped(metadata.error, 2000),
    playable: metadata.playable ?? row.playable,
  };
}

async function enrichRows(rows: ResearchVideoRow[], options: EnrichmentOptions): Promise<VideoEnrichmentSummary> {
  const summary = emptySummary();
  summary.scanned = rows.length;

  for (const row of rows) {
    try {
      const metadata = await enrichVideo(row, options);
      await prisma.researchExperimentVideo.update({
        where: { experimentId_videoId: { experimentId: row.experimentId, videoId: row.videoId } },
        data: enrichmentUpdate(row, metadata),
      });
      summarizeStatus(summary, metadata.status);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown enrichment error';
      options.logger?.warn({ err, experimentId: row.experimentId, videoId: row.videoId }, 'video enrichment failed');
      await prisma.researchExperimentVideo.update({
        where: { experimentId_videoId: { experimentId: row.experimentId, videoId: row.videoId } },
        data: {
          enrichmentStatus: 'error',
          enrichedAt: new Date().toISOString(),
          enrichmentError: clipped(message, 2000),
        },
      });
      summarizeStatus(summary, 'error');
    }
  }

  return summary;
}

export async function enrichResearchExperimentVideos(
  experimentId: string,
  options: EnrichmentOptions = {},
): Promise<VideoEnrichmentSummary> {
  const rows = await prisma.researchExperimentVideo.findMany({
    where: {
      experimentId,
      ...(options.force
        ? {}
        : {
            OR: [
              { enrichmentStatus: '' },
              { enrichmentStatus: 'pending' },
            ],
          }),
    },
    orderBy: options.force
      ? [{ enrichedAt: 'asc' }, { position: 'asc' }, { videoId: 'asc' }]
      : [{ position: 'asc' }, { videoId: 'asc' }],
    take: options.limit ?? config.VIDEO_ENRICHMENT_BATCH_SIZE,
  });
  return enrichRows(rows, options);
}

export async function enrichPendingResearchVideos(options: EnrichmentOptions = {}): Promise<VideoEnrichmentSummary> {
  const rows = await prisma.researchExperimentVideo.findMany({
    where: {
      OR: [
        { enrichmentStatus: '' },
        { enrichmentStatus: 'pending' },
      ],
    },
    orderBy: [{ experimentId: 'asc' }, { position: 'asc' }, { videoId: 'asc' }],
    take: options.limit ?? config.VIDEO_ENRICHMENT_BATCH_SIZE,
  });
  return enrichRows(rows, options);
}

export function startResearchVideoEnrichmentWorker(logger: FastifyBaseLogger) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await enrichPendingResearchVideos({ logger });
      if (summary.scanned > 0) logger.info({ summary }, 'video enrichment worker completed');
    } catch (err) {
      logger.warn({ err }, 'video enrichment worker failed');
    } finally {
      running = false;
    }
  };

  const interval = setInterval(() => {
    void run();
  }, config.VIDEO_ENRICHMENT_INTERVAL_MS);
  interval.unref();
  void run();

  return {
    stop: () => clearInterval(interval),
    run,
  };
}
