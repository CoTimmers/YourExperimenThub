import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { dataVersionCacheKey, dataVersionCachePrefix } from './data-version.js';
import { ByteLruCache } from './lru-cache.js';
import { jsonStrings } from './shared.js';
import { PLATFORM_FEED_VIDEO_ID } from './study-payload.js';
import { configuredEntries, configuredVideos, youtubeId } from './synthetic-preconditions.js';

// When a study video counts as completed for a participant (API-CONTRACT.md
// "Completion", contract C12). One rule for progress, the interactions
// acknowledgement (`completedVideoCount`, `videoPhaseComplete`), the "every
// video done" state and the ranking candidates: a video is completed once the
// study's required step for it has been recorded — never by merely opening or
// leaving it. The participant pages (frontend STUDY_COMPLETION) require the
// same steps before moving on.
//
// Required steps of a video:
// - a warm-up video (recommender studies, resolved from `warmupVideoIds`):
//   every configured feedback type plus a watch requirement of
//   `warmupMinWatchSeconds` — or IMPLICIT_WATCH_THRESHOLD_MS when the study
//   also configures `implicit` and that is longer (the larger of the two);
// - any other video: every configured feedback type (`implicit` being a watch
//   requirement of IMPLICIT_WATCH_THRESHOLD_MS), or that watch requirement
//   alone when the study configures no feedback type.
// A step is met by one event of the participant for the video (researcher
// imports never count): `rating` 1–5, `like_dislike` true/false, non-blank
// `text_feedback`, `click`, or a `watch_time` whose watchTimeMs reaches the
// requirement capped by the video duration. The duration is the study video
// row's `durationSeconds` when it is set (> 0); only when it is not, the
// player-reported `mediaDurationMs` of that event's metadata
// (`watchRequirementDurationMs`, mirrored by the frontend).
//
// Skipped videos: a video the participant reported `video_unavailable` (and
// did not complete) is resolved as skipped: it is no longer a ranking
// candidate for that participant. A report does not lower the completion
// target by itself (REVIEW-1B B2: skipping every video must not complete a
// study). The target is max(1, interactionDepth), lowered only when the
// participant has no other completable video left: to completed + remaining
// + the reported skips beyond the allowance, where
// - remaining = the study's server-playable videos (see completionPool) the
//   participant neither completed nor skipped;
// - at most maxCountedSkips(interactionDepth) = max(1, floor(depth / 4))
//   participant-reported skips of server-playable videos count toward
//   completion; a video the server itself knows is unplayable (`playable`
//   false after enrichment or on save, a deleted or private platform video)
//   is never in the pool, so it does not count against the allowance.
// A participant who skipped more videos than the allowance and has nothing
// left to complete is not complete (the owner sees `skippedVideoCount`).

/** Watch requirement of a non-warm-up video (`implicit` feedback, or no feedback configured). */
export const IMPLICIT_WATCH_THRESHOLD_MS = 1_500;
/** The duration cap never lowers a watch requirement below this. */
export const MINIMUM_WATCH_THRESHOLD_MS = 250;
/** A requirement is at most max(ratio × duration, duration − slack): timer granularity and start-up. */
export const WATCH_DURATION_CAP_RATIO = 0.9;
export const WATCH_DURATION_CAP_SLACK_MS = 1_000;
/** Metadata key of a `watch_time` event carrying the duration the player reported (milliseconds). */
export const MEDIA_DURATION_METADATA_KEY = 'mediaDurationMs';
/** The participant event that resolves a video as skipped (it could not be played). */
export const SKIP_EVENT_TYPE = 'video_unavailable';

export const COMPLETION_FEEDBACK_TYPES = ['text', 'likeDislike', 'rating', 'implicit', 'clicks'] as const;
export type CompletionStep = typeof COMPLETION_FEEDBACK_TYPES[number];

/** Experiment columns the rule needs (no raw imports). */
export const completionExperimentSelect = {
  id: true,
  dataEpoch: true,
  syncVersion: true,
  experimentPurpose: true,
  feedbackTypes: true,
  warmupVideoIds: true,
  warmupMinWatchSeconds: true,
} satisfies Prisma.ResearchExperimentSelect;

export interface CompletionExperiment {
  id: string;
  dataEpoch: string;
  syncVersion: number;
  experimentPurpose: string;
  feedbackTypes: Prisma.JsonValue;
  warmupVideoIds: string;
  warmupMinWatchSeconds: number;
}

/**
 * The effective watch requirement of a video: the requested one capped at the
 * duration minus a tolerance, never below MINIMUM_WATCH_THRESHOLD_MS (same
 * formula as the frontend's `watchThresholdForDuration`).
 */
