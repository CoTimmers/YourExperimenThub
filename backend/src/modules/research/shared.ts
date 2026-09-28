import type { FastifyBaseLogger } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { containsNul, NUL_MESSAGE } from '../../plugins/nul-guard.js';
import type { PythonExperimentCandidate } from './python-filter-client.js';

// Helpers shared by the research routes and the synthetic runner. Keeping them
// here avoids the two modules drifting apart on how jsonb columns, JSON text
// on the wire and candidate metadata are interpreted.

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
 * Parses JSON-array text from a client payload (e.g. imported ranking-event
 * `warnings`). Corrupt or non-array content falls back to an empty array, but
 * never silently: the experiment id and field are logged.
 */
export function parseJsonArray(value: string, context: StoredJsonContext = {}): unknown[] {
  if (typeof value !== 'string' || !value.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    researchLogger?.warn(
      { experimentId: context.experimentId, field: context.field, err: error },
      'research JSON text is not valid JSON; using an empty array',
    );
    return [];
  }
  if (Array.isArray(parsed)) return parsed;
  researchLogger?.warn(
    { experimentId: context.experimentId, field: context.field, type: typeof parsed },
    'research JSON text is not an array; using an empty array',
  );
  return [];
}

/**
 * A jsonb column the schema constrains to an array (CHECK jsonb_typeof(…) =
 * 'array', migration native_types). Anything else is a broken invariant, not
 * data to paper over.
 */
export function jsonArray(value: Prisma.JsonValue): Prisma.JsonArray {
  if (!Array.isArray(value)) throw new Error(`Expected a jsonb array, got ${value === null ? 'null' : typeof value}`);
  return value;
}

/** String elements of a jsonb array column. */
export function jsonStrings(value: Prisma.JsonValue): string[] {
  return jsonArray(value).filter((item): item is string => typeof item === 'string');
}

/**
 * A nullable jsonb column carried as JSON text on the wire
 * (`metadataJson`, `parsedAnswer`): SQL NULL is "".
 */
export function jsonText(value: Prisma.JsonValue): string {
  return value === null ? '' : JSON.stringify(value);
}

/** Write value of a nullable jsonb column: null is SQL NULL (never JSON null). */
export function nullableJson(value: Prisma.JsonValue): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null ? Prisma.DbNull : value;
}

/**
 * Wire JSON text of a nullable jsonb column, validated at write time: "" is
 * no value (SQL NULL); anything else must be JSON. jsonb cannot store U+0000,
 * so a JSON text whose strings contain it is rejected like any other NUL input.
 */
export function jsonTextSchema(maxLength: number) {
  return z.string().max(maxLength).transform((text, ctx): Prisma.JsonValue => {
    if (text === '') return null;
    let parsed: Prisma.JsonValue;
    try {
      parsed = JSON.parse(text) as Prisma.JsonValue;
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Expected an empty string or JSON text' });
      return z.NEVER;
    }
    if (containsNul(parsed)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: NUL_MESSAGE });
      return z.NEVER;
    }
    return parsed;
  });
}

/**
 * Server-produced JSON (model answers, executor reports) may contain U+0000,
 * which jsonb cannot store: it becomes U+FFFD instead of failing the write.
 */
export function withoutNul<T extends Prisma.JsonValue>(value: T): T {
  if (typeof value === 'string') return value.replaceAll('\u0000', '\uFFFD') as T;
  if (Array.isArray(value)) return value.map((item) => withoutNul(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key.replaceAll('\u0000', '\uFFFD'), withoutNul(item ?? null)]),
    ) as T;
  }
  return value;
}

/** A server-built value as stored JSON: exactly its JSON.stringify() form, without U+0000. */
export function jsonValue(value: unknown): Prisma.JsonValue {
  const text = JSON.stringify(value);
  return text === undefined ? null : withoutNul(JSON.parse(text) as Prisma.JsonValue);
}

export function parseStoredMethods<T extends string>(
  stored: Prisma.JsonValue,
  allowed: readonly T[],
): T[] {
  const allowedSet = new Set<string>(allowed);
  const selected = new Set(jsonStrings(stored).filter((value): value is T => allowedSet.has(value)));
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
