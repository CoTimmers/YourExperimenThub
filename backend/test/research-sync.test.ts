import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, experimentDatabase, experimentDraft, putExperiment } from './helpers/research.js';

describe('research experiment sync routes', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let other: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    other = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('creates an experiment, returns syncVersion, and rejects stale saves with 409', async () => {
    const { draft } = await createExperiment(app, owner);
    expect(draft.syncVersion).toBe(1);

    const stored = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: owner.headers,
    });
    expect(stored.statusCode).toBe(200);
    expect(stored.json().experiment).toMatchObject({ id: draft.id, syncVersion: 1, researcherId: owner.id });

    const stale = await putExperiment(app, owner, { ...draft, syncVersion: 0 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('CONFLICT');

    const fresh = await putExperiment(app, owner, { ...draft, syncVersion: 1, name: 'Renamed' });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.json()).toEqual({ syncVersion: 2 });
  });

  it('answers 404 (not 403) when another researcher targets a foreign experiment id', async () => {
    const { draft } = await createExperiment(app, owner);

    const put = await putExperiment(app, other, { ...draft, syncVersion: 1 });
    expect(put.statusCode).toBe(404);
    expect(put.json().error.code).toBe('NOT_FOUND');

    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: other.headers,
    });
    expect(get.statusCode).toBe(404);

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/research/experiments/${draft.id}`,
      headers: other.headers,
      payload: { status: 'published' },
    });
    expect(patch.statusCode).toBe(404);

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/research/experiments/${draft.id}`,
      headers: other.headers,
    });
    expect(del.statusCode).toBe(404);
  });

  it('rejects oversized import blobs and more than 500 total persona runs at save time', async () => {
    const draft = experimentDraft({ videoIds: 'x'.repeat(1_000_001) });
    const tooLarge = await putExperiment(app, owner, draft);
    expect(tooLarge.statusCode).toBe(400);
    expect(tooLarge.json().error.message).toMatch(/videoIds/);

    const personas = Array.from({ length: 6 }, (_, index) => ({
      id: `persona-${index}`,
      name: `Persona ${index}`,
      description: 'Curious viewer',
      runCount: 100,
    }));
    const tooManyRuns = await putExperiment(app, owner, experimentDraft({ participantMode: 'synthetic', syntheticPersonas: personas }));
    expect(tooManyRuns.statusCode).toBe(400);
    expect(tooManyRuns.json().error.message).toMatch(/at most 500 total persona runs/);
  });

  it('distinguishes CODE_TAKEN and EXPERIMENT_LOCKED from a syncVersion CONFLICT (C11)', async () => {
    const { draft: first } = await createExperiment(app, owner);
    const second = experimentDraft({ code: first.code });
    const taken = await putExperiment(app, owner, second);
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error.code).toBe('CODE_TAKEN');

    const { draft: collecting } = await createExperiment(app, owner, { status: 'published' });
    const { prisma } = await import('../src/lib/prisma.js');
    await prisma.researchExperimentInteraction.create({
      data: {
        experimentId: collecting.id,
        interactionId: 'runtime-1',
        participantId: 'p-1',
        videoId: '',
        eventType: 'rating',
        rating: '4',
        liked: '',
        watchTimeMs: '',
        algorithmId: 'popularity',
        rank: '',
        recommendationSetId: '',
        recommendedVideoIds: '',
        recommendationLatencyMs: '',
        textFeedback: '',
        createdAt: new Date().toISOString(),
        source: 'runtime',
        metadata: '',
      },
    });
    const locked = await putExperiment(app, owner, { ...collecting, syncVersion: 1, name: 'Renamed' });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error.code).toBe('EXPERIMENT_LOCKED');

    const stale = await putExperiment(app, owner, { ...first, syncVersion: 0 });
    expect(stale.json().error.code).toBe('CONFLICT');
  });

  it('never accepts run state from a client and exposes rankingEvents to the owner', async () => {
    const draft = experimentDraft({
      syntheticRunStatus: 'running',
      syntheticRunTotal: 12,
    });
    expect((await putExperiment(app, owner, draft)).statusCode).toBe(200);
    const stored = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: owner.headers,
    });
    expect(stored.json().experiment).toMatchObject({
      syntheticRunStatus: 'idle',
      syntheticRunTotal: 0,
    });
    expect(stored.json().database.rankingEvents).toEqual([]);
  });

  it('paginates GET /research/experiments/mine with an opaque cursor', async () => {
    const lister = await createTestUser({ accountType: 'researcher' });
    const created: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const { draft } = await createExperiment(app, lister);
      created.push(draft.id);
    }

    const first = await app.inject({
      method: 'GET',
      url: '/api/v1/research/experiments/mine?limit=2',
      headers: lister.headers,
    });
    expect(first.statusCode).toBe(200);
    const firstPage = first.json() as { items: Array<{ id: string; syncVersion: number }>; nextCursor: string | null };
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    expect(firstPage.items.every((item) => item.syncVersion === 1)).toBe(true);

    const second = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/mine?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
      headers: lister.headers,
    });
    expect(second.statusCode).toBe(200);
    const secondPage = second.json() as { items: Array<{ id: string }>; nextCursor: string | null };
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.nextCursor).toBeNull();

    const seen = [...firstPage.items, ...secondPage.items].map((item) => item.id).sort();
    expect(seen).toEqual([...created].sort());

    const badCursor = await app.inject({
      method: 'GET',
      url: '/api/v1/research/experiments/mine?cursor=not-a-cursor',
      headers: lister.headers,
    });
    expect(badCursor.statusCode).toBe(400);
  });

  it('bumps syncVersion on PATCH and keeps run state server-owned on PUT', async () => {
    const { draft } = await createExperiment(app, owner);
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/research/experiments/${draft.id}`,
      headers: owner.headers,
      payload: { status: 'published' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().experiment).toMatchObject({ status: 'published', syncVersion: 2 });

    const tampered = await putExperiment(
      app,
      owner,
      { ...draft, status: 'published', syncVersion: 2, syntheticRunStatus: 'completed', syntheticRunTotal: 99 },
      experimentDatabase({ ...draft, status: 'published' }),
    );
    expect(tampered.statusCode).toBe(200);
    const stored = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: owner.headers,
    });
    expect(stored.json().experiment).toMatchObject({ syntheticRunStatus: 'idle', syntheticRunTotal: 0, syncVersion: 3 });
  });
});