export function watchThresholdForDuration(requestedMs: number, durationMs: number | null | undefined): number {
  const requested = Math.max(0, requestedMs);
  if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return requested;
  const cap = Math.max(
    MINIMUM_WATCH_THRESHOLD_MS,
    Math.max(durationMs * WATCH_DURATION_CAP_RATIO, durationMs - WATCH_DURATION_CAP_SLACK_MS),
  );
  return Math.min(requested, Math.round(cap));
}

/**
 * The duration (ms) that caps a video's watch requirement: the study video
 * row's `durationSeconds` when set, else the duration the player reported in
 * the `watch_time` event (null when neither is known). The SQL below applies
 * exactly this rule.
 */
export function watchRequirementDurationMs(datasetDurationSeconds: number, eventMediaDurationMs: number | null | undefined): number | null {
  if (Number.isFinite(datasetDurationSeconds) && datasetDurationSeconds > 0) return datasetDurationSeconds * 1000;
  if (eventMediaDurationMs !== null && eventMediaDurationMs !== undefined && Number.isFinite(eventMediaDurationMs) && eventMediaDurationMs > 0) {
    return eventMediaDurationMs;
  }
  return null;
}

/** The watch requirement (ms, before the duration cap) of a warm-up video. */
export function warmupWatchRequirementMs(warmupMinWatchSeconds: number, feedbackTypes: readonly string[]): number {
  const warmup = Math.max(0, warmupMinWatchSeconds) * 1000;
  return feedbackTypes.includes('implicit') ? Math.max(warmup, IMPLICIT_WATCH_THRESHOLD_MS) : warmup;
}

/** Participant-reported skips that can count toward completion: max(1, floor(depth / 4)). */
export function maxCountedSkips(interactionDepth: number): number {
  return Math.max(1, Math.floor(Math.max(1, interactionDepth) / 4));
}

/**
 * Whether the video phase is complete (see the file comment):
 * `completedVideoCount` videos completed, `skippedVideoCount` server-playable
 * videos reported unavailable and not completed, `remainingVideoCount`
 * server-playable videos neither completed nor skipped.
 */
export function videoPhaseComplete(input: {
  completedVideoCount: number;
  skippedVideoCount: number;
  interactionDepth: number;
  remainingVideoCount: number;
}): boolean {
  const completed = Math.max(0, input.completedVideoCount);
  const skipped = Math.max(0, input.skippedVideoCount);
  if (completed + skipped === 0) return false;
  const uncounted = Math.max(0, skipped - maxCountedSkips(input.interactionDepth));
  const target = Math.min(Math.max(1, input.interactionDepth), completed + Math.max(0, input.remainingVideoCount) + uncounted);
  return completed >= target;
}

/** The configured per-video feedback types, known ones only, without duplicates. */
export function configuredFeedbackTypes(feedbackTypes: Prisma.JsonValue): CompletionStep[] {
  const known = new Set<string>(COMPLETION_FEEDBACK_TYPES);
  return Array.from(new Set(jsonStrings(feedbackTypes).filter((type): type is CompletionStep => known.has(type))));
}

/** The steps a video requires (see the file comment). */
export function requiredSteps(feedbackTypes: readonly CompletionStep[], warmup: boolean): CompletionStep[] {
  if (warmup) return Array.from(new Set<CompletionStep>([...feedbackTypes, 'implicit']));
  return feedbackTypes.length > 0 ? [...feedbackTypes] : ['implicit'];
}

// Warm-up ids per experiment data version (id, dataEpoch, syncVersion): the
// researcher-typed list only changes with a save, which bumps syncVersion.
const warmupIdCache = new ByteLruCache<string[]>(
  2_000,
  8 * 1024 * 1024,
  (ids) => 64 + ids.reduce((sum, id) => sum + id.length * 2 + 16, 0),
);

/** Test hook / memory release (keys embed the version, so no invalidation is needed for correctness). */
export function forgetCompletionCaches(experimentId?: string): void {
  if (experimentId === undefined) warmupIdCache.clear();
  else {
    const prefix = dataVersionCachePrefix(experimentId);
    warmupIdCache.deleteWhere((key) => key.startsWith(prefix));
  }
}

/**
 * The warm-up videos of a recommender study: the rows `warmupVideoIds` names
 * (ids, YouTube or direct URLs), resolved like the synthetic runner does.
 * Only the rows an entry can match are read.
 */
