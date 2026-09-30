import type { FastifyBaseLogger } from 'fastify';
import { config } from '../../config.js';
import { prisma } from '../../lib/prisma.js';
import { recordComputeUsage } from './compute-usage.js';
import { dataVersionTag } from './data-version.js';
import {
  ENVIRONMENT_IMAGE_MISSING_MESSAGE,
  INSECURE_EXECUTOR_MESSAGE,
  executorRuntimeBlocked,
  markEnvironmentImageMissing,
  markEnvironmentUsed,
} from './environments.js';
import {
  ExecutorClientError,
  executorConfigured,
  executorErrorLogFields,
  rankWithExecutor,
  type ExecutorDataset,
  type ExecutorRankRequest,
  type ExecutorRankResult,
} from './executor-client.js';
import { DEFAULT_ENVIRONMENT_BASE_ID, projectHash } from './project-files.js';
import { MAX_EXPERIMENT_RANK_INTERACTIONS, type PythonRankedItem } from './python-filter-client.js';
import { toPythonExperimentInteraction } from './serializers.js';
import { toPythonCandidate } from './shared.js';

// Ranking through the sandbox executor for project arms (contract P5). Shared
// by the participant rank route and the synthetic runner: the first attempt
// relies on a warm sandbox; `409 SANDBOX_COLD` triggers one resend carrying the
// project files and the experiment dataset.

/** Dataset rows sent to a cold sandbox: every playable video (bounded) and the imported interactions. */
export const MAX_PROJECT_DATASET_VIDEOS = 5_000;
/** Dataset descriptions are shortened so a large catalogue stays under the executor's body limit. */
const DATASET_DESCRIPTION_MAX_LENGTH = 2_000;
/** Interaction metadata is shortened for the same reason. */
const DATASET_METADATA_MAX_LENGTH = 2_000;
/** Serialized dataset budget, well under the executor's 32 MiB request limit. */
const DATASET_MAX_BYTES = 24 * 1024 * 1024;
/**
 * A project that failed to start (load/init/fit error or an executor-side
 * timeout) is not restarted for every participant request: its sandbox key
 * falls back immediately for this long (per API replica).
 */
export const FAILED_PROJECT_BACKOFF_MS = 5 * 60 * 1000;

const failedProjectStarts = new Map<string, { until: number; outcome: Extract<ProjectRankOutcome, { kind: 'failed' }> }>();

/** Forgets remembered start failures (tests; an experiment save changes the key anyway). */
export function resetFailedProjectStarts(): void {
  failedProjectStarts.clear();
}

/**
 * The executor's `datasetVersion` of a project arm: the experiment's data
 * version tag (`<dataEpoch>:<syncVersion>`, see data-version.ts). Its sandbox
 * key also holds the tenant and the experiment id, so a recreated experiment
 * id never reuses a sandbox fitted on the previous incarnation's data.
 */
export function projectDatasetVersion(target: Pick<ProjectRankTarget, 'dataEpoch' | 'syncVersion'>): string {
  return dataVersionTag(target);
}

export type ProjectRankFailureReason = 'unavailable' | 'capacity' | 'project_error';

export type ProjectRankOutcome =
  | {
      kind: 'ranked';
      /** Sorted by score (desc, ties keep candidate order), eligible ids only, truncated to `limit`. */
      items: PythonRankedItem[];
      /** Entries in the project's mapping before eligibility filtering (0 = the project excluded everything). */
      returnedByProject: number;
      warm: boolean;
      fitMs: number;
      cpuMs: number;
      durationMs: number;
    }
  | {
      kind: 'failed';
      reason: ProjectRankFailureReason;
      /** Owner-only diagnostic (bounded); never shown to participants. */
      detail: string;
      /** True for `503 EXECUTOR_BUSY` (retryable after `retryAfterMs`). */
      busy: boolean;
      retryAfterMs?: number;
      stage?: string;
    };

export interface ProjectRankTarget {
  experimentId: string;
  ownerId: string;
  dataEpoch: string;
  syncVersion: number;
  files: Record<string, string>;
  environmentId: string;
}

export interface ProjectRankOptions {
  warmTimeoutMs?: number;
  coldTimeoutMs?: number;
  /**
   * Charge the executor's cpuMs for warm calls too (synthetic runs). Sandbox
   * starts (load + init + fit), successful or not, are always charged.
   */
  chargeCpu?: boolean;
  logger?: FastifyBaseLogger;
}

