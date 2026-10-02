import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment } from './helpers/research.js';

// GET /research/experiments/:id/ranking-summary: every ranking event of the
// experiment aggregated in SQL (no row cap), for the researcher dashboard.

type Summary = {
  total: number;
  firstAt: string | null;
  lastAt: string | null;
  groups: Array<{
    algorithmId: string;
    source: string;
    outcome: string;
    reason: string;
    count: number;
    withWarnings: number;
    latencyMsTotal: number;
  }>;
  topWarnings: Array<{ message: string; count: number }>;
};

describe('owner ranking summary', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    ({ prisma } = await import('../src/lib/prisma.js'));
  });

  afterAll(async () => {
    await app.close();
  });

  const summary = (id: string, user: TestUser = owner) =>
    app.inject({ method: 'GET', url: `/api/v1/research/experiments/${id}/ranking-summary`, headers: user.headers });

  let sequence = 0;
  function event(experimentId: string, overrides: {
    algorithmId: string;
    outcome: 'python' | 'fallback';
    reason?: 'none' | 'unavailable' | 'unusable_result' | 'capacity' | 'stage_errors' | 'project_error' | 'no_candidates';
    source?: 'participant' | 'synthetic';
    warnings?: string[];
    latencyMs?: number;
    createdAt: string;
  }) {
    sequence += 1;
    return {
      id: `rank-summary-${sequence}`,
      experimentId,
      participantId: `p-${sequence % 3}`,
      algorithmId: overrides.algorithmId,
      outcome: overrides.outcome,
      reason: overrides.reason ?? 'none',
      warnings: overrides.warnings ?? [],
      candidateCount: 10,
      returnedCount: 5,
      latencyMs: overrides.latencyMs ?? 100,
      source: overrides.source ?? 'participant',
      slateId: '',
      createdAt: new Date(overrides.createdAt),
    };
  }

  it('aggregates every event per arm, source, outcome and reason, with warnings and the time range', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published', algorithms: ['popularity', 'recency'] });
    const rows = [
      event(draft.id, { algorithmId: 'popularity', outcome: 'python', latencyMs: 40, createdAt: '2026-03-01T10:00:00.000Z' }),
      event(draft.id, { algorithmId: 'popularity', outcome: 'python', latencyMs: 60, warnings: ['Dropped candidate ids: 1 not in the experiment, 0 not playable, 0 duplicates.'], createdAt: '2026-03-02T10:00:00.000Z' }),
      event(draft.id, { algorithmId: 'popularity', outcome: 'python', reason: 'stage_errors', latencyMs: 80, warnings: ['Custom post-filter "x" failed for 2 candidate(s); those candidates were kept.', '  '], createdAt: '2026-03-03T10:00:00.000Z' }),
      event(draft.id, { algorithmId: 'popularity', outcome: 'fallback', reason: 'unavailable', latencyMs: 5, warnings: ['Python ranking was unavailable'], createdAt: '2026-03-04T10:00:00.000Z' }),
      event(draft.id, { algorithmId: 'recency', outcome: 'fallback', reason: 'unavailable', latencyMs: 7, warnings: ['Python ranking was unavailable'], createdAt: '2026-02-28T09:00:00.000Z' }),
      event(draft.id, { algorithmId: 'recency', outcome: 'fallback', reason: 'no_candidates', latencyMs: 1, warnings: ['Python ranking was unavailable', 'Candidates: every playable video not completed yet (3 completed, 0 platform video(s) no longer available).'], createdAt: '2026-03-05T12:30:00.000Z' }),
      event(draft.id, { algorithmId: 'recency', outcome: 'python', source: 'synthetic', latencyMs: 300, createdAt: '2026-03-01T11:00:00.000Z' }),
      event(draft.id, { algorithmId: 'recency', outcome: 'python', source: 'synthetic', latencyMs: 200, createdAt: '2026-03-01T12:00:00.000Z' }),
    ];
    await prisma.researchExperimentRankingEvent.createMany({ data: rows });
    // Another experiment's events never leak in.
    const { draft: other } = await createExperiment(app, owner, { status: 'published' });
    await prisma.researchExperimentRankingEvent.createMany({
      data: [event(other.id, { algorithmId: 'popularity', outcome: 'python', warnings: ['Python ranking was unavailable'], createdAt: '2020-01-01T00:00:00.000Z' })],
    });

    const response = await summary(draft.id);
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as Summary;
    expect(body).toEqual({
      total: 8,
      firstAt: '2026-02-28T09:00:00.000Z',
      lastAt: '2026-03-05T12:30:00.000Z',
      groups: [
        { algorithmId: 'popularity', source: 'participant', outcome: 'fallback', reason: 'unavailable', count: 1, withWarnings: 1, latencyMsTotal: 5 },
        { algorithmId: 'popularity', source: 'participant', outcome: 'python', reason: '', count: 2, withWarnings: 1, latencyMsTotal: 100 },
        { algorithmId: 'popularity', source: 'participant', outcome: 'python', reason: 'stage_errors', count: 1, withWarnings: 1, latencyMsTotal: 80 },
        { algorithmId: 'recency', source: 'participant', outcome: 'fallback', reason: 'no_candidates', count: 1, withWarnings: 1, latencyMsTotal: 1 },
        { algorithmId: 'recency', source: 'participant', outcome: 'fallback', reason: 'unavailable', count: 1, withWarnings: 1, latencyMsTotal: 7 },
        { algorithmId: 'recency', source: 'synthetic', outcome: 'python', reason: '', count: 2, withWarnings: 0, latencyMsTotal: 500 },
      ],
      // Occurrences of trimmed, non-blank texts; ties by text.
      topWarnings: [
        { message: 'Python ranking was unavailable', count: 3 },
        { message: 'Candidates: every playable video not completed yet (3 completed, 0 platform video(s) no longer available).', count: 1 },
        { message: 'Custom post-filter "x" failed for 2 candidate(s); those candidates were kept.', count: 1 },
        { message: 'Dropped candidate ids: 1 not in the experiment, 0 not playable, 0 duplicates.', count: 1 },
      ],
    });

    // The counts equal what the paged raw table shows.
    const table = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/rankingEvents?limit=500`, headers: owner.headers });
    const raw = table.json() as { total: number; items: Array<{ outcome: string; algorithmId: string }> };
    expect(raw.total).toBe(body.total);
    for (const outcome of ['python', 'fallback']) {
      expect(body.groups.filter((group) => group.outcome === outcome).reduce((sum, group) => sum + group.count, 0))
        .toBe(raw.items.filter((item) => item.outcome === outcome).length);
    }
  });

  it('keeps only the five most frequent warnings', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' });
    const rows = Array.from({ length: 7 }, (_, index) => event(draft.id, {
      algorithmId: 'popularity',
      outcome: 'fallback',
      reason: 'capacity',
      // warning-0 appears 7 times, warning-1 6 times, … warning-6 once.
      warnings: Array.from({ length: index + 1 }, (__, warning) => `warning-${warning}`),
      createdAt: `2026-04-0${index + 1}T00:00:00.000Z`,
    }));
    await prisma.researchExperimentRankingEvent.createMany({ data: rows });
    const body = (await summary(draft.id)).json() as Summary;
    expect(body.topWarnings).toEqual([7, 6, 5, 4, 3].map((count, index) => ({ message: `warning-${index}`, count })));
    expect(body.groups).toEqual([
      { algorithmId: 'popularity', source: 'participant', outcome: 'fallback', reason: 'capacity', count: 7, withWarnings: 7, latencyMsTotal: 700 },
    ]);
  });

  it('answers an empty summary for an experiment without events', async () => {
    const { draft } = await createExperiment(app, owner);
    expect((await summary(draft.id)).json()).toEqual({ total: 0, firstAt: null, lastAt: null, groups: [], topWarnings: [] });
  });

  it('is owner-only: 404 for another researcher or an unknown id, 403 for participants', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' });
    const stranger = await createTestUser({ accountType: 'researcher' });
    const foreign = await summary(draft.id, stranger);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json().error.code).toBe('NOT_FOUND');
    expect((await summary('exp-does-not-exist')).statusCode).toBe(404);
    const participant = await createTestUser({ accountType: 'participant' });
    expect((await summary(draft.id, participant)).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/ranking-summary` })).statusCode).toBe(401);
  });
});
