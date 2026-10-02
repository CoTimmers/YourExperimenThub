import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, interactionRow, participantRef, videoRow, waitFor, type ExperimentDraft } from './helpers/research.js';

type RankingEvent = {
  id: string;
  participantId: string;
  algorithmId: string;
  outcome: string;
  reason: string;
  /** JSON-encoded string array. */
  warnings: string;
  candidateCount: number;
  returnedCount: number;
  latencyMs: number;
  source: string;
  slateId: string;
  createdAt: string;
};

type RankBody = {
  slateId: string;
  algorithmId: string;
  items: Array<{ videoId: string; score?: number }>;
  fallback: boolean;
  warnings: string[];
};

function pythonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/**
 * A recommender double speaking the dataset protocol: it keeps imported
 * histories per (tenantId, experimentId, datasetKey) like the real service —
 * or, with `scope: 'experiment'`, per (experimentId, datasetKey) only, the
 * pre-remediation recommender — answers 409 DATASET_COLD for an unknown one,
 * echoes the first candidates and records every answered request with the
 * history the real service would assemble (`interactions`).
 */
function echoRecommender({ scope = 'tenant' }: { scope?: 'tenant' | 'experiment' } = {}) {
  const datasets = new Map<string, unknown[]>();
  const requests: Array<Record<string, any>> = [];
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      tenantId: string;
      experimentId: string;
      datasetKey: string;
      datasetInteractions?: unknown[];
      datasetPartial?: boolean;
      ownInteractions: unknown[];
      candidates: Array<{ videoId: string }>;
      limit: number;
    };
    const key = `${scope === 'tenant' ? body.tenantId : ''}\u0000${body.experimentId}\u0000${body.datasetKey}`;
    if (body.datasetInteractions && !body.datasetPartial) datasets.set(key, body.datasetInteractions);
    const dataset = body.datasetInteractions ?? datasets.get(key);
    if (!dataset) return pythonResponse({ error: { code: 'DATASET_COLD', message: 'not cached' } }, 409);
    const room = 25_000 - body.ownInteractions.length;
    requests.push({ ...body, interactions: [...(room > 0 ? dataset.slice(-room) : []), ...body.ownInteractions] });
    return pythonResponse({ items: body.candidates.slice(0, body.limit).map((candidate, index) => ({ videoId: candidate.videoId, score: 1 - index / 100 })) });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, requests };
}

