import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { TestUser } from './integration.js';

// Builders for the research routes' payloads. Every value is the minimum the
// backend Zod schemas accept; tests override what they exercise.

export type ExperimentDraft = Record<string, unknown> & {
  id: string;
  code: string;
  name: string;
  status: string;
  datasetMode: string;
  videoFormat: string;
  createdAt: string;
  updatedAt: string;
  syncVersion: number;
};

export function experimentDraft(overrides: Record<string, unknown> = {}): ExperimentDraft {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
  const now = new Date().toISOString();
  return {
    id: `exp-${suffix.toLowerCase()}`,
    code: `STUDY${suffix}`,
    name: `Study ${suffix}`,
    status: 'draft',
    datasetMode: 'platform',
    videoFormat: 'long',
    algorithms: ['popularity'],
    feedbackTypes: ['rating'],
    interactionDepth: 1,
    syncVersion: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** A video row that needs no network to enrich (direct URL source). */
export function videoRow(experimentId: string, videoId: string, overrides: Record<string, unknown> = {}) {
  return {
    experimentId,
    videoId,
    source: 'directurl',
    sourceId: `https://videos.test/${videoId}.mp4`,
    title: `Video ${videoId}`,
    url: `https://videos.test/${videoId}.mp4`,
    providerUrl: '',
    thumbnailUrl: '',
    description: `${videoId} description`,
    channelTitle: `${videoId} channel`,
    publishedAt: '2025-01-01T00:00:00.000Z',
    durationSeconds: 120,
    viewCount: '100',
    likeCount: '10',
    commentCount: '2',
    tags: 'science',
    metadataJson: '',
    enrichmentStatus: 'complete',
    enrichedAt: '2025-01-02T00:00:00.000Z',
    enrichmentError: '',
    datasetName: 'Dataset',
    position: 0,
    playable: true,
    ...overrides,
  };
}

export function experimentDatabase(
  draft: ExperimentDraft,
  tables: { videos?: unknown[]; users?: unknown[]; interactions?: unknown[]; algorithms?: unknown[]; feedbackQuestions?: unknown[] } = {},
) {
  return {
    experiment: {
      id: draft.id,
      code: draft.code,
      name: draft.name,
      status: draft.status,
      datasetMode: draft.datasetMode,
      videoFormat: draft.videoFormat,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
    },
    videos: tables.videos ?? [],
    users: tables.users ?? [],
    interactions: tables.interactions ?? [],
    algorithms: tables.algorithms ?? [],
    feedbackQuestions: tables.feedbackQuestions ?? [],
  };
}

export function putExperiment(
  app: FastifyInstance,
  user: TestUser,
  draft: ExperimentDraft,
  database: ReturnType<typeof experimentDatabase> = experimentDatabase(draft),
) {
  return app.inject({
    method: 'PUT',
    url: `/api/v1/research/experiments/${draft.id}/database`,
    headers: user.headers,
    payload: { experiment: draft, database },
  });
}

/** Creates an experiment through the real PUT route and returns the stored draft plus its sync version. */
export async function createExperiment(
  app: FastifyInstance,
  user: TestUser,
  overrides: Record<string, unknown> = {},
  tables: Parameters<typeof experimentDatabase>[1] = {},
): Promise<{ draft: ExperimentDraft; syncVersion: number }> {
  const draft = experimentDraft(overrides);
  const response = await putExperiment(app, user, draft, experimentDatabase(draft, tables));
  if (response.statusCode !== 200) {
    throw new Error(`createExperiment failed: ${response.statusCode} ${response.body}`);
  }
  const { syncVersion } = response.json() as { syncVersion: number };
  return { draft: { ...draft, syncVersion }, syncVersion };
}

export async function publishExperiment(app: FastifyInstance, user: TestUser, id: string): Promise<void> {
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/v1/research/experiments/${id}`,
    headers: user.headers,
    payload: { status: 'published' },
  });
  if (response.statusCode !== 200) {
    throw new Error(`publishExperiment failed: ${response.statusCode} ${response.body}`);
  }
}

export function participantUserRow(experimentId: string, participantId: string, overrides: Record<string, unknown> = {}) {
  return {
    experimentId,
    userId: participantId,
    source: 'open',
    profile: '',
    contactAgain: false,
    algorithmId: '',
    assignmentSource: '',
    joinedAt: '',
    ...overrides,
  };
}

export function interactionRow(experimentId: string, participantId: string, overrides: Record<string, unknown> = {}) {
  return {
    experimentId,
    interactionId: `int-${randomUUID()}`,
    userId: participantId,
    videoId: '',
    eventType: 'rating',
    rating: '4',
    liked: '',
    watchTimeMs: '',
    algorithmId: '',
    rank: '',
    recommendationSetId: '',
    recommendedVideoIds: '',
    recommendationLatencyMs: '',
    textFeedback: '',
    createdAt: '2000-01-01T00:00:00.000Z',
    source: 'runtime',
    metadata: '',
    ...overrides,
  };
}

/** A Response-like double accepted by the bounded external-response readers under NODE_ENV=test. */
export function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

export async function waitFor(
  predicate: () => Promise<boolean>,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const intervalMs = options.intervalMs ?? 50;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs} ms`);
}