export function warmupVideoIds(experiment: CompletionExperiment): Promise<string[]> {
  if (experiment.experimentPurpose !== 'recommender') return Promise.resolve([]);
  const entries = configuredEntries(experiment.warmupVideoIds)
    .map((entry) => entry.split(/[\t,]/, 1)[0]?.trim() ?? entry)
    .filter(Boolean);
  if (entries.length === 0) return Promise.resolve([]);
  return warmupIdCache.getOrLoad(dataVersionCacheKey(experiment), async () => {
    const values = Array.from(new Set(entries));
    const ids = Array.from(new Set([
      ...values,
      ...values.map(youtubeId).filter((id): id is string => id !== null),
    ]));
    const rows = await prisma.researchExperimentVideo.findMany({
      where: {
        experimentId: experiment.id,
        OR: [
          { videoId: { in: ids } },
          { sourceId: { in: values } },
          { providerUrl: { in: values } },
          { url: { in: values } },
        ],
      },
      orderBy: [{ position: 'asc' }, { videoId: 'asc' }],
      select: { videoId: true, sourceId: true, providerUrl: true, url: true },
    });
    return configuredVideos(rows, experiment.warmupVideoIds).map((row) => row.videoId);
  });
}

// Regular expressions are bound as parameters (no backslash escaping in SQL text).
/** A plain decimal number of milliseconds (no sign, no exponent, bounded length). */
const WATCH_MS_PATTERN = '^\\s*[0-9]{1,12}(\\.[0-9]{1,6})?\\s*$';
/** The plain `mediaDurationMs` number of the event's metadata JSON text (first occurrence; `1e3` or `"12"` do not match). */
const MEDIA_DURATION_PATTERN = `"${MEDIA_DURATION_METADATA_KEY}"\\s*:\\s*([0-9]{1,12}(?:\\.[0-9]{1,6})?)\\s*[,}]`;

interface VideoStepTimes {
  videoId: string;
  rating: string | null;
  likeDislike: string | null;
  text: string | null;
  clicks: string | null;
  implicit: string | null;
  unavailable: string | null;
}

export interface VideoResolution {
  /** Completed videos, oldest completion first. */
  completed: string[];
  /** Videos reported `video_unavailable` and not completed, oldest report first. */
  skipped: string[];
}

/** Videos the participant completed in this study, oldest completion first. */
export async function completedVideoIds(experiment: CompletionExperiment, participantId: string): Promise<string[]> {
  return (await resolvedVideos(experiment, participantId)).completed;
}

/**
 * Videos the participant completed (oldest completion first; completion time
 * = the latest of the earliest events meeting each required step) or skipped.
 * One indexed read of the participant's own events; the video rows are
 * joined by primary key for their duration.
 */
export async function resolvedVideos(experiment: CompletionExperiment, participantId: string): Promise<VideoResolution> {
  const feedbackTypes = configuredFeedbackTypes(experiment.feedbackTypes);
  const warmupIds = await warmupVideoIds(experiment);
  const warmupMs = warmupWatchRequirementMs(experiment.warmupMinWatchSeconds, feedbackTypes);
  // Numeric strings only (no exponent, bounded length), so a cast never throws;
  // CASE guarantees the test runs before the cast.
  const rows = await prisma.$queryRaw<VideoStepTimes[]>`
    SELECT
      i."videoId" AS "videoId",
      MIN(i."createdAt") FILTER (WHERE i."eventType" = 'rating' AND i."rating" ~ '^[1-5]$') AS "rating",
      MIN(i."createdAt") FILTER (WHERE i."eventType" = 'like_dislike' AND i."liked" IN ('true', 'false')) AS "likeDislike",
      MIN(i."createdAt") FILTER (WHERE i."eventType" = 'text_feedback' AND btrim(i."textFeedback") <> '') AS "text",
      MIN(i."createdAt") FILTER (WHERE i."eventType" = 'click') AS "clicks",
      MIN(i."createdAt") FILTER (
        WHERE i."eventType" = 'watch_time'
          AND w."watchMs" IS NOT NULL
          AND w."watchMs" >= LEAST(
            CASE WHEN i."videoId" = ANY(${warmupIds}::text[]) THEN ${warmupMs}::numeric ELSE ${IMPLICIT_WATCH_THRESHOLD_MS}::numeric END,
            CASE WHEN w."durationMs" > 0 THEN ROUND(GREATEST(
              ${MINIMUM_WATCH_THRESHOLD_MS}::numeric,
              w."durationMs" * ${WATCH_DURATION_CAP_RATIO}::numeric,
              w."durationMs" - ${WATCH_DURATION_CAP_SLACK_MS}::numeric
            )) END
          )
      ) AS "implicit",
      MIN(i."createdAt") FILTER (WHERE i."eventType" = ${SKIP_EVENT_TYPE}) AS "unavailable"
    FROM "ResearchExperimentInteraction" i
    LEFT JOIN "ResearchExperimentVideo" v
      ON v."experimentId" = i."experimentId" AND v."videoId" = i."videoId"
    CROSS JOIN LATERAL (
      SELECT
        CASE WHEN i."eventType" = 'watch_time' AND i."watchTimeMs" ~ ${WATCH_MS_PATTERN}
          THEN btrim(i."watchTimeMs")::numeric END AS "watchMs",
        CASE
          WHEN i."eventType" <> 'watch_time' THEN NULL
          WHEN COALESCE(v."durationSeconds", 0) > 0 THEN v."durationSeconds"::numeric * 1000
          ELSE substring(i."metadata" from ${MEDIA_DURATION_PATTERN})::numeric
        END AS "durationMs"
    ) w
    WHERE i."experimentId" = ${experiment.id}
      AND i."participantId" = ${participantId}
      AND i."source" <> 'imported'
      AND i."videoId" <> ''
      AND i."eventType" IN ('rating', 'like_dislike', 'text_feedback', 'click', 'watch_time', ${SKIP_EVENT_TYPE})
    GROUP BY i."videoId"`;

  const warmup = new Set(warmupIds);
  const completed: Array<{ videoId: string; at: string }> = [];
  const skipped: Array<{ videoId: string; at: string }> = [];
  for (const row of rows) {
    const steps = requiredSteps(feedbackTypes, warmup.has(row.videoId));
    let at = '';
    let complete = true;
    for (const step of steps) {
      const time = row[step];
      if (!time) {
        complete = false;
        break;
      }
      if (time > at) at = time;
    }
    if (complete) completed.push({ videoId: row.videoId, at });
    else if (row.unavailable) skipped.push({ videoId: row.videoId, at: row.unavailable });
  }
  const byTime = (left: { videoId: string; at: string }, right: { videoId: string; at: string }) =>
    (left.at < right.at ? -1 : left.at > right.at ? 1 : left.videoId < right.videoId ? -1 : left.videoId > right.videoId ? 1 : 0);
  completed.sort(byTime);
  skipped.sort(byTime);
  return { completed: completed.map((entry) => entry.videoId), skipped: skipped.map((entry) => entry.videoId) };
}

