import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import {
  createExperiment,
  interactionRow,
  participantRef,
  participantUserRow,
  videoRow,
  type ExperimentDraft,
} from './helpers/research.js';

// Participant-side fixes: unavailable videos resolve as skipped (REVIEW-1
// M3), concurrent manual claims of one account (L1), joins re-checked under
// the row lock (risk 9), questionnaire mismatches as QUESTIONNAIRE_CHANGED
// (risk 1 / REVIEW-3 risk 9), bounded participant history in rankings (risk
// 2), and the participant rank items (nit).

describe('participant progress, joins and rankings', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let guards: typeof import('../src/modules/research/rank-guard.js');

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    guards = await import('../src/modules/research/rank-guard.js');
    owner = await createTestUser({ accountType: 'researcher' });
  });

  beforeEach(() => {
    guards.resetParticipantRankingGuards();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await app.close();
  });

  const join = (user: TestUser, id: string, payload: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: `/api/v1/research/experiments/${id}/assignment`, headers: user.headers, payload });

  async function joined(id: string) {
    const user = await createTestUser({ accountType: 'participant' });
    const response = await join(user, id);
    expect(response.statusCode, response.body).toBe(200);
    return { user, participantId: response.json().participantId as string };
  }

  async function record(user: TestUser, id: string, participantId: string, overrides: Record<string, unknown>) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${id}/interactions`,
      headers: user.headers,
      payload: { user: participantRef(id, participantId), interaction: interactionRow(id, participantId, overrides) },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as { completedVideoCount: number; skippedVideoCount: number; videoPhaseComplete: boolean };
  }

  const progress = async (user: TestUser, id: string) =>
    (await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${id}/progress`, headers: user.headers })).json().progress;

  async function ranked(user: TestUser, draft: ExperimentDraft, participantId: string) {
    guards.resetParticipantRankingGuards();
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: user.headers,
      payload: { participantId, limit: 10 },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as { items: Array<Record<string, unknown>>; fallback: boolean; warnings: string[] };
  }

  const unavailable = (videoId: string) => ({ videoId, eventType: 'video_unavailable', rating: '' });
  const rating = (videoId: string) => ({ videoId, eventType: 'rating', rating: '4' });

  it('resolves a video reported unavailable as skipped: it lowers the target once nothing else is left (REVIEW-1 M3)', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published', interactionDepth: 2, feedbackTypes: ['rating'] }, {
      videos: [videoRow('placeholder', 'v1'), videoRow('placeholder', 'v2', { position: 1 })],
    });
    const { user, participantId } = await joined(draft.id);
    expect(await record(user, draft.id, participantId, rating('v1'))).toMatchObject({ completedVideoCount: 1, videoPhaseComplete: false });
    // v2 cannot be played: once reported, the only completable video is done.
    expect(await record(user, draft.id, participantId, unavailable('v2')))
      .toMatchObject({ completedVideoCount: 1, skippedVideoCount: 1, videoPhaseComplete: true });
    expect(await progress(user, draft.id)).toEqual({
      completedVideoIds: ['v1'],
      completedVideoCount: 1,
      skippedVideoIds: ['v2'],
      skippedVideoCount: 1,
      videoPhaseComplete: true,
      questionnaireSubmitted: false,
      completed: true,
    });
    // Never offered again: nothing is left to rank.
    const slate = await ranked(user, draft, participantId);
    expect(slate.items).toEqual([]);
    expect(slate.warnings).toContain('No eligible videos remain for this participant.');
    // Re-joining (another tab) resumes the same state.
    expect((await join(user, draft.id)).json().progress).toMatchObject({ skippedVideoIds: ['v2'], completed: true });
  });

  it('keeps asking for other videos while enough completable ones remain, and reports skips to the owner', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published', interactionDepth: 2, feedbackTypes: ['rating'] }, {
      videos: ['v1', 'v2', 'v3'].map((id, position) => videoRow('placeholder', id, { position })),
    });
    const { user, participantId } = await joined(draft.id);
    await record(user, draft.id, participantId, rating('v1'));
    expect(await record(user, draft.id, participantId, unavailable('v2'))).toMatchObject({ videoPhaseComplete: false });
    expect((await ranked(user, draft, participantId)).items.map((item) => item.videoId)).toEqual(['v3']);
    expect(await record(user, draft.id, participantId, rating('v3'))).toMatchObject({ completedVideoCount: 2, videoPhaseComplete: true });
    // A video completed despite an unavailability report counts as completed, not skipped.
    const second = await joined(draft.id);
    await record(second.user, draft.id, second.participantId, unavailable('v2'));
    await record(second.user, draft.id, second.participantId, rating('v2'));
    expect(await progress(second.user, draft.id)).toMatchObject({ completedVideoIds: ['v2'], skippedVideoIds: [] });

    // The owner sees which videos participants could not play.
    const summary = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
    expect(summary.json().unavailableVideos).toEqual([{ videoId: 'v2', participants: 2, lastReportedAt: expect.any(String) }]);
  });

  it('never completes a study whose videos were all reported unavailable (REVIEW-1B B2)', async () => {
    const ids = ['v1', 'v2', 'v3', 'v4', 'v5'];
    const { draft } = await createExperiment(app, owner, { status: 'published', interactionDepth: 3, feedbackTypes: ['rating'] }, {
      videos: ids.map((id, position) => videoRow('placeholder', id, { position })),
    });
    const { user, participantId } = await joined(draft.id);
    expect(await progress(user, draft.id)).toMatchObject({ videoPhaseComplete: false });
    for (const id of ids) {
      expect(await record(user, draft.id, participantId, unavailable(id))).toMatchObject({ completedVideoCount: 0, videoPhaseComplete: false });
    }
    expect(await progress(user, draft.id)).toMatchObject({
      completedVideoIds: [],
      skippedVideoIds: ids,
      skippedVideoCount: 5,
      videoPhaseComplete: false,
      completed: false,
    });
    // Rating one and skipping the rest is not enough either (allowance: max(1, floor(3 / 4)) = 1 skip).
    const second = await joined(draft.id);
    await record(second.user, draft.id, second.participantId, rating('v1'));
    for (const id of ids.slice(1)) await record(second.user, draft.id, second.participantId, unavailable(id));
    expect(await progress(second.user, draft.id)).toMatchObject({ completedVideoCount: 1, videoPhaseComplete: false });
    // Within the allowance, a skip lowers the target once nothing else is left.
    const third = await joined(draft.id);
    for (const id of ['v1', 'v2', 'v3', 'v4']) await record(third.user, draft.id, third.participantId, rating(id));
    expect(await record(third.user, draft.id, third.participantId, unavailable('v5'))).toMatchObject({ videoPhaseComplete: true });

    // The owner sees each participant's skips in the users table and its export.
    const users = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/users`, headers: owner.headers });
    const skippedBy = Object.fromEntries(
      (users.json().items as Array<{ userId: string; skippedVideoCount: number }>).map((row) => [row.userId, row.skippedVideoCount]),
    );
    expect(skippedBy).toEqual({ [participantId]: 5, [second.participantId]: 4, [third.participantId]: 1 });
    const csv = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/export?format=csv&table=users`, headers: owner.headers });
    expect(csv.statusCode).toBe(200);
    expect(csv.body.split('\r\n')[0]).toContain('skippedVideoCount');
  });

  it('does not count videos the server knows are unplayable against the skip allowance (REVIEW-1B B2)', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published', interactionDepth: 3, feedbackTypes: ['rating'] }, {
      videos: [
        videoRow('placeholder', 'v1'),
        videoRow('placeholder', 'v2', { position: 1 }),
        videoRow('placeholder', 'v3', { position: 2, playable: false }),
        videoRow('placeholder', 'v4', { position: 3, playable: false }),
      ],
    });
    const { user, participantId } = await joined(draft.id);
    await record(user, draft.id, participantId, rating('v1'));
    // v3 was never playable for anyone: reporting it costs nothing.
    await record(user, draft.id, participantId, unavailable('v3'));
    expect(await progress(user, draft.id)).toMatchObject({ videoPhaseComplete: false });
    // v2 is the one playable video left; its report is within the allowance.
    expect(await record(user, draft.id, participantId, unavailable('v2')))
      .toMatchObject({ completedVideoCount: 1, skippedVideoCount: 2, videoPhaseComplete: true });
  });

  it('answers a join blocked by a long save with 503 STUDY_BUSY instead of a timeout (REVIEW-1B nit)', async () => {
    const { joinLockTiming } = await import('../src/modules/research/participant.routes.js');
    const { draft } = await createExperiment(app, owner, { status: 'published' }, { videos: [videoRow('placeholder', 'v1')] });
    const saved = joinLockTiming.lockTimeoutMs;
    joinLockTiming.lockTimeoutMs = 300;
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "ResearchExperiment" WHERE "id" = ${draft.id} FOR UPDATE`;
      locked();
      await released;
    }, { maxWait: 5_000, timeout: 15_000 });
    try {
      await lockTaken;
      const participant = await createTestUser({ accountType: 'participant' });
      const busy = await join(participant, draft.id);
      expect(busy.statusCode, busy.body).toBe(503);
      expect(busy.json().error.code).toBe('STUDY_BUSY');
      expect(busy.headers['retry-after']).toBe('2');
      release();
      await holder;
      expect((await join(participant, draft.id)).statusCode).toBe(200);
    } finally {
      release();
      await holder.catch(() => undefined);
      joinLockTiming.lockTimeoutMs = saved;
    }
  });

  it('answers concurrent manual claims of one account as one idempotent join (REVIEW-1 L1)', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published', algorithmAssignmentMode: 'manual' }, {
      videos: [videoRow('placeholder', 'v1')],
      users: [participantUserRow('placeholder', 'IMP-claimed-concurrently', { algorithmId: 'popularity', assignmentSource: 'manual' })],
    });
    const participant = await createTestUser({ accountType: 'participant' });
    const claims = await Promise.all(Array.from({ length: 4 }, () => join(participant, draft.id, { externalId: 'IMP-claimed-concurrently' })));
    expect(claims.map((response) => response.statusCode)).toEqual([200, 200, 200, 200]);
    expect(new Set(claims.map((response) => response.json().participantId))).toEqual(new Set(['IMP-claimed-concurrently']));
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).participantCount).toBe(1);
    // Another account still gets the conflict.
    const other = await createTestUser({ accountType: 'participant' });
    const taken = await join(other, draft.id, { externalId: 'IMP-claimed-concurrently' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error.message).toBe('That participant identifier is already bound to another account');
  });

  it('claims an imported id typed with surrounding spaces and up to 500 characters (aligned limits)', async () => {
    const longId = `L${'x'.repeat(499)}`;
    const { draft } = await createExperiment(app, owner, { status: 'published', algorithmAssignmentMode: 'manual' }, {
      videos: [videoRow('placeholder', 'v1')],
      users: [
        participantUserRow('placeholder', 'IMP-typed-with-spaces', { algorithmId: 'popularity', assignmentSource: 'manual' }),
        participantUserRow('placeholder', longId, { algorithmId: 'popularity', assignmentSource: 'manual' }),
      ],
    });
    const first = await createTestUser({ accountType: 'participant' });
    expect((await join(first, draft.id, { externalId: '  IMP-typed-with-spaces ' })).json()).toMatchObject({ participantId: 'IMP-typed-with-spaces' });
    const second = await createTestUser({ accountType: 'participant' });
    expect((await join(second, draft.id, { externalId: longId })).json()).toMatchObject({ participantId: longId });
  });

  it('re-checks under the row lock that the study is still published (REVIEW-1 risk 9)', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' }, { videos: [videoRow('placeholder', 'v1')] });
    const participant = await createTestUser({ accountType: 'participant' });
    // An unpublish holds the experiment row lock; the join passes its access
    // check (it reads the committed "published") and then waits for the lock.
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
    const unpublish = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "ResearchExperiment" WHERE "id" = ${draft.id} FOR UPDATE`;
      await tx.researchExperiment.update({ where: { id: draft.id }, data: { status: 'draft' } });
      locked();
      await released;
    }, { maxWait: 5_000, timeout: 20_000 });
    await lockTaken;
    const joining = join(participant, draft.id);
    // Wait until the join is blocked on the row lock, then commit the unpublish.
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [row] = await prisma.$queryRaw<Array<{ waiting: number }>>`
        SELECT COUNT(*)::int AS "waiting" FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row!.waiting > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    release();
    await unpublish;
    const response = await joining;
    expect(response.statusCode, response.body).toBe(404);
    expect(await prisma.researchExperimentUser.count({ where: { experimentId: draft.id } })).toBe(0);
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).participantCount).toBe(0);
  });

  it('answers a questionnaire that is not the study\'s one with 409 QUESTIONNAIRE_CHANGED', async () => {
    const { draft } = await createExperiment(app, owner, {
      status: 'published',
      endFormEnabled: true,
      questions: [{ id: 'q1', text: 'Trust?', type: 'agreement' }, { id: 'q2', text: 'Why?', type: 'text' }],
    }, { videos: [videoRow('placeholder', 'v1')] });
    const { user, participantId } = await joined(draft.id);
    const submit = (responses: Array<Record<string, unknown>>) => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/questionnaire-responses`,
      headers: user.headers,
      payload: { user: participantRef(draft.id, participantId), submissionId: 'submission-1', responses },
    });
    for (const responses of [
      [{ questionId: 'q1', answerValue: 4 }],
      [{ questionId: 'q1', answerValue: 4 }, { questionId: 'q3', answerText: 'Old question' }],
    ]) {
      const refused = await submit(responses);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('QUESTIONNAIRE_CHANGED');
    }
    // An invalid answer to the right questions stays a 400 VALIDATION.
    const invalid = await submit([{ questionId: 'q1', answerValue: 4 }, { questionId: 'q2', answerText: '  ' }]);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('VALIDATION');
    const stored = await submit([{ questionId: 'q1', answerValue: 4 }, { questionId: 'q2', answerText: 'Because.' }]);
    expect(stored.statusCode, stored.body).toBe(200);
  });

  it('refuses participant event metadata over 4 000 characters', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' }, { videos: [videoRow('placeholder', 'v1')] });
    const { user, participantId } = await joined(draft.id);
    const post = (metadata: string) => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: user.headers,
      payload: { user: participantRef(draft.id, participantId), interaction: interactionRow(draft.id, participantId, { videoId: 'v1', metadata }) },
    });
    expect((await post(JSON.stringify({ title: 't'.repeat(3_900) }))).statusCode).toBe(200);
    const refused = await post('x'.repeat(4_001));
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.message).toMatch(/^interaction\.metadata:/);
    // Participant events are `runtime` rows; nothing else is accepted.
    const forged = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: user.headers,
      payload: { user: participantRef(draft.id, participantId), interaction: interactionRow(draft.id, participantId, { videoId: 'v1', source: 'imported' }) },
    });
    expect(forged.statusCode).toBe(400);
  });

  it('bounds the participant history a ranking reads and sends by bytes (REVIEW-1 risk 2)', async () => {
    const { config } = await import('../src/config.js');
    const ranking = await import('../src/modules/research/participant-ranking.js');
    const { draft } = await createExperiment(app, owner, { status: 'published' }, {
      videos: ['v1', 'v2'].map((id, position) => videoRow('placeholder', id, { position })),
    });
    const { user, participantId } = await joined(draft.id);
    // History written before the write-time cap (or by any other path): 400
    // rows of 20 000-character metadata, 8 MB in all.
    await prisma.researchExperimentInteraction.createMany({
      data: Array.from({ length: 400 }, (_, index) => ({
        experimentId: draft.id, interactionId: `bulk-${String(index).padStart(4, '0')}`, participantId, videoId: 'v1',
        eventType: 'watch_time', rating: '', liked: '', watchTimeMs: '1000', algorithmId: 'popularity', rank: '',
        recommendationSetId: '', recommendedVideoIds: '', recommendationLatencyMs: '', textFeedback: '',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(), source: 'runtime', metadata: `"${'m'.repeat(19_998)}"`,
      })),
    });
    const own = await ranking.ownInteractions(draft.id, participantId);
    expect(Buffer.byteLength(own.json)).toBeLessThanOrEqual(ranking.OWN_HISTORY_MAX_BYTES);
    // The newest rows, metadata truncated to the participant limit.
    const rows = JSON.parse(`[${own.json}]`) as Array<{ createdAt: string; metadata: string }>;
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.at(-1)!.createdAt).toBe(new Date(Date.UTC(2026, 0, 1, 0, 0, 399)).toISOString());
    expect(rows.every((row) => row.metadata.length <= 4_000)).toBe(true);

    // The recommender receives it within the budget; its per-item reasons stay server-side.
    const original = config.RECOMMENDER_URL;
    config.RECOMMENDER_URL = 'http://recommender.test';
    const bodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body));
      const body = JSON.parse(String(init?.body)) as { candidates: Array<{ videoId: string }>; datasetInteractions?: unknown };
      if (!body.datasetInteractions) {
        return new Response(JSON.stringify({ error: { code: 'DATASET_COLD', message: 'cold' } }), { status: 409 });
      }
      return new Response(JSON.stringify({
        items: body.candidates.map((candidate, index) => ({ videoId: candidate.videoId, score: 1 - index / 10, reason: 'popularity' })),
      }), { status: 200 });
    }));
    try {
      const slate = await ranked(user, draft, participantId);
      expect(slate.fallback).toBe(false);
      expect(slate.items).toEqual([{ videoId: 'v1', score: 1 }, { videoId: 'v2', score: 0.9 }]);
      for (const body of bodies) {
        const parsed = JSON.parse(body) as { ownInteractions: unknown[] };
        expect(Buffer.byteLength(JSON.stringify(parsed.ownInteractions))).toBeLessThanOrEqual(ranking.OWN_HISTORY_MAX_BYTES + 2);
        expect(Buffer.byteLength(body)).toBeLessThanOrEqual(8 * 1024 * 1024);
      }
    } finally {
      config.RECOMMENDER_URL = original;
    }
  });

  it('trims the participant history to fit whatever room the request head leaves', async () => {
    const client = await import('../src/modules/research/python-filter-client.js');
    const rows = Array.from({ length: 50 }, (_, index) => ({
      userId: 'p', videoId: 'v1', eventType: 'watch_time', rating: '', liked: '', watchTimeMs: '1',
      createdAt: String(index).padStart(4, '0'), metadata: 'm'.repeat(9_000),
    }));
    const candidates = Array.from({ length: 500 }, (_, index) => ({
      videoId: `video-${index}`, title: 't'.repeat(1_000), description: 'd'.repeat(10_000), tags: [], providerId: 'p'.repeat(1_000),
      publishedAt: '', viewCount: 0, likeCount: 0, dislikeCount: 0, commentCount: 0, position: index + 1, hasEngagementData: false,
    }));
    const sent: string[] = [];
    const response = await client.rankExperimentWithPython({
      tenantId: 'tenant', experimentId: 'experiment', participantId: 'p', algorithmId: 'popularity', limit: 1,
      preFilterMethods: [], postFilterMethods: [], customAlgorithm: null, customPreFilter: null, customPostFilter: null, candidates,
    }, {
      datasetKey: 'experiment:epoch:1',
      own: client.serializeInteractions(rows),
      loadDataset: async () => client.serializeInteractions([]),
    }, {
      baseUrl: 'http://recommender.test',
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        sent.push(String(init?.body));
        return new Response(JSON.stringify({ items: [{ videoId: 'video-0' }] }), { status: 200 });
      }) as typeof fetch,
    });
    expect(response.items).toEqual([{ videoId: 'video-0' }]);
    // ~6 MB of candidates leave room for only part of the ~450 KB history: the newest rows go.
    const body = JSON.parse(sent[0]!) as { ownInteractions: Array<{ createdAt: string }> };
    expect(Buffer.byteLength(sent[0]!)).toBeLessThanOrEqual(client.MAX_PYTHON_REQUEST_BODY_BYTES);
    expect(body.ownInteractions.length).toBeLessThanOrEqual(50);
    expect(body.ownInteractions.at(-1)!.createdAt).toBe('0049');
  });
});