export type ResolvedProjectEnvironment =
  | { ok: true; imageTag: string | null; baseId: string; environmentId: string }
  | { ok: false; detail: string };

/** The environment a project arm runs in; '' means the shared base image. */
export async function resolveProjectEnvironment(environmentId: string, ownerId: string): Promise<ResolvedProjectEnvironment> {
  if (!environmentId) return { ok: true, imageTag: null, baseId: DEFAULT_ENVIRONMENT_BASE_ID, environmentId: '' };
  const row = await prisma.researchEnvironment.findFirst({
    where: { id: environmentId, ownerId },
    select: { id: true, status: true, imageTag: true, baseId: true },
  });
  if (!row) return { ok: false, detail: `Environment ${environmentId} does not exist (it may have been deleted)` };
  if (row.status !== 'ready' || !row.imageTag) return { ok: false, detail: `Environment ${environmentId} is not ready (status: ${row.status})` };
  return { ok: true, imageTag: row.imageTag, baseId: row.baseId, environmentId: row.id };
}

/** Loads the sandbox dataset: playable videos in position order plus imported interactions (bounded). */
export async function loadProjectDataset(experimentId: string): Promise<ExecutorDataset> {
  const [videos, interactions] = await Promise.all([
    prisma.researchExperimentVideo.findMany({
      where: { experimentId, playable: true },
      orderBy: { position: 'asc' },
      take: MAX_PROJECT_DATASET_VIDEOS,
    }),
    prisma.researchExperimentInteraction.findMany({
      where: { experimentId, source: 'imported' },
      orderBy: [{ createdAt: 'asc' }, { interactionId: 'asc' }],
      take: MAX_EXPERIMENT_RANK_INTERACTIONS,
    }),
  ]);
  return {
    videos: videos.map((video, index) => {
      const candidate = toPythonCandidate(video, index + 1, video.channelTitle || video.source);
      return { ...candidate, description: candidate.description.slice(0, DATASET_DESCRIPTION_MAX_LENGTH) };
    }),
    interactions: interactions.map((interaction) => {
      const row = toPythonExperimentInteraction(interaction);
      return { ...row, metadata: row.metadata.slice(0, DATASET_METADATA_MAX_LENGTH) };
    }),
  };
}

/** Drops the oldest interactions until the serialized dataset fits the request budget. */
export function boundDatasetBytes(dataset: ExecutorDataset, maxBytes = DATASET_MAX_BYTES): ExecutorDataset {
  let interactions = dataset.interactions;
  const size = () => Buffer.byteLength(JSON.stringify({ videos: dataset.videos, interactions }), 'utf8');
  let bytes = size();
  while (bytes > maxBytes && interactions.length > 0) {
    // Remove a proportional slice (at least one row) per pass.
    const drop = Math.max(1, Math.ceil(interactions.length * (1 - maxBytes / bytes)));
    interactions = interactions.slice(drop);
    bytes = size();
  }
  return interactions === dataset.interactions ? dataset : { videos: dataset.videos, interactions };
}

function sortRanking(ranking: ExecutorRankResult['ranking'], eligible: ReadonlySet<string>, limit: number): PythonRankedItem[] {
  const seen = new Set<string>();
  const ordered = ranking
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => {
      if (!eligible.has(entry.videoId) || seen.has(entry.videoId)) return false;
      seen.add(entry.videoId);
      return true;
    })
    .sort((left, right) => right.entry.score - left.entry.score || left.index - right.index)
    .slice(0, limit);
  return ordered.map(({ entry }) => ({ videoId: entry.videoId, score: entry.score }));
}

function failure(error: ExecutorClientError): ProjectRankOutcome {
  if (error.kind === 'project-error') {
    return {
      kind: 'failed',
      reason: 'project_error',
      detail: `${error.stage ? `[${error.stage}] ` : ''}${error.message}`.slice(0, 500),
      busy: false,
      ...(error.stage ? { stage: error.stage } : {}),
    };
  }
  if (error.kind === 'busy') {
    return { kind: 'failed', reason: 'capacity', detail: error.message, busy: true, ...(error.retryAfterMs ? { retryAfterMs: error.retryAfterMs } : {}) };
  }
  return { kind: 'failed', reason: 'unavailable', detail: error.message, busy: false };
}

/**
 * Ranks `request.candidates` with the experiment's project. Never throws for
 * executor conditions: the outcome carries the ranking or the fallback reason.
 */