export interface CompletionPool {
  /** Server-playable videos the participant neither completed nor skipped. */
  remaining: number;
  /** Server-playable videos the participant reported unavailable (and did not complete). */
  reportedSkips: number;
}

/**
 * The participant's pool among the study's server-playable videos: `playable`
 * rows, the platform-feed pseudo row and deleted or private platform videos
 * excluded.
 */
export async function completionPool(experimentId: string, resolution: VideoResolution): Promise<CompletionPool> {
  const [row] = await prisma.$queryRaw<Array<{ remaining: number; reportedSkips: number }>>`
    SELECT
      COUNT(*) FILTER (
        WHERE NOT (v."videoId" = ANY(${resolution.completed}::text[]))
          AND NOT (v."videoId" = ANY(${resolution.skipped}::text[]))
      )::int AS "remaining",
      COUNT(*) FILTER (WHERE v."videoId" = ANY(${resolution.skipped}::text[]))::int AS "reportedSkips"
    FROM "ResearchExperimentVideo" v
    WHERE v."experimentId" = ${experimentId}
      AND v."playable"
      AND NOT (
        lower(btrim(v."source")) = 'platform'
        AND (
          v."videoId" = ${PLATFORM_FEED_VIDEO_ID}
          OR NOT EXISTS (SELECT 1 FROM "Video" p WHERE p."id" = v."videoId" AND p."visibility" <> 'private')
        )
      )`;
  return { remaining: row?.remaining ?? 0, reportedSkips: row?.reportedSkips ?? 0 };
}

export interface VideoProgress {
  completedVideoIds: string[];
  skippedVideoIds: string[];
  videoPhaseComplete: boolean;
}

/** The participant's video phase (the pool is read only when the depth alone does not decide). */
export async function videoProgress(
  experiment: CompletionExperiment & { interactionDepth: number },
  participantId: string,
): Promise<VideoProgress> {
  const resolution = await resolvedVideos(experiment, participantId);
  const depthReached = resolution.completed.length >= Math.max(1, experiment.interactionDepth);
  const nothingResolved = resolution.completed.length + resolution.skipped.length === 0;
  const pool = depthReached || nothingResolved
    ? { remaining: 0, reportedSkips: 0 }
    : await completionPool(experiment.id, resolution);
  return {
    completedVideoIds: resolution.completed,
    skippedVideoIds: resolution.skipped,
    videoPhaseComplete: depthReached || (!nothingResolved && videoPhaseComplete({
      completedVideoCount: resolution.completed.length,
      skippedVideoCount: pool.reportedSkips,
      interactionDepth: experiment.interactionDepth,
      remainingVideoCount: pool.remaining,
    })),
  };
}
