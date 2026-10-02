import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { fallbackExperimentRanking, sanitizePythonRanking } from './experiment-ranking.js';
import { importedDatasetKey, importedInteractionWindow } from './imported-interactions.js';
import { completionExperimentSelect, resolvedVideos } from './completion.js';
import { dataVersionCacheKey, dataVersionCachePrefix } from './data-version.js';
import { ByteLruCache } from './lru-cache.js';
import { parseStoredProjectFiles } from './project-files.js';
import { rankProjectArm, type ProjectRankFailureReason } from './project-ranking.js';
import { parsePublishedAlgorithmSnapshots, publishedAlgorithmArmId } from './published-algorithms.js';
import { PARTICIPANT_PYTHON_SLOT_WAIT_MS, acquirePythonRankingSlot } from './python-capacity.js';
import {
  MAX_EXPERIMENT_RANK_CANDIDATES,
  MAX_EXPERIMENT_RANK_INTERACTIONS,
  isRecommenderBusyError,
  newestSerialized,
  newestSerializedWithin,
  rankExperimentWithPython,
  serializeInteractions,
  type PythonExperimentInteraction,
  type PythonRankedItem,
  type SerializedInteractions,
} from './python-filter-client.js';
import { lostBindingError } from './participant-binding.js';
import { pythonOutcomeReason, recordRankingEvent, type RankingEventInput } from './ranking-events.js';
import { MAX_RUNTIME_INTERACTION_METADATA_LENGTH } from './schemas.js';
import { toPythonExperimentInteraction } from './serializers.js';
import {
  PYTHON_POST_FILTER_METHODS,
  PYTHON_PRE_FILTER_METHODS,
  parseStoredMethods,
  toPythonCandidate,
} from './shared.js';
import { PLATFORM_FEED_VIDEO_ID, isPlatformSource, unavailablePlatformVideoIds } from './study-payload.js';

// Participant ranking (contract C13). The server decides the candidate set:
// ineligible or duplicate client ids are dropped instead of failing the
// request, large pools are sampled deterministically, and every outcome —
// including "nothing left to rank" — is recorded as a ranking event whose
// slateId the client reuses as the impressions' recommendationSetId.

export const rankExperimentSelect = {
  // The completion rule decides which videos are no longer candidates.
  ...completionExperimentSelect,
  id: true,
  ownerId: true,
  status: true,
  participantMode: true,
  experimentPurpose: true,
  algorithms: true,
  publishedAlgorithms: true,
  customAlgorithmName: true,
  customAlgorithmCode: true,
  customAlgorithmMode: true,
  customProjectFiles: true,
  customProjectEnvironmentId: true,
  dataEpoch: true,
  syncVersion: true,
  preFilterMethods: true,
  postFilterMethods: true,
  customPreFilterName: true,
  customPreFilterCode: true,
  customPostFilterName: true,
  customPostFilterCode: true,
} satisfies Prisma.ResearchExperimentSelect;
export type RankExperiment = Prisma.ResearchExperimentGetPayload<{ select: typeof rankExperimentSelect }>;

/** A ranked video as participants receive it (the recommender's per-item `reason` stays server-side). */
export interface RankedSlateItem {
  videoId: string;
  score?: number;
}

export interface RankResponse {
  slateId: string;
  algorithmId: string;
  items: RankedSlateItem[];
  fallback: boolean;
  warnings: string[];
}

/**
 * Bytes of a participant's own history sent with one ranking (JSON of the
 * interaction rows). With runtime metadata capped at
 * MAX_RUNTIME_INTERACTION_METADATA_LENGTH characters when written, the newest
 * rows that fit are sent — at most MAX_EXPERIMENT_RANK_INTERACTIONS of them —
 * leaving most of the recommender's 8 MiB body (MAX_PYTHON_REQUEST_BODY_BYTES)
 * to the candidates and the imported history. The database returns only rows
 * within this budget, so a participant can never make a ranking read or send
 * an unbounded history.
 */
export const OWN_HISTORY_MAX_BYTES = 2 * 1024 * 1024;

