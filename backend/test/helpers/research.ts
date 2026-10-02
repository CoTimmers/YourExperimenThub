import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DatasetMode, VideoFormat } from '../../src/modules/research/schemas.js';
import type { TestUser } from './integration.js';

// Builders for the research routes' payloads. Every value is the minimum the
// backend Zod schemas accept; tests override what they exercise.

/** The `experiment` of `PUT …/database` (strict: writable fields only, API-CONTRACT.md "Saving a study"). */
export type ExperimentDraft = Record<string, unknown> & {
  id: string;
  code: string;
  name: string;
  status: string;
  datasetMode: DatasetMode;
  videoFormat: VideoFormat;
  syncVersion: number;
};

export function experimentDraft(overrides: Record<string, unknown> = {}): ExperimentDraft {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
  return {
    id: `exp-${suffix.toLowerCase()}`,
    code: `STUDY${suffix}`,
    name: `Study ${suffix}`,
    status: 'draft',
    // A study over the platform's own videos (the web app's "existing dataset").
    datasetMode: 'existing',
    videoFormat: 'long',
    algorithms: ['popularity'],
    feedbackTypes: ['rating'],
    interactionDepth: 1,
    syncVersion: 0,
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

type Row = Record<string, unknown>;
const without = (row: unknown, keys: readonly string[]): Row =>
  Object.fromEntries(Object.entries(row as Row).filter(([key]) => !keys.includes(key)));

/** A video as `database.videos[]` of a save (no experimentId). */
export function syncVideo(row: unknown): Row {
  return without(row, ['experimentId']);
}
/** An imported participant as `database.users[]` of a save (source, contact flag and experimentId are the server's). */
export function syncUser(row: unknown): Row {
  return without(row, ['experimentId', 'source', 'contactAgain', 'externalId']);
}
/** An imported interaction as `database.interactions[]` of a save (imported rows carry their own `createdAt`). */
export function syncInteraction(row: unknown): Row {
  const synced = without(row, ['experimentId', 'source']);
  return { createdAt: '2000-01-01T00:00:00.000Z', ...synced };
}

/**
 * The `database` of a save: the researcher imports only (videos, imported
 * participants and interactions), in the save's row shapes. Arm and
 * questionnaire rows are derived by the server from the draft. A table left
 * `undefined` is omitted (an existing experiment keeps its stored rows).
 */
export function experimentDatabase(
  _draft: ExperimentDraft,
  tables: { videos?: unknown[]; users?: unknown[]; interactions?: unknown[] } = {},
) {
  return {
    videos: (tables.videos ?? []).map(syncVideo),
    users: (tables.users ?? []).map(syncUser),
    interactions: (tables.interactions ?? []).map(syncInteraction),
  };
}

/**
 * `PUT …/database`. `status` is only part of the save that creates the
 * experiment (syncVersion 0): a save of an existing one must not carry it
 * (400), so it is left out for `syncVersion > 0` unless `keepStatus` says
 * otherwise (tests of that refusal).
 */
export function putExperiment(
  app: FastifyInstance,
  user: TestUser,
  draft: ExperimentDraft,
  database: Record<string, unknown> = experimentDatabase(draft),
  options: { keepStatus?: boolean } = {},
) {
  const experiment = draft.syncVersion > 0 && !options.keepStatus ? without(draft, ['status']) : draft;
  return app.inject({
    method: 'PUT',
    url: `/api/v1/research/experiments/${draft.id}/database`,
    headers: user.headers,
    payload: { experiment, database },
  });
}

/**
 * Creates an experiment through the real PUT route and returns the stored
 * draft plus its sync version. The sharing flags are not part of a save
 * (PATCH only): `shareData`/`shareAlgorithm` overrides are applied with a
 * PATCH after the creation (a shared dataset must be published).
 */
export async function createExperiment(
  app: FastifyInstance,
  user: TestUser,
  overrides: Record<string, unknown> = {},
  tables: Parameters<typeof experimentDatabase>[1] = {},
): Promise<{ draft: ExperimentDraft; syncVersion: number }> {
  const { shareData, shareAlgorithm, ...draftOverrides } = overrides;
  const draft = experimentDraft(draftOverrides);
  const response = await putExperiment(app, user, draft, experimentDatabase(draft, tables));
  if (response.statusCode !== 200) {
    throw new Error(`createExperiment failed: ${response.statusCode} ${response.body}`);
  }
  let { syncVersion } = response.json() as { syncVersion: number };
  if (shareData !== undefined || shareAlgorithm !== undefined) {
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/research/experiments/${draft.id}`,
      headers: user.headers,
      payload: {
        ...(shareData !== undefined ? { shareData } : {}),
        ...(shareAlgorithm !== undefined ? { shareAlgorithm } : {}),
      },
    });
    if (patch.statusCode !== 200) throw new Error(`createExperiment sharing failed: ${patch.statusCode} ${patch.body}`);
    syncVersion = (patch.json() as { experiment: { syncVersion: number } }).experiment.syncVersion;
  }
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

/** `user` of interaction and questionnaire submissions: the study and the assigned participant id only. */
export function participantRef(experimentId: string, participantId: string) {
  return { experimentId, userId: participantId };
}

/** An imported participant row (`database.users[]` once passed through `syncUser`). */
export function participantUserRow(experimentId: string, participantId: string, overrides: Record<string, unknown> = {}) {
  return {
    experimentId,
    userId: participantId,
    source: 'imported',
    profile: '',
    contactAgain: false,
    algorithmId: '',
    assignmentSource: 'unassigned',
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
