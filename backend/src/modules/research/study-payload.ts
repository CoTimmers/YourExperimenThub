import { createHash } from 'node:crypto';
import { notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { dataVersionCacheKey, dataVersionCachePrefix, type ExperimentDataVersion } from './data-version.js';
import { ByteLruCache } from './lru-cache.js';
import {
  algorithmRowPayload,
  feedbackQuestionPayload,
  participantVideoPayload,
  publicDatabaseExperimentPayload,
  toParticipantDraft,
  videoSummarySelect,
} from './serializers.js';

// The participant view of a study (`GET /research/experiments/code/:code`,
// contract C15): the draft, videos without provider metadata, arms and
// questions — never the result tables. The serialized body is cached per
// version and served with an ETag, so thousands of participants loading the
// same study cost one build per replica and version.
//
// Rows that change without a syncVersion bump are part of the version:
// background enrichment (titles, playability) and the platform's own videos
// (a deleted or private platform video is served as not playable, and the
// details its rows copy from the catalog — platform-video-copies.ts — follow
// every catalog change: a digest of those copies is part of the key). That
// probe (an aggregate over the study's videos plus a visibility lookup of its
// platform videos) is itself cached per version for PROBE_TTL_MS, so a burst
// of participants loading or revalidating the study costs one probe per
// replica every few seconds; such changes show up within that delay.

const PAYLOAD_FORMAT = 'participant-study-v2';
const MAX_CACHED_STUDIES = 64;
const MAX_CACHED_BYTES = 192 * 1024 * 1024;

export interface StudyPayload {
  etag: string;
  body: Buffer;
}

const payloads = new ByteLruCache<StudyPayload>(MAX_CACHED_STUDIES, MAX_CACHED_BYTES, (payload) => payload.body.length);

/** How long one version probe (video fingerprint + platform visibility) is reused. */
export const PROBE_TTL_MS = 5_000;

interface VersionProbe {
  fingerprint: VideoFingerprint;
  /** Unavailable platform video ids, sorted. */
  unavailable: string[];
}

const probes = new ByteLruCache<VersionProbe>(
  1_000,
  32 * 1024 * 1024,
  (probe) => 320 + probe.fingerprint.platformIds.reduce((sum, id) => sum + id.length * 2 + 16, 0)
    + probe.unavailable.reduce((sum, id) => sum + id.length * 2 + 16, 0),
  PROBE_TTL_MS,
);

/** The pseudo row that stands for "the platform feed" in existing-dataset studies; not a video. */
export const PLATFORM_FEED_VIDEO_ID = 'platform-feed';

export function isPlatformSource(source: string): boolean {
  return source.trim().toLowerCase() === 'platform';
}

/**
 * Platform-sourced experiment videos that can no longer be played: the
 * platform video was deleted or made private. (Unlisted videos stay
 * playable by direct link.)
 */
export async function unavailablePlatformVideoIds(videoIds: readonly string[]): Promise<Set<string>> {
  const candidates = Array.from(new Set(videoIds.filter((id) => id && id !== PLATFORM_FEED_VIDEO_ID)));
  if (candidates.length === 0) return new Set();
  const visible = await prisma.video.findMany({
    where: { id: { in: candidates }, visibility: { not: 'private' } },
    select: { id: true },
  });
  const visibleIds = new Set(visible.map((video) => video.id));
  return new Set(candidates.filter((id) => !visibleIds.has(id)));
}

interface VideoFingerprint {
  count: number;
  playable: number;
  pending: number;
  maxEnrichedAt: string;
  platformIds: string[];
  /** Digest of the platform rows' catalog copies (title, description, tags, channel, thumbnail). */
  platformCopies: string;
}

async function videoFingerprint(experimentId: string): Promise<VideoFingerprint> {
  const [row] = await prisma.$queryRaw<Array<VideoFingerprint>>`
    SELECT COUNT(*)::int AS "count",
           (COUNT(*) FILTER (WHERE "playable"))::int AS "playable",
           (COUNT(*) FILTER (WHERE "enrichmentStatus" IN ('pending', 'enriching')))::int AS "pending",
           COALESCE(MAX("enrichedAt"), '') AS "maxEnrichedAt",
           COALESCE(
             array_agg("videoId") FILTER (WHERE lower(btrim("source")) = 'platform' AND "playable" AND "videoId" <> ${PLATFORM_FEED_VIDEO_ID}),
             '{}'
           ) AS "platformIds",
           md5(COALESCE(string_agg(
             md5("videoId" || chr(31) || "title" || chr(31) || "description" || chr(31) || "tags" || chr(31)
               || "channelTitle" || chr(31) || "thumbnailUrl"),
             '' ORDER BY "videoId"
           ) FILTER (WHERE lower(btrim("source")) = 'platform'), '')) AS "platformCopies"
    FROM "ResearchExperimentVideo"
    WHERE "experimentId" = ${experimentId}`;
  return row ?? { count: 0, playable: 0, pending: 0, maxEnrichedAt: '', platformIds: [], platformCopies: '' };
}

function etagFor(key: string): string {
  return `"${createHash('sha256').update(key).digest('base64url').slice(0, 32)}"`;
}

/** True when an `If-None-Match` header names `etag` (weak comparison, `*` included). */
export function etagMatches(ifNoneMatch: string | string[] | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const values = (Array.isArray(ifNoneMatch) ? ifNoneMatch.join(',') : ifNoneMatch).split(',');
  const bare = etag.replace(/^W\//, '');
  return values.some((value) => {
    const candidate = value.trim().replace(/^W\//, '');
    return candidate === '*' || candidate === bare;
  });
}

async function buildPayload(experimentId: string, unavailable: ReadonlySet<string>, etag: string): Promise<StudyPayload> {
  const [row, videos, algorithms, questions] = await Promise.all([
    prisma.researchExperiment.findUnique({
      where: { id: experimentId },
      // videoIds stays in the participant draft; the other raw imports never do.
      omit: { importedInteractions: true, metadata: true, userIds: true },
    }),
    prisma.researchExperimentVideo.findMany({
      where: { experimentId },
      orderBy: [{ position: 'asc' }, { videoId: 'asc' }],
      select: videoSummarySelect,
    }),
    prisma.researchExperimentAlgorithm.findMany({ where: { experimentId }, orderBy: { algorithmId: 'asc' } }),
    prisma.researchExperimentFeedbackQuestion.findMany({
      where: { experimentId },
      orderBy: [{ position: 'asc' }, { questionId: 'asc' }],
    }),
  ]);
  // Deleted between the access check and this read.
  if (!row) throw notFound('Experiment not found');
  const payload = {
    experiment: toParticipantDraft(row),
    database: {
      // The caller reached the study by its code, so the code stays.
      experiment: publicDatabaseExperimentPayload(row, { includeCode: true }),
      videos: videos.map((video) => {
        const summary = participantVideoPayload(video);
        return unavailable.has(video.videoId) && isPlatformSource(video.source) ? { ...summary, playable: false } : summary;
      }),
      algorithms: algorithms.map(algorithmRowPayload),
      feedbackQuestions: questions.map(feedbackQuestionPayload),
    },
  };
  return { etag, body: Buffer.from(JSON.stringify(payload), 'utf8') };
}

/**
 * The participant payload of an experiment the caller may see. Cheap on a
 * hit: one aggregate over the experiment's videos (plus a visibility lookup
 * when it has platform videos) decides the version.
 */
export async function participantStudyPayload(
  experiment: ExperimentDataVersion & { updatedAt: Date },
): Promise<StudyPayload> {
  const { fingerprint, unavailable: unavailableIds } = await probes.getOrLoad(dataVersionCacheKey(experiment), async () => {
    const probed = await videoFingerprint(experiment.id);
    return { fingerprint: probed, unavailable: Array.from(await unavailablePlatformVideoIds(probed.platformIds)).sort() };
  });
  const unavailable = new Set(unavailableIds);
  // The incarnation token keeps a recreated experiment id from matching the
  // previous study's cached body (and its ETag in a participant's browser).
  const key = [
    PAYLOAD_FORMAT,
    experiment.id,
    experiment.dataEpoch,
    experiment.syncVersion,
    experiment.updatedAt.toISOString(),
    fingerprint.count,
    fingerprint.playable,
    fingerprint.pending,
    fingerprint.maxEnrichedAt,
    fingerprint.platformCopies,
    unavailableIds.join('\u0001'),
  ].join('\u0000');
  const etag = etagFor(key);
  return payloads.getOrLoad(key, () => buildPayload(experiment.id, unavailable, etag));
}

export function forgetParticipantStudyPayloads(experimentId: string): void {
  payloads.deleteWhere((key) => key.split('\u0000')[1] === experimentId);
  probes.deleteWhere((key) => key.startsWith(dataVersionCachePrefix(experimentId)));
}

/** Test hook. */
export function clearParticipantStudyPayloads(): void {
  payloads.clear();
  probes.clear();
}

/** Test hook: ends the reuse window of every version probe (as PROBE_TTL_MS would). */
export function expireStudyPayloadProbes(): void {
  probes.clear();
}