export async function rankProjectArm(
  target: ProjectRankTarget,
  request: ExecutorRankRequest,
  options: ProjectRankOptions = {},
): Promise<ProjectRankOutcome> {
  if (!executorConfigured()) {
    return { kind: 'failed', reason: 'unavailable', detail: 'Python projects are not enabled on this server', busy: false };
  }
  if (await executorRuntimeBlocked()) {
    return { kind: 'failed', reason: 'unavailable', detail: INSECURE_EXECUTOR_MESSAGE, busy: false };
  }
  const environment = await resolveProjectEnvironment(target.environmentId, target.ownerId);
  if (!environment.ok) return { kind: 'failed', reason: 'unavailable', detail: environment.detail, busy: false };

  const base = {
    tenantId: target.ownerId,
    experimentId: target.experimentId,
    projectHash: projectHash(target.files),
    imageTag: environment.imageTag,
    baseId: environment.baseId,
    datasetVersion: projectDatasetVersion(target),
    request,
  };
  const startKey = `${base.experimentId}:${base.projectHash}:${base.imageTag ?? 'base'}:${base.datasetVersion}`;
  const remembered = failedProjectStarts.get(startKey);
  if (remembered && remembered.until > Date.now()) return remembered.outcome;
  if (remembered) failedProjectStarts.delete(startKey);

  let result: ExecutorRankResult;
  let coldStartedAt: number | null = null;
  try {
    try {
      result = await rankWithExecutor(base, { timeoutMs: options.warmTimeoutMs ?? config.EXECUTOR_TIMEOUT_MS });
    } catch (error) {
      if (!(error instanceof ExecutorClientError) || error.kind !== 'sandbox-cold') throw error;
      const dataset = boundDatasetBytes(await loadProjectDataset(target.experimentId));
      coldStartedAt = Date.now();
      result = await rankWithExecutor(
        { ...base, files: target.files, dataset },
        { timeoutMs: options.coldTimeoutMs ?? config.EXECUTOR_COLD_RANK_TIMEOUT_MS },
      );
    }
  } catch (error) {
    if (coldStartedAt !== null) {
      // A failed or abandoned sandbox start still used the researcher's
      // compute: charge its wall time (an upper bound of CPU time at 1 CPU).
      void recordComputeUsage(target.ownerId, Date.now() - coldStartedAt, options.logger);
    }
    if (error instanceof ExecutorClientError) {
      options.logger?.warn({ ...error.logFields(), experimentId: target.experimentId }, 'project ranking failed');
      if (error.code === 'IMAGE_NOT_FOUND' && environment.imageTag) {
        await markEnvironmentImageMissing(environment.imageTag).catch(() => undefined);
        return { kind: 'failed', reason: 'unavailable', detail: ENVIRONMENT_IMAGE_MISSING_MESSAGE, busy: false };
      }
      const outcome = failure(error);
      // Remember start failures that would repeat on every request: researcher
      // code failing before `rank`, or the executor killing a start on its own
      // timeout. A client-side timeout is not remembered — the executor keeps
      // warming the sandbox, so the next request may find it ready.
      const startFailed = error.kind === 'project-error' && ['load', 'init', 'fit'].includes(error.stage ?? '');
      const executorTimeout = error.kind === 'timeout' && error.status === 504;
      if (coldStartedAt !== null && (startFailed || executorTimeout)) {
        if (outcome.kind === 'failed') failedProjectStarts.set(startKey, { until: Date.now() + FAILED_PROJECT_BACKOFF_MS, outcome });
      }
      return outcome;
    }
    options.logger?.warn({ ...executorErrorLogFields(error), experimentId: target.experimentId }, 'project ranking failed');
    return { kind: 'failed', reason: 'unavailable', detail: error instanceof Error ? error.message.slice(0, 500) : 'Project ranking failed', busy: false };
  }

  if (environment.environmentId) markEnvironmentUsed(environment.environmentId);
  const fitMs = result.fitMs ?? 0;
  // A cold call's cpuMs already covers load + init + fit + rank; warm calls are
  // charged only for synthetic runs.
  const chargedMs = options.chargeCpu || !result.warm ? Math.max(result.cpuMs, fitMs) : 0;
  if (chargedMs > 0) void recordComputeUsage(target.ownerId, chargedMs, options.logger);

  const eligible = new Set(request.candidates.map((candidate) => candidate.videoId));
  return {
    kind: 'ranked',
    items: sortRanking(result.ranking, eligible, request.limit),
    returnedByProject: result.ranking.length,
    warm: result.warm,
    fitMs,
    cpuMs: result.cpuMs,
    durationMs: result.durationMs,
  };
}