export interface RankRequestContext {
  experiment: RankExperiment;
  /** The bound participant, or a placeholder for an owner preview. */
  participantId: string;
  /** The account the participant id is bound to (absent for an owner preview). */
  accountId?: string;
  algorithmId: string;
  candidateIds?: string[];
  sourceVideoId?: string;
  limit: number;
  /** Owner preview: no participant history, nothing recorded. */
  preview: boolean;
  logger: FastifyBaseLogger;
}

// Participant warnings stay generic: researcher error text is owner-only.
const PROJECT_FALLBACK_WARNINGS: Record<ProjectRankFailureReason, string> = {
  unavailable: 'Python ranking was unavailable; the dataset order was used.',
  capacity: 'Python ranking is busy; the dataset order was used.',
  project_error: 'Python ranking failed; the dataset order was used.',
};
export const NO_CANDIDATES_WARNING = 'No eligible videos remain for this participant.';
export const SKIPPED_CANDIDATES_WARNING = 'Some requested videos are not available in this study and were skipped.';

interface EligibleVideo {
  videoId: string;
  source: string;
}

interface CandidateSelection {
  videoIds: string[];
  sourceVideoId: string | undefined;
  /** Owner-facing notes recorded on the ranking event. */
  notes: string[];
  participantWarnings: string[];
}

/**
 * A 53-bit non-cryptographic string hash (cyrb53): deterministic and well
 * spread, and cheap enough to key 25 000 candidates on every ranking (a
 * sample only needs to be stable and unbiased, not secret).
 */