describe('participant ranking events and Python capacity', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let participant: TestUser;
  let draft: ExperimentDraft;
  let config: typeof import('../src/config.js')['config'];
  let capacity: typeof import('../src/modules/research/python-capacity.js');
  let guards: typeof import('../src/modules/research/rank-guard.js');
  let originalRecommenderUrl: string;
  let participantId: string;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    participant = await createTestUser({ accountType: 'participant' });
    ({ config } = await import('../src/config.js'));
    capacity = await import('../src/modules/research/python-capacity.js');
    guards = await import('../src/modules/research/rank-guard.js');
    originalRecommenderUrl = config.RECOMMENDER_URL;
    config.RECOMMENDER_URL = 'http://recommender.test';
    ({ draft } = await createExperiment(app, owner, { status: 'published', shareData: true }, {
      videos: [
        videoRow('placeholder', 'video-1'),
        videoRow('placeholder', 'video-2', { position: 1 }),
        videoRow('placeholder', 'video-3', { position: 2 }),
      ],
    }));
    const assignment = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/assignment`,
      headers: participant.headers,
      payload: {},
    });
    expect(assignment.statusCode).toBe(200);
    participantId = assignment.json().participantId;
  });

  beforeEach(() => {
    guards.resetParticipantRankingGuards();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    config.RECOMMENDER_URL = originalRecommenderUrl;
    await app.close();
  });

  function rank(candidateIds: string[] | undefined = ['video-1', 'video-2', 'video-3'], extra: Record<string, unknown> = {}) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: participant.headers,
      payload: { participantId, algorithmId: 'popularity', ...(candidateIds ? { candidateIds } : {}), limit: 3, ...extra },
    });
  }

  async function ownerEvents(experimentId = draft.id): Promise<RankingEvent[]> {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${experimentId}/tables/rankingEvents?limit=500`,
      headers: owner.headers,
    });
    expect(response.statusCode).toBe(200);
    return (response.json() as { items: RankingEvent[] }).items;
  }

  /** The event of one ranking, found by its slateId: the table's time order
   * is not a reliable "latest" when the API and database clocks drift. */
  async function eventForSlate(slateId: string, experimentId = draft.id): Promise<RankingEvent> {
    const event = (await ownerEvents(experimentId)).find((candidate) => candidate.slateId === slateId);
    expect(event, `ranking event of slate ${slateId}`).toBeDefined();
    return event!;
  }

  it('records a python outcome with its slateId, maps fail-open stage warnings to stage_errors, and keeps participant warnings generic', async () => {
    const fetchMock = vi.fn(async () => pythonResponse({
      items: [{ videoId: 'video-3', score: 0.9 }, { videoId: 'video-1', score: 0.5 }],
      warnings: ['Custom pre-filter "secret" failed for 2 candidate(s); those candidates were kept. First error: ZeroDivisionError'],
    }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await rank();
    expect(response.statusCode).toBe(200);
    const body = response.json() as RankBody;
    expect(body).toEqual({
      slateId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      algorithmId: 'popularity',
      items: [{ videoId: 'video-3', score: 0.9 }, { videoId: 'video-1', score: 0.5 }],
      fallback: false,
      warnings: ['One or more Python ranking steps used a safe fallback.'],
    });
    expect(JSON.stringify(body)).not.toContain('ZeroDivisionError');

    const event = await eventForSlate(body.slateId);
    expect(event).toMatchObject({
      participantId,
      algorithmId: 'popularity',
      outcome: 'python',
      reason: 'stage_errors',
      candidateCount: 3,
      returnedCount: 2,
      source: 'participant',
      slateId: body.slateId,
    });
    expect(JSON.parse(event!.warnings)[0]).toContain('failed for 2 candidate(s)');
    expect(event!.id).toMatch(/^rank-/);
    expect(event!.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('records unavailable and unusable_result fallbacks', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => pythonResponse({ error: { message: 'boom' } }, 500)));
    const unavailable = await rank();
    expect(unavailable.json()).toMatchObject({ fallback: true, warnings: ['Python ranking was unavailable; the dataset order was used.'] });
    expect((unavailable.json().items as Array<{ videoId: string }>).map((item) => item.videoId)).toEqual(['video-1', 'video-2', 'video-3']);

    vi.stubGlobal('fetch', vi.fn(async () => pythonResponse({ items: [{ videoId: 'not-a-candidate', score: 1 }] })));
    const unusable = await rank();
    expect(unusable.json()).toMatchObject({ fallback: true, warnings: ['Python ranking returned an unusable result; the dataset order was used.'] });

    const events = [await eventForSlate(unusable.json().slateId), await eventForSlate(unavailable.json().slateId)];
    expect(events.map((event) => [event.outcome, event.reason, event.returnedCount])).toEqual([
      ['fallback', 'unusable_result', 3],
      ['fallback', 'unavailable', 3],
    ]);
    expect(JSON.parse(events[1]!.warnings)[0]).toMatch(/HTTP 500/);
  });

  it("maps the recommender's own 503 RECOMMENDER_BUSY to a capacity fallback", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => pythonResponse(
      { error: { code: 'RECOMMENDER_BUSY', message: 'The recommender is at its bounded concurrency limit; retry shortly.' } },
      503,
      { 'retry-after': '1' },
    )));
    const response = await rank();
    expect(response.json()).toMatchObject({ fallback: true, warnings: ['Python ranking is busy; the dataset order was used.'] });
    const event = await eventForSlate(response.json().slateId);
    expect(event).toMatchObject({ outcome: 'fallback', reason: 'capacity', source: 'participant' });
    expect(JSON.parse(event!.warnings)[0]).toMatch(/busy/i);
  });

  it('drops ineligible and duplicate candidates instead of failing, and records the drop (C13)', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    await prisma.researchExperimentVideo.update({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-3' } },
      data: { playable: false },
    });
    try {
      const { requests } = echoRecommender();
      const response = await rank(['video-2', 'not-a-member', 'video-2', 'video-3', 'video-1'], { sourceVideoId: 'unknown-source' });
      expect(response.statusCode).toBe(200);
      const body = response.json() as RankBody;
      expect(body.items.map((item) => item.videoId)).toEqual(['video-2', 'video-1']);
      expect(body.warnings).toContain('Some requested videos are not available in this study and were skipped.');
      expect(requests[0]!.candidates.map((candidate: { videoId: string }) => candidate.videoId)).toEqual(['video-2', 'video-1']);
      expect(requests[0]).not.toHaveProperty('sourceVideoId');

      const event = await eventForSlate(body.slateId);
      expect(event).toMatchObject({ outcome: 'python', candidateCount: 2, slateId: body.slateId });
      const warnings = JSON.parse(event!.warnings) as string[];
      expect(warnings).toContain('The source video is not a video of this experiment; it was ignored.');
      expect(warnings).toContain('Dropped candidate ids: 1 not in the experiment, 1 not playable, 1 duplicate.');
    } finally {
      await prisma.researchExperimentVideo.update({
        where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-3' } },
        data: { playable: true },
      });
    }
  });

  it('ranks every playable video the participant has not completed when candidateIds is omitted', async () => {
    const { requests } = echoRecommender();
    const watched = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: participant.headers,
      payload: {
        user: participantRef(draft.id, participantId),
        // The study requires a rating: that completes the video (API-CONTRACT.md "Completion").
        interaction: interactionRow(draft.id, participantId, { videoId: 'video-2', eventType: 'rating', rating: '5' }),
      },
    });
    expect(watched.statusCode).toBe(200);
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: participant.headers,
      // algorithmId is optional: the bound arm is used.
      payload: { participantId, limit: 5 },
    });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as RankBody;
    expect(body.algorithmId).toBe('popularity');
    expect(body.items.map((item) => item.videoId)).toEqual(['video-1', 'video-3']);
    // The participant's own history is sent after the imported window.
    const interactions = requests[0]!.interactions as Array<{ userId: string; videoId: string }>;
    expect(interactions.at(-1)).toMatchObject({ userId: participantId, videoId: 'video-2' });
  });

  it('refuses another arm (403) and an unknown arm (400)', async () => {
    echoRecommender();
    const otherArm = await rank(undefined, { algorithmId: 'recency' });
    expect(otherArm.statusCode).toBe(400);
    const { prisma } = await import('../src/lib/prisma.js');
    await prisma.researchExperiment.update({ where: { id: draft.id }, data: { algorithms: ['popularity', 'recency'] } });
    try {
      const mismatched = await rank(undefined, { algorithmId: 'recency' });
      expect(mismatched.statusCode).toBe(403);
    } finally {
      await prisma.researchExperiment.update({ where: { id: draft.id }, data: { algorithms: ['popularity'] } });
    }
  });

  it('bounds concurrent Python calls per experiment and falls back with reason=capacity', async () => {
    expect(capacity.pythonRankingConcurrencyLimit()).toBe(2);
    let releaseCalls!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCalls = resolve;
    });
    const fetchMock = vi.fn(async () => {
      await gate;
      return pythonResponse({ items: [{ videoId: 'video-2', score: 1 }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    // Three different participants: one participant alone can hold at most one slot.
    const others = await Promise.all([0, 1].map(async () => {
      const user = await createTestUser({ accountType: 'participant' });
      const joined = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: user.headers, payload: {} });
      return { user, participantId: joined.json().participantId as string };
    }));
    const rankAs = (user: TestUser, id: string) => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: user.headers,
      payload: { participantId: id, candidateIds: ['video-1', 'video-2', 'video-3'], limit: 3 },
    });

    const before = await ownerEvents();
    const first = rank();
    const second = rankAs(others[0]!.user, others[0]!.participantId);
    await waitFor(async () => fetchMock.mock.calls.length === 2);
    expect(capacity.pythonRankingLoad(draft.id)).toEqual({ active: 2, waiting: 0 });

    const startedAt = Date.now();
    const third = await rankAs(others[1]!.user, others[1]!.participantId);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(capacity.PARTICIPANT_PYTHON_SLOT_WAIT_MS - 50);
    expect(third.json()).toMatchObject({ fallback: true, warnings: ['Python ranking is busy; the dataset order was used.'] });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    releaseCalls();
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    expect(firstResponse.json()).toMatchObject({ fallback: false });
    expect(secondResponse.json()).toMatchObject({ fallback: false });
    expect(capacity.pythonRankingLoad(draft.id)).toEqual({ active: 0, waiting: 0 });

    const events = await ownerEvents();
    const added = events.filter((event) => !before.some((known) => known.id === event.id));
    expect(added.filter((event) => event.reason === 'capacity')).toHaveLength(1);
    expect(added.filter((event) => event.outcome === 'python' && event.reason === '')).toHaveLength(2);
  });

  it('allows one ranking in flight per participant: identical requests share it, others get 429 (C13)', async () => {
    let releaseCalls!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCalls = resolve;
    });
    const fetchMock = vi.fn(async () => {
      await gate;
      return pythonResponse({ items: [{ videoId: 'video-2', score: 1 }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const before = await ownerEvents();

    const first = rank();
    await waitFor(async () => fetchMock.mock.calls.length === 1);
    const duplicate = rank();
    const different = await rank(['video-1']);
    expect(different.statusCode).toBe(429);
    expect(different.json().error.code).toBe('RATE_LIMITED');
    expect(different.headers['retry-after']).toBe('1');
    // Release only once the duplicate joined the in-flight ranking (it may
    // still be loading the study when the 429 above is answered).
    await waitFor(async () => guards.sharedParticipantRankings() === 1);

    releaseCalls();
    const [firstBody, duplicateBody] = (await Promise.all([first, duplicate])).map((response) => response.json() as RankBody);
    expect(duplicateBody).toEqual(firstBody);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const added = (await ownerEvents()).filter((event) => !before.some((known) => known.id === event.id));
    expect(added).toHaveLength(1);
  });

  it('caps a participant at 30 rankings per minute', async () => {
    echoRecommender();
    for (let index = 0; index < 30; index += 1) {
      expect((await rank(['video-1'])).statusCode).toBe(200);
    }
    const refused = await rank(['video-1']);
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('never exposes ranking events to participants or the public dataset', async () => {
    const study = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    expect(study.statusCode).toBe(200);
    expect(study.json().database).not.toHaveProperty('rankingEvents');

    const viewer = await createTestUser({ accountType: 'researcher' });
    const shared = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/database`, headers: viewer.headers });
    expect(shared.statusCode).toBe(200);
    expect(shared.json().database).not.toHaveProperty('rankingEvents');
    expect(shared.body).not.toContain('slateId');

    const events = await ownerEvents();
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((event) => new Date(event.createdAt).getTime())).toEqual(
      [...events].map((event) => new Date(event.createdAt).getTime()).sort((a, b) => b - a),
    );
  });
});

describe('ranking candidate selection, previews and the imported history cache (C13, item 12)', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let config: typeof import('../src/config.js')['config'];
  let guards: typeof import('../src/modules/research/rank-guard.js');
  let originalRecommenderUrl: string;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    ({ config } = await import('../src/config.js'));
    guards = await import('../src/modules/research/rank-guard.js');
    originalRecommenderUrl = config.RECOMMENDER_URL;
    config.RECOMMENDER_URL = 'http://recommender.test';
  });

  beforeEach(() => {
    guards.resetParticipantRankingGuards();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    config.RECOMMENDER_URL = originalRecommenderUrl;
    await app.close();
  });

  async function joined(experimentId: string) {
    const user = await createTestUser({ accountType: 'participant' });
    const response = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${experimentId}/assignment`, headers: user.headers, payload: {} });
    expect(response.statusCode).toBe(200);
    return { user, participantId: response.json().participantId as string };
  }

  it('samples more than 500 eligible candidates deterministically per participant and source video', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' }, {
      videos: Array.from({ length: 620 }, (_, index) => videoRow('placeholder', `v-${String(index).padStart(4, '0')}`, { position: index })),
    });
    const { user, participantId } = await joined(draft.id);
    const { requests } = echoRecommender();
    const rankOnce = (sourceVideoId?: string) => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: user.headers,
      payload: { participantId, limit: 10, ...(sourceVideoId ? { sourceVideoId } : {}) },
    });
    expect((await rankOnce()).statusCode).toBe(200);
    expect((await rankOnce()).statusCode).toBe(200);
    expect((await rankOnce('v-0000')).statusCode).toBe(200);
    const ids = requests.map((request) => (request.candidates as Array<{ videoId: string }>).map((candidate) => candidate.videoId));
    expect(ids[0]).toHaveLength(500);
    expect(ids[1]).toEqual(ids[0]);
    expect(ids[2]).not.toEqual(ids[0]);
    expect(ids[2]).not.toContain('v-0000');
    // The sample keeps dataset order.
    expect([...ids[0]!].sort()).toEqual(ids[0]);
    // The three events can share a millisecond, so their newest-first order is
    // not the call order: compare the notes as a set.
    const events = (await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/tables/rankingEvents?limit=3`,
      headers: owner.headers,
    })).json().items as RankingEvent[];
    expect(events.map((event) => JSON.parse(event.warnings)[0] as string).sort()).toEqual([
      expect.stringMatching(/^619 eligible candidates; a deterministic sample of 500/),
      expect.stringMatching(/^620 eligible candidates; a deterministic sample of 500/),
      expect.stringMatching(/^620 eligible candidates; a deterministic sample of 500/),
    ]);
  });

  it('records an empty slate as no_candidates instead of failing', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' }, { videos: [videoRow('placeholder', 'only-video')] });
    const { user, participantId } = await joined(draft.id);
    const { fetchMock } = echoRecommender();
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: user.headers,
      payload: { participantId, candidateIds: ['missing-1', 'missing-2'], limit: 3 },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ items: [], fallback: true, warnings: expect.arrayContaining(['No eligible videos remain for this participant.']) });
    expect(fetchMock).not.toHaveBeenCalled();
    const events = (await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/rankingEvents`, headers: owner.headers })).json().items as RankingEvent[];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ outcome: 'fallback', reason: 'no_candidates', candidateCount: 0, returnedCount: 0, slateId: response.json().slateId });
  });

  it('lets only the owner preview any arm of a draft, and records nothing', async () => {
    const { draft } = await createExperiment(app, owner, { algorithms: ['popularity', 'recency'] }, {
      videos: [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 })],
    });
    const { requests } = echoRecommender();
    const preview = (headers: Record<string, string>, body: Record<string, unknown>) => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers,
      payload: { preview: true, limit: 2, ...body },
    });
    const ok = await preview(owner.headers, { algorithmId: 'recency' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ algorithmId: 'recency', fallback: false });
    expect(requests[0]).toMatchObject({ algorithmId: 'recency', participantId: 'preview' });
    expect((await preview(owner.headers, {})).statusCode).toBe(400);
    expect((await preview(owner.headers, { algorithmId: 'item-knn' })).statusCode).toBe(400);
    // The draft is invisible to everyone else.
    const stranger = await createTestUser({ accountType: 'participant' });
    expect((await preview(stranger.headers, { algorithmId: 'recency' })).statusCode).toBe(404);

    const { prisma } = await import('../src/lib/prisma.js');
    expect(await prisma.researchExperimentRankingEvent.count({ where: { experimentId: draft.id } })).toBe(0);
    expect(await prisma.researchExperimentUser.count({ where: { experimentId: draft.id } })).toBe(0);

    await prisma.researchExperiment.update({ where: { id: draft.id }, data: { status: 'published' } });
    const { user, participantId } = await joined(draft.id);
    const participantPreview = await preview(user.headers, { algorithmId: 'recency', participantId });
    expect(participantPreview.statusCode).toBe(403);
  });

  it('drops deleted and private platform videos from the candidates', async () => {
    const { createTestVideo } = await import('./helpers/media.js');
    const uploader = await createTestUser({ accountType: 'researcher' });
    const visible = await createTestVideo({ ownerId: uploader.id });
    const hidden = await createTestVideo({ ownerId: uploader.id });
    const gone = await createTestVideo({ ownerId: uploader.id });
    const { draft } = await createExperiment(app, owner, { status: 'published' }, {
      videos: [
        videoRow('placeholder', 'platform-feed', { source: 'platform', sourceId: 'platform-feed' }),
        videoRow('placeholder', visible.id, { source: 'platform', sourceId: visible.id, position: 1 }),
        videoRow('placeholder', hidden.id, { source: 'platform', sourceId: hidden.id, position: 2 }),
        videoRow('placeholder', gone.id, { source: 'platform', sourceId: gone.id, position: 3 }),
      ],
    });
    // Public when the study picked them; made private and deleted since.
    const { prisma } = await import('../src/lib/prisma.js');
    await prisma.video.update({ where: { id: hidden.id }, data: { visibility: 'private' } });
    await prisma.video.delete({ where: { id: gone.id } });
    const { user, participantId } = await joined(draft.id);
    const { requests } = echoRecommender();
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: user.headers,
      payload: { participantId, limit: 5 },
    });
    expect(response.statusCode).toBe(200);
    expect(requests[0]!.candidates.map((candidate: { videoId: string }) => candidate.videoId)).toEqual([visible.id]);
  });

  it('reads the imported history once per experiment version and sends it with the participant\'s own events', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' }, {
      videos: [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 })],
      interactions: [
        interactionRow('placeholder', 'historical-1', { interactionId: 'imp-1', videoId: 'video-1', source: 'imported', createdAt: '2024-01-01T00:00:00.000Z' }),
        interactionRow('placeholder', 'historical-2', { interactionId: 'imp-2', videoId: 'video-2', source: 'imported', createdAt: '2024-02-01T00:00:00.000Z' }),
      ],
    });
    const cache = await import('../src/modules/research/imported-interactions.js');
    const { prisma } = await import('../src/lib/prisma.js');
    const { user, participantId } = await joined(draft.id);
    await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: user.headers,
      payload: {
        user: participantRef(draft.id, participantId),
        interaction: interactionRow(draft.id, participantId, { videoId: 'video-1', eventType: 'rating', rating: '5' }),
      },
    });
    const { requests } = echoRecommender();
    const findMany = vi.spyOn(prisma.researchExperimentInteraction, 'findMany');
    const rankOnce = () => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: user.headers,
      payload: { participantId, candidateIds: ['video-1', 'video-2'], limit: 2 },
    });
    try {
      expect((await rankOnce()).statusCode).toBe(200);
      expect((await rankOnce()).statusCode).toBe(200);
      const importedReads = findMany.mock.calls.filter(([args]) => (args as { where?: { source?: unknown } }).where?.source === 'imported');
      expect(importedReads).toHaveLength(1);
    } finally {
      findMany.mockRestore();
    }
    for (const request of requests) {
      expect((request.interactions as Array<{ userId: string; videoId: string; rating: string }>).map((row) => [row.userId, row.videoId, row.rating]))
        .toEqual([['historical-1', 'video-1', '4'], ['historical-2', 'video-2', '4'], [participantId, 'video-1', '5']]);
      // <experimentId>:<server-generated dataEpoch>:<syncVersion>, scoped by the owner.
      expect(request.datasetKey).toMatch(new RegExp(`^${draft.id}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:\\d+$`));
      expect(request.tenantId).toBe(owner.id);
      expect(request.ownInteractions).toHaveLength(1);
    }
    // The history travelled once (after 409 DATASET_COLD); the second ranking
    // carried only the participant's own row.
    expect(requests).toHaveLength(2);
    expect(requests[0]!.datasetInteractions).toHaveLength(2);
    expect(requests[1]).not.toHaveProperty('datasetInteractions');
    expect(cache.importedInteractionCacheStats().entries).toBeGreaterThan(0);
  });
  it('never serves a deleted experiment\'s imported history to a recreation of its id by another researcher (REVIEW-1 M1)', async () => {
    // Experiment ids are client-chosen and syncVersion restarts at 1: the
    // recreated experiment used to send the same datasetKey, and a
    // recommender (or API replica) still holding the previous incarnation's
    // history served it to the new owner's custom stages. The double here
    // keys by (experimentId, datasetKey) only — like that recommender — so
    // only the API's server-generated incarnation token can keep them apart.
    const { requests } = echoRecommender({ scope: 'experiment' });
    const { prisma } = await import('../src/lib/prisma.js');
    const researcherB = await createTestUser({ accountType: 'researcher' });
    const id = `exp-reused-${Date.now().toString(36)}`;
    const videos = [videoRow(id, 'video-1'), videoRow(id, 'video-2', { position: 1 })];
    const { draft: draftA } = await createExperiment(app, owner, { id, status: 'published' }, {
      videos,
      interactions: [interactionRow(id, 'imported-user', { interactionId: 'imp-secret', videoId: 'video-1', source: 'imported', metadata: '{"note":"SECRET-OF-A"}' })],
    });
    const epochA = (await prisma.researchExperiment.findUniqueOrThrow({ where: { id }, select: { dataEpoch: true } })).dataEpoch;
    const first = await joined(id);
    const rankA = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/code/${draftA.code}/rank`, headers: first.user.headers,
      payload: { participantId: first.participantId, limit: 2 } });
    expect(rankA.json()).toMatchObject({ fallback: false });
    expect(JSON.stringify(requests.at(-1)!.interactions)).toContain('SECRET-OF-A');

    // Deleted directly in the database: another API replica serves B, so no
    // cache of this process is told about the delete.
    await prisma.researchExperiment.delete({ where: { id } });
    const { draft: draftB } = await createExperiment(app, researcherB, { id, status: 'published' }, { videos });
    const epochB = (await prisma.researchExperiment.findUniqueOrThrow({ where: { id }, select: { dataEpoch: true } })).dataEpoch;
    expect(epochB).not.toBe(epochA);
    const second = await joined(id);
    const rankB = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/code/${draftB.code}/rank`, headers: second.user.headers,
      payload: { participantId: second.participantId, limit: 2 } });
    expect(rankB.json()).toMatchObject({ fallback: false });
    const last = requests.at(-1)!;
    expect(last.tenantId).toBe(researcherB.id);
    expect(last.datasetKey).toBe(`${id}:${epochB}:${draftB.syncVersion}`);
    expect(last.datasetKey).not.toBe(requests[0]!.datasetKey);
    expect(JSON.stringify(last.interactions)).not.toContain('SECRET-OF-A');
    expect(last.interactions).toEqual([]);
  });
});
