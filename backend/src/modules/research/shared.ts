import type { FastifyBaseLogger } from 'fastify';
import type { PythonExperimentCandidate } from './python-filter-client.js';

// Helpers shared by the research routes and the synthetic runner. Keeping them
// here avoids the two modules drifting apart on how stored JSON columns and
// candidate metadata are interpreted.

export const PYTHON_PRE_FILTER_METHODS = [
  'exclude-seen',
  'exclude-disliked',
  'recent-content',
  'minimum-engagement',
  'preferred-tags',
] as const;

export const PYTHON_POST_FILTER_METHODS = [
  'mmr-diversity',
  'novelty',
  'serendipity',
  'provider-fairness',
  'freshness',
] as const;

export type PythonPreFilterMethod = typeof PYTHON_PRE_FILTER_METHODS[number];
export type PythonPostFilterMethod = typeof PYTHON_POST_FILTER_METHODS[number];

let researchLogger: FastifyBaseLogger | null = null;

/** Registers the application logger used by pure helpers (serializers). */
export function setResearchLogger(logger: FastifyBaseLogger | null): void {
  researchLogger = logger;
}

export interface StoredJsonContext {
  experimentId?: string;
  field?: string;
}

/**
 * Parses a JSON-array column. Corrupt or non-array content falls back to an
 * empty array, but never silently: the experiment id and column are logged so
 * an operator can find the row.
 */
export function parseJsonArray(value: string, context: StoredJsonContext = {}): unknown[] {
  if (typeof value !== 'string' || !value.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    researchLogger?.warn(
      { experimentId: context.experimentId, field: context.field, err: error },
      'stored research JSON column is not valid JSON; using an empty array',
    );
    return [];
  }
  if (Array.isArray(parsed)) return parsed;
  researchLogger?.warn(
    { experimentId: context.experimentId, field: context.field, type: typeof parsed },
    'stored research JSON column is not an array; using an empty array',
  );
  return [];
}

export function parseStoredMethods<T extends string>(
  raw: string,
  allowed: readonly T[],
  context: StoredJsonContext = {},
): T[] {
  const allowedSet = new Set<string>(allowed);
  const selected = new Set(parseJsonArray(raw, context).filter((value): value is T =>
    typeof value === 'string' && allowedSet.has(value),
  ));
  // Pipeline order is the canonical order, independent of how the researcher
  // ticked the boxes.
  return allowed.filter((method) => selected.has(method));
}

export function nonNegativeCount(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

export function candidateTags(value: string): string[] {
  return Array.from(new Set(
    value
      .split(/[|,]/)
      .map((tag) => tag.trim())
      .filter(Boolean)
      .slice(0, 100)
      .map((tag) => tag.slice(0, 100)),
  ));
}

export interface CandidateVideoFields {
  videoId: string;
  title: string;
  description: string;
  tags: string;
  publishedAt: string;
  viewCount: string;
  likeCount: string;
  commentCount: string;
}

export function toPythonCandidate(
  video: CandidateVideoFields,
  position: number,
  providerId: string,
): PythonExperimentCandidate {
  return {
    videoId: video.videoId,
    title: video.title.slice(0, 1_000),
    description: video.description.slice(0, 10_000),
    tags: candidateTags(video.tags),
    providerId: providerId.slice(0, 1_000),
    publishedAt: video.publishedAt.slice(0, 80),
    viewCount: nonNegativeCount(video.viewCount),
    likeCount: nonNegativeCount(video.likeCount),
    dislikeCount: 0,
    commentCount: nonNegativeCount(video.commentCount),
    position,
    hasEngagementData: Boolean(video.viewCount.trim() || video.likeCount.trim() || video.commentCount.trim()),
  };
}

/** Runs `worker` over `items` with at most `concurrency` in flight. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]!, index);
    }
  });
  await Promise.all(lanes);
  return results;
}