export function sampleHash(value: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Stable per (participant, source video) so a reload shows the same slate. */
export function deterministicSample<T extends { videoId: string }>(items: readonly T[], size: number, seed: string): T[] {
  if (items.length <= size) return [...items];
  const seedHash = sampleHash(seed) % 4294967296;
  const keyed = items.map((item, index) => ({ index, key: sampleHash(item.videoId, seedHash) }));
  keyed.sort((left, right) => left.key - right.key || left.index - right.index);
  const kept = keyed.slice(0, size).map((entry) => entry.index).sort((left, right) => left - right);
  return kept.map((index) => items[index]!);
}

/**
 * The study's playable videos that are still available (deleted or private
 * platform videos and the platform-feed pseudo row left out), in position
 * order: the default candidate pool before a participant's completed and
 * skipped videos are removed. Cached per experiment version for a few
 * seconds, so a burst of rankings reads the (up to 25 000-row) video list and
 * the platform visibility once; playability can also change through
 * enrichment and platform visibility without a new version, hence the TTL.
 */
const CANDIDATE_POOL_TTL_MS = 10_000;
interface CandidatePool {
  videos: EligibleVideo[];
  /** Platform videos left out because they were deleted or made private. */
  unavailablePlatformVideos: number;
}

const candidatePools = new ByteLruCache<CandidatePool>(
  256,
  64 * 1024 * 1024,
  (pool) => 64 + pool.videos.reduce((sum, video) => sum + (video.videoId.length + video.source.length) * 2 + 48, 0),
  CANDIDATE_POOL_TTL_MS,
);

function candidatePool(experiment: RankExperiment): Promise<CandidatePool> {
  return candidatePools.getOrLoad(dataVersionCacheKey(experiment), async () => {
    const rows = await prisma.researchExperimentVideo.findMany({
      where: { experimentId: experiment.id, playable: true },
      orderBy: [{ position: 'asc' }, { videoId: 'asc' }],
      select: { videoId: true, source: true },
    });
    const platform = await playableOnPlatform(rows);
    // The pseudo row is not a video: it is not counted as unavailable.
    const pseudoRows = rows.filter((row) => isPlatformSource(row.source) && row.videoId === PLATFORM_FEED_VIDEO_ID).length;
    return { videos: platform.kept, unavailablePlatformVideos: platform.dropped - pseudoRows };
  });
}

/** Frees this replica's candidate pools of an experiment (after a save or delete). */
export function forgetRankingCaches(experimentId?: string): void {
  if (experimentId === undefined) candidatePools.clear();
  else candidatePools.deleteWhere((key) => key.startsWith(dataVersionCachePrefix(experimentId)));
}

/** Drops platform videos that were deleted or made private, and the platform-feed pseudo row. */
async function playableOnPlatform(videos: EligibleVideo[]): Promise<{ kept: EligibleVideo[]; dropped: number }> {
  const platformIds = videos.filter((video) => isPlatformSource(video.source)).map((video) => video.videoId);
  if (platformIds.length === 0) return { kept: videos, dropped: 0 };
  const unavailable = await unavailablePlatformVideoIds(platformIds);
  const kept = videos.filter((video) => !(isPlatformSource(video.source)
    && (video.videoId === PLATFORM_FEED_VIDEO_ID || unavailable.has(video.videoId))));
  return { kept, dropped: videos.length - kept.length };
}

async function selectCandidates(context: RankRequestContext): Promise<CandidateSelection> {
  const experimentId = context.experiment.id;
  const notes: string[] = [];
  const participantWarnings: string[] = [];
  let sourceVideoId = context.sourceVideoId?.trim() || undefined;
  if (sourceVideoId) {
    const member = await prisma.researchExperimentVideo.findUnique({
      where: { experimentId_videoId: { experimentId, videoId: sourceVideoId } },
      select: { videoId: true },
    });
    if (!member) {
      notes.push('The source video is not a video of this experiment; it was ignored.');
      sourceVideoId = undefined;
    }
  }

  let eligible: EligibleVideo[];
  if (context.candidateIds) {
    const seen = new Set<string>();
    const requested: string[] = [];
    let duplicates = 0;
    for (const raw of context.candidateIds) {
      const videoId = raw.trim();
      if (!videoId) continue;
      if (seen.has(videoId)) {
        duplicates += 1;
        continue;
      }
      seen.add(videoId);
      if (videoId !== sourceVideoId) requested.push(videoId);
    }
    const rows = requested.length > 0
      ? await prisma.researchExperimentVideo.findMany({
          where: { experimentId, videoId: { in: requested } },
          select: { videoId: true, source: true, playable: true },
        })
      : [];
    const byId = new Map(rows.map((row) => [row.videoId, row]));
    let notMembers = 0;
    let notPlayable = 0;
    const playable: EligibleVideo[] = [];
    for (const videoId of requested) {
      const row = byId.get(videoId);
      if (!row) notMembers += 1;
      else if (!row.playable) notPlayable += 1;
      else playable.push({ videoId: row.videoId, source: row.source });
    }
    const platform = await playableOnPlatform(playable);
    eligible = platform.kept;
    notPlayable += platform.dropped;
    if (duplicates + notMembers + notPlayable > 0) {
      notes.push(
        `Dropped candidate ids: ${notMembers} not in the experiment, ${notPlayable} not playable, ${duplicates} duplicate${duplicates === 1 ? '' : 's'}.`,
      );
    }
    if (notMembers + notPlayable > 0) participantWarnings.push(SKIPPED_CANDIDATES_WARNING);
  } else {
    const [pool, resolution] = await Promise.all([
      candidatePool(context.experiment),
      context.preview
        ? Promise.resolve({ completed: [] as string[], skipped: [] as string[] })
        : resolvedVideos(context.experiment, context.participantId),
    ]);
    // Completed and skipped (reported unavailable) videos are resolved: never offered again.
    const done = new Set(resolution.completed);
    const skipped = new Set(resolution.skipped);
    eligible = pool.videos.filter((row) => row.videoId !== sourceVideoId && !done.has(row.videoId) && !skipped.has(row.videoId));
    if (done.size > 0 || skipped.size > 0 || pool.unavailablePlatformVideos > 0) {
      notes.push(
        `Candidates: every playable video not completed or skipped yet (${done.size} completed, ${skipped.size} skipped as unavailable, ${pool.unavailablePlatformVideos} platform video(s) no longer available).`,
      );
    }
  }

  if (eligible.length > MAX_EXPERIMENT_RANK_CANDIDATES) {
    notes.push(
      `${eligible.length} eligible candidates; a deterministic sample of ${MAX_EXPERIMENT_RANK_CANDIDATES} was ranked.`,
    );
    eligible = deterministicSample(eligible, MAX_EXPERIMENT_RANK_CANDIDATES, `${context.participantId}\u0000${sourceVideoId ?? ''}`);
  }
  return { videoIds: eligible.map((video) => video.videoId), sourceVideoId, notes, participantWarnings };
}

type OwnInteractionRow = Pick<
  Prisma.ResearchExperimentInteractionGetPayload<{}>,
  'participantId' | 'videoId' | 'eventType' | 'rating' | 'liked' | 'watchTimeMs' | 'createdAt' | 'metadata'
>;

/**
 * The participant's own recent events, oldest first (none for an owner
 * preview): the newest rows whose running size stays within
 * OWN_HISTORY_MAX_BYTES, computed by the database on the
 * (experimentId, participantId, createdAt DESC, interactionId DESC) index, so
 * only rows within the budget are ever loaded (metadata is also truncated in
 * SQL). The JSON sent is then trimmed to the budget exactly.
 */
export async function ownInteractions(
  experimentId: string,
  participantId: string,
  maxBytes = OWN_HISTORY_MAX_BYTES,
): Promise<SerializedInteractions> {
  const rows = await prisma.$queryRaw<OwnInteractionRow[]>`
    SELECT "participantId", "videoId", "eventType", "rating", "liked", "watchTimeMs", "createdAt", "metadata"
    FROM (
      SELECT i."participantId", i."videoId", i."eventType", i."rating", i."liked", i."watchTimeMs", i."createdAt",
        left(i."metadata", ${MAX_RUNTIME_INTERACTION_METADATA_LENGTH}::int) AS "metadata", i."interactionId",
        SUM(
          160 + octet_length(i."participantId") + octet_length(i."videoId") + octet_length(i."eventType")
          + octet_length(i."rating") + octet_length(i."liked") + octet_length(i."watchTimeMs")
          + octet_length(i."createdAt") + octet_length(left(i."metadata", ${MAX_RUNTIME_INTERACTION_METADATA_LENGTH}::int))
        ) OVER (ORDER BY i."createdAt" DESC, i."interactionId" DESC ROWS UNBOUNDED PRECEDING) AS "runningBytes"
      FROM "ResearchExperimentInteraction" i
      WHERE i."experimentId" = ${experimentId} AND i."participantId" = ${participantId} AND i."source" <> 'imported'
      ORDER BY i."createdAt" DESC, i."interactionId" DESC
      LIMIT ${MAX_EXPERIMENT_RANK_INTERACTIONS}
    ) recent
    WHERE recent."runningBytes" <= ${maxBytes}
    ORDER BY recent."createdAt" DESC, recent."interactionId" DESC`;
  const serialized = serializeInteractions(rows.reverse().map(toPythonExperimentInteraction));
  // JSON escaping can make a row longer than its raw bytes: trim to the budget.
  return newestSerializedWithin(serialized, MAX_EXPERIMENT_RANK_INTERACTIONS, maxBytes);
}

/**
 * The whole history as one list (project arms: the executor receives it with
 * every request): the newest imported rows that fit beside the participant's
 * own events, then those events — the same rows the recommender assembles
 * from its cached dataset.
 */
async function combinedInteractions(context: RankRequestContext, own: SerializedInteractions): Promise<PythonExperimentInteraction[]> {
  const window = await importedInteractionWindow(context.experiment);
  const imported = newestSerialized(window, MAX_EXPERIMENT_RANK_INTERACTIONS - own.count);
  return JSON.parse(`[${[imported.json, own.json].filter(Boolean).join(',')}]`) as PythonExperimentInteraction[];
}

export async function rankParticipantSlate(context: RankRequestContext): Promise<RankResponse> {
  const { experiment, algorithmId, logger } = context;
  const slateId = randomUUID();
  const startedAt = Date.now();
  const selection = await selectCandidates(context);

  // The event is written only while the participant is still bound (the
  // ranking may take seconds): a participation withdrawn or anonymized
  // meanwhile gets no event and the request is refused.
  const record = async (event: Pick<RankingEventInput, 'outcome' | 'reason' | 'warnings' | 'returnedCount' | 'candidateCount'>) => {
    if (context.preview) return;
    const recorded = await recordRankingEvent({
      experimentId: experiment.id,
      participantId: context.participantId,
      algorithmId,
      latencyMs: Date.now() - startedAt,
      source: 'participant',
      slateId,
      ...event,
      warnings: [...selection.notes, ...(event.warnings ?? [])],
    }, logger, { accountId: context.accountId ?? '' });
    if (!recorded) throw await lostBindingError(context.accountId ?? '');
  };
  const respond = (items: PythonRankedItem[], fallback: boolean, warnings: string[]): RankResponse => ({
    slateId,
    algorithmId,
    items: items.map((item) => (item.score === undefined ? { videoId: item.videoId } : { videoId: item.videoId, score: item.score })),
    fallback,
    warnings: [...warnings, ...selection.participantWarnings].slice(0, 20),
  });

  if (selection.videoIds.length === 0) {
    await record({ outcome: 'fallback', reason: 'no_candidates', candidateCount: 0, returnedCount: 0 });
    return respond([], true, [NO_CANDIDATES_WARNING]);
  }

  const videoRows = await prisma.researchExperimentVideo.findMany({
    where: { experimentId: experiment.id, videoId: { in: selection.videoIds } },
    select: {
      videoId: true,
      title: true,
      description: true,
      tags: true,
      publishedAt: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      channelTitle: true,
      source: true,
    },
  });
  const videoById = new Map(videoRows.map((video) => [video.videoId, video]));
  // A row deleted between selection and load (a concurrent save) is skipped.
  const candidateIds = selection.videoIds.filter((videoId) => videoById.has(videoId));
  const candidates = candidateIds.map((videoId, index) => {
    const video = videoById.get(videoId)!;
    return toPythonCandidate(video, index + 1, video.channelTitle || video.source);
  });
  if (candidates.length === 0) {
    await record({ outcome: 'fallback', reason: 'no_candidates', candidateCount: 0, returnedCount: 0 });
    return respond([], true, [NO_CANDIDATES_WARNING]);
  }
  const limit = Math.min(context.limit, candidates.length);
  const fallbackItems = fallbackExperimentRanking(candidateIds, limit);
  const candidateCount = candidates.length;

  // Project arms (contract P5) run in the sandbox executor: the project
  // owns the whole pipeline, so the configured filters are not applied.
  const projectArm = experiment.customAlgorithmMode === 'project' && algorithmId === experiment.customAlgorithmName.trim();
  // Loaded before taking a Python slot (the imported part is cached per version).
  const own = context.preview
    ? serializeInteractions([])
    : await ownInteractions(experiment.id, context.participantId);
  const projectInteractions = projectArm ? await combinedInteractions(context, own) : null;
  const release = await acquirePythonRankingSlot(experiment.id, { waitMs: PARTICIPANT_PYTHON_SLOT_WAIT_MS });
  if (!release) {
    logger.warn({ experimentId: experiment.id }, 'Python ranking capacity exhausted; dataset order used');
    await record({ outcome: 'fallback', reason: 'capacity', candidateCount, returnedCount: fallbackItems.length });
    return respond(fallbackItems, true, ['Python ranking is busy; the dataset order was used.']);
  }

  if (projectInteractions) {
    let outcome: Awaited<ReturnType<typeof rankProjectArm>>;
    try {
      outcome = await rankProjectArm({
        experimentId: experiment.id,
        ownerId: experiment.ownerId,
        dataEpoch: experiment.dataEpoch,
        syncVersion: experiment.syncVersion,
        files: parseStoredProjectFiles(experiment.customProjectFiles),
        environmentId: experiment.customProjectEnvironmentId,
      }, {
        participantId: context.participantId,
        algorithmId,
        ...(selection.sourceVideoId ? { sourceVideoId: selection.sourceVideoId } : {}),
        limit,
        candidates,
        interactions: projectInteractions,
      }, { logger });
    } finally {
      release();
    }
    if (outcome.kind === 'failed') {
      await record({
        outcome: 'fallback',
        reason: outcome.reason,
        warnings: [outcome.detail],
        candidateCount,
        returnedCount: fallbackItems.length,
      });
      return respond(fallbackItems, true, [PROJECT_FALLBACK_WARNINGS[outcome.reason]]);
    }
    if (outcome.returnedByProject > 0 && outcome.items.length === 0) {
      logger.warn({ experimentId: experiment.id }, 'project ranking returned no eligible candidate IDs');
      await record({ outcome: 'fallback', reason: 'unusable_result', candidateCount, returnedCount: fallbackItems.length });
      return respond(fallbackItems, true, ['Python ranking returned an unusable result; the dataset order was used.']);
    }
    await record({ outcome: 'python', reason: '', candidateCount, returnedCount: outcome.items.length });
    return respond(
      outcome.items,
      false,
      outcome.returnedByProject > outcome.items.length ? ['Unrecognized or duplicate recommendation IDs were removed.'] : [],
    );
  }

  const publishedSnapshot = parsePublishedAlgorithmSnapshots(experiment.publishedAlgorithms)
    .find((snapshot) => publishedAlgorithmArmId(snapshot.publicationId) === algorithmId);
  let ranked: Awaited<ReturnType<typeof rankExperimentWithPython>>;
  try {
    ranked = await rankExperimentWithPython({
      // The recommender scopes its dataset cache by the owner (C-3).
      tenantId: experiment.ownerId,
      experimentId: experiment.id,
      participantId: context.participantId,
      algorithmId,
      ...(selection.sourceVideoId ? { sourceVideoId: selection.sourceVideoId } : {}),
      limit,
      preFilterMethods: parseStoredMethods(experiment.preFilterMethods, PYTHON_PRE_FILTER_METHODS),
      postFilterMethods: parseStoredMethods(experiment.postFilterMethods, PYTHON_POST_FILTER_METHODS),
      customAlgorithm: publishedSnapshot
        ? { name: algorithmId, source: publishedSnapshot.source }
        : algorithmId === experiment.customAlgorithmName.trim()
          && experiment.customAlgorithmCode.trim()
          ? { name: experiment.customAlgorithmName.trim(), source: experiment.customAlgorithmCode }
          : null,
      customPreFilter: experiment.customPreFilterName.trim() && experiment.customPreFilterCode.trim()
        ? { name: experiment.customPreFilterName.trim(), source: experiment.customPreFilterCode }
        : null,
      customPostFilter: experiment.customPostFilterName.trim() && experiment.customPostFilterCode.trim()
        ? { name: experiment.customPostFilterName.trim(), source: experiment.customPostFilterCode }
        : null,
      candidates,
    }, {
      datasetKey: importedDatasetKey(experiment),
      own,
      loadDataset: () => importedInteractionWindow(experiment),
    });
  } catch (error) {
    // The recommender's own global concurrency guard (503 RECOMMENDER_BUSY)
    // is a capacity condition, not an outage.
    const busy = isRecommenderBusyError(error);
    logger.warn({ err: error, experimentId: experiment.id }, busy
      ? 'Python recommender busy; dataset order used'
      : 'Python experiment ranking failed');
    await record({
      outcome: 'fallback',
      reason: busy ? 'capacity' : 'unavailable',
      warnings: [error instanceof Error ? error.message : 'Python ranking failed'],
      candidateCount,
      returnedCount: fallbackItems.length,
    });
    return respond(fallbackItems, true, [busy
      ? 'Python ranking is busy; the dataset order was used.'
      : 'Python ranking was unavailable; the dataset order was used.']);
  } finally {
    release();
  }

  const items = sanitizePythonRanking(ranked.items, new Set(candidateIds), limit);
  if (ranked.items.length > 0 && items.length === 0) {
    logger.warn({ experimentId: experiment.id }, 'Python ranking returned no eligible candidate IDs');
    await record({
      outcome: 'fallback',
      reason: 'unusable_result',
      warnings: ranked.warnings,
      candidateCount,
      returnedCount: fallbackItems.length,
    });
    return respond(fallbackItems, true, ['Python ranking returned an unusable result; the dataset order was used.']);
  }
  const removedCount = ranked.items.length - items.length;
  await record({
    outcome: 'python',
    reason: pythonOutcomeReason(ranked.warnings),
    warnings: ranked.warnings,
    candidateCount,
    returnedCount: items.length,
  });
  return respond(items, false, [
    ...(ranked.warnings?.length ? ['One or more Python ranking steps used a safe fallback.'] : []),
    ...(removedCount > 0 ? ['Unrecognized or duplicate recommendation IDs were removed.'] : []),
  ]);
}
