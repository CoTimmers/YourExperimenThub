import type { FastifyInstance } from 'fastify';
import { requireResearcher } from '../../lib/authz.js';
import { conflict, notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { assertComputeBudget, recordComputeUsage } from './compute-usage.js';
import {
  ENVIRONMENT_IMAGE_MISSING_MESSAGE,
  executorRouteError,
  markEnvironmentImageMissing,
  markEnvironmentUsed,
  assertExecutorRuntimeAcceptable,
  requirePythonProjects,
} from './environments.js';
import {
  ExecutorClientError,
  validateExecutorProject,
  type ExecutorDataset,
  type ExecutorRankRequest,
} from './executor-client.js';
import { DEFAULT_ENVIRONMENT_BASE_ID, PROJECT_LIMITS } from './project-files.js';
import type { PythonExperimentCandidate, PythonExperimentInteraction } from './python-filter-client.js';
import { pythonValidationLimit } from './helpers.js';
import { ValidateProjectSchema } from './schemas.js';
import { toPythonExperimentInteraction } from './serializers.js';
import { toPythonCandidate } from './shared.js';

// `POST /research/projects/validate` (contract P5): runs a project once in a
// fresh sandbox against a sample dataset and returns the executor's verdict.

/** Sample size when validating against an owned experiment's videos. */
export const VALIDATION_SAMPLE_VIDEOS = 50;
export const VALIDATION_SAMPLE_CANDIDATES = 20;
export const VALIDATION_SAMPLE_INTERACTIONS = 500;
export const VALIDATION_SAMPLE_LIMIT = 10;
const VALIDATION_PARTICIPANT_ID = 'validation-participant';

export interface ValidationSample {
  source: 'experiment' | 'builtin';
  dataset: ExecutorDataset;
  request: ExecutorRankRequest;
}

function sampleRequest(
  algorithmId: string,
  candidates: PythonExperimentCandidate[],
  interactions: PythonExperimentInteraction[],
): ExecutorRankRequest {
  const selected = candidates.slice(0, VALIDATION_SAMPLE_CANDIDATES).map((candidate, index) => ({ ...candidate, position: index + 1 }));
  return {
    participantId: VALIDATION_PARTICIPANT_ID,
    algorithmId,
    limit: Math.max(1, Math.min(VALIDATION_SAMPLE_LIMIT, selected.length)),
    candidates: selected,
    interactions,
  };
}

/** A small, deterministic catalogue for projects validated outside an experiment. */
export function builtInValidationSample(): ValidationSample {
  const topics: Array<[string, string, string]> = [
    ['Why the sky is blue', 'science|physics|light', 'Curious Minds'],
    ['Baking sourdough at home', 'cooking|baking|bread', 'Home Kitchen'],
    ['A history of the bicycle', 'history|transport|cycling', 'Past Forward'],
    ['Intro to linear regression', 'science|statistics|machine-learning', 'Data Basics'],
    ['Street food in Bangkok', 'travel|food|asia', 'Wander Bites'],
    ['How vaccines train the immune system', 'science|health|biology', 'Curious Minds'],
    ['Restoring a vintage radio', 'diy|electronics|restoration', 'Workbench'],
    ['The mathematics of juggling', 'science|mathematics|fun', 'Data Basics'],
  ];
  const videos = topics.map(([title, tags, channel], index) => toPythonCandidate({
    videoId: `sample-video-${index + 1}`,
    title,
    description: `${title}. A short explainer from ${channel}.`,
    tags,
    publishedAt: new Date(Date.UTC(2025, index % 12, 1 + index)).toISOString(),
    viewCount: String(1_000 * (index + 3) * ((index % 3) + 1)),
    likeCount: String(40 * (index + 2)),
    commentCount: String(5 * (index + 1)),
  }, index + 1, channel));
  const interactions: PythonExperimentInteraction[] = [
    ['sample-user-1', 'sample-video-1', 'rating', '5'],
    ['sample-user-1', 'sample-video-4', 'rating', '4'],
    ['sample-user-1', 'sample-video-6', 'rating', '5'],
    ['sample-user-1', 'sample-video-2', 'rating', '2'],
    ['sample-user-2', 'sample-video-2', 'rating', '5'],
    ['sample-user-2', 'sample-video-5', 'rating', '4'],
    ['sample-user-2', 'sample-video-1', 'rating', '1'],
    ['sample-user-3', 'sample-video-3', 'rating', '4'],
    ['sample-user-3', 'sample-video-7', 'rating', '5'],
    ['sample-user-3', 'sample-video-8', 'rating', '3'],
    [VALIDATION_PARTICIPANT_ID, 'sample-video-1', 'rating', '4'],
    [VALIDATION_PARTICIPANT_ID, 'sample-video-4', 'like_dislike', ''],
  ].map(([userId, videoId, eventType, rating], index) => ({
    userId: userId!,
    videoId: videoId!,
    eventType: eventType!,
    rating: rating!,
    liked: eventType === 'like_dislike' ? 'true' : '',
    watchTimeMs: String(30_000 + index * 5_000),
    createdAt: new Date(Date.UTC(2025, 5, 1 + index)).toISOString(),
    metadata: '',
  }));
  return {
    source: 'builtin',
    dataset: { videos, interactions },
    request: sampleRequest('project', videos, interactions),
  };
}

/** Sample drawn from an owned experiment; falls back to the built-in sample when it has no playable videos. */
export async function experimentValidationSample(experimentId: string, ownerId: string): Promise<ValidationSample> {
  const experiment = await prisma.researchExperiment.findFirst({
    where: { id: experimentId, ownerId },
    select: { id: true, customAlgorithmName: true },
  });
  if (!experiment) throw notFound('Experiment not found');
  const [videos, interactions] = await Promise.all([
    prisma.researchExperimentVideo.findMany({
      where: { experimentId, playable: true },
      orderBy: { position: 'asc' },
      take: VALIDATION_SAMPLE_VIDEOS,
    }),
    prisma.researchExperimentInteraction.findMany({
      where: { experimentId, source: 'imported' },
      orderBy: [{ createdAt: 'asc' }, { interactionId: 'asc' }],
      take: VALIDATION_SAMPLE_INTERACTIONS,
    }),
  ]);
  if (videos.length === 0) return builtInValidationSample();
  const candidates = videos.map((video, index) => toPythonCandidate(video, index + 1, video.channelTitle || video.source));
  const rows = interactions.map(toPythonExperimentInteraction);
  return {
    source: 'experiment',
    dataset: { videos: candidates, interactions: rows },
    request: sampleRequest(experiment.customAlgorithmName.trim() || 'project', candidates, rows),
  };
}

/** `file:line (in function)` — how the builder shows where a project failed. */
function formatProjectLocation(location: { file: string; line?: number | null; function?: string | null }): string {
  const line = typeof location.line === 'number' ? `:${location.line}` : '';
  const fn = location.function ? ` (in ${location.function})` : '';
  return `${location.file}${line}${fn}`.slice(0, 500);
}

export default async function projectRoutes(app: FastifyInstance) {
  app.post(
    '/research/projects/validate',
    { ...pythonValidationLimit, preHandler: [app.authenticate], bodyLimit: 3 * 1024 * 1024 },
    async (req) => {
      requireResearcher(req);
      requirePythonProjects();
      await assertExecutorRuntimeAcceptable();
      const ownerId = req.user!.id;
      const body = ValidateProjectSchema.parse(req.body);

      let target: { imageTag: string | null; baseId: string; environmentId: string } = {
        imageTag: null,
        baseId: DEFAULT_ENVIRONMENT_BASE_ID,
        environmentId: '',
      };
      if (body.environmentId) {
        const environment = await prisma.researchEnvironment.findFirst({
          where: { id: body.environmentId, ownerId },
          select: { id: true, status: true, imageTag: true, baseId: true, name: true },
        });
        if (!environment) throw notFound('Environment not found');
        if (environment.status !== 'ready' || !environment.imageTag) {
          throw conflict(`The environment "${environment.name}" is not ready yet (status: ${environment.status}).`);
        }
        target = { imageTag: environment.imageTag, baseId: environment.baseId, environmentId: environment.id };
      }
      await assertComputeBudget(ownerId);
      const sample = body.experimentId
        ? await experimentValidationSample(body.experimentId, ownerId)
        : builtInValidationSample();

      let result;
      try {
        result = await validateExecutorProject({
          tenantId: ownerId,
          imageTag: target.imageTag,
          baseId: target.baseId,
          files: body.files,
          dataset: sample.dataset,
          request: sample.request,
        });
      } catch (error) {
        if (error instanceof ExecutorClientError && error.code === 'IMAGE_NOT_FOUND' && target.imageTag) {
          await markEnvironmentImageMissing(target.imageTag);
          throw conflict(ENVIRONMENT_IMAGE_MISSING_MESSAGE);
        }
        throw executorRouteError(error, 'Project validation');
      }
      // Charged to the daily budget: the sandbox's CPU time, or wall time when
      // the executor reports none.
      void recordComputeUsage(ownerId, result.cpuMs > 0 ? result.cpuMs : result.durationMs, app.log);
      if (target.environmentId) markEnvironmentUsed(target.environmentId);

      return {
        valid: result.valid,
        ...(result.stage ? { stage: result.stage } : {}),
        ...(result.error ? { error: result.error } : {}),
        ...(result.traceback ? { traceback: result.traceback } : {}),
        ...(result.location ? { location: formatProjectLocation(result.location) } : {}),
        ...(result.ranking ? { ranking: result.ranking } : {}),
        output: result.output.length > PROJECT_LIMITS.outputMaxBytes
          ? `${result.output.slice(0, PROJECT_LIMITS.outputMaxBytes)}\n[output truncated]`
          : result.output,
        durationMs: result.durationMs,
        cpuMs: result.cpuMs,
        sample: {
          source: sample.source,
          videos: sample.dataset.videos.length,
          candidates: sample.request.candidates.length,
          interactions: sample.dataset.interactions.length,
        },
      };
    },
  );
}
