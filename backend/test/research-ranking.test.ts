import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, videoRow, waitFor, type ExperimentDraft } from './helpers/research.js';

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
  createdAt: string;
};

function pythonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

describe('participant ranking events and Python capacity', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let participant: TestUser;
  let draft: ExperimentDraft;
  let config: typeof import('../src/config.js')['config'];
  let capacity: typeof import('../src/modules/research/python-capacity.js');
  let originalRecommenderUrl: string;
  const participantId = 'p-rank-001';

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    participant = await createTestUser({ accountType: 'participant' });
    ({ config } = await import('../src/config.js'));
    capacity = await import('../src/modules/research/python-capacity.js');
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
      payload: { participantId },
    });
    expect(assignment.statusCode).toBe(200);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    config.RECOMMENDER_URL = originalRecommenderUrl;
    await app.close();
  });

  function rank(candidateIds = ['video-1', 'video-2', 'video-3']) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: participant.headers,
      payload: { participantId, algorithmId: 'popularity', candidateIds, limit: 3 },
    });
  }

  async function ownerEvents(): Promise<RankingEvent[]> {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: owner.headers,
    });
    expect(response.statusCode).toBe(200);
    return (response.json().database as { rankingEvents: RankingEvent[] }).rankingEvents;
  }

  it('records a python outcome, maps fail-open stage warnings to stage_errors, and keeps participant warnings generic', async () => {
    const fetchMock = vi.fn(async () => pythonResponse({
      items: [{ videoId: 'video-3', score: 0.9 }, { videoId: 'video-1', score: 0.5 }],
      warnings: ['Custom pre-filter "secret" failed for 2 candidate(s); those candidates were kept. First error: ZeroDivisionError'],
    }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await rank();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [{ videoId: 'video-3', score: 0.9 }, { videoId: 'video-1', score: 0.5 }],
      fallback: false,
      warnings: ['One or more Python ranking steps used a safe fallback.'],
    });
    expect(JSON.stringify(response.json())).not.toContain('ZeroDivisionError');

    const [event] = await ownerEvents();
    expect(event).toMatchObject({
      participantId,
      algorithmId: 'popularity',
      outcome: 'python',
      reason: 'stage_errors',
      candidateCount: 3,
      returnedCount: 2,
      source: 'participant',
    });
    expect(JSON.parse(event!.warnings)[0]).toContain('failed for 2 candidate(s)');
    expect(event!.id).toMatch(/^rank-/);
    expect(event!.latencyMs).toBeGreaterThanOrEqual(0);
    expect(new Date(event!.createdAt).getTime()).toBeGreaterThan(0);
  });

  it('records unavailable and unusable_result fallbacks', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => pythonResponse({ error: { message: 'boom' } }, 500)));
    const unavailable = await rank();
    expect(unavailable.json()).toMatchObject({ fallback: true, warnings: ['Python ranking was unavailable; the dataset order was used.'] });
    expect((unavailable.json().items as Array<{ videoId: string }>).map((item) => item.videoId)).toEqual(['video-1', 'video-2', 'video-3']);

    vi.stubGlobal('fetch', vi.fn(async () => pythonResponse({ items: [{ videoId: 'not-a-candidate', score: 1 }] })));
    const unusable = await rank();
    expect(unusable.json()).toMatchObject({ fallback: true, warnings: ['Python ranking returned an unusable result; the dataset order was used.'] });

    const events = await ownerEvents();
    expect(events.slice(0, 2).map((event) => [event.outcome, event.reason, event.returnedCount])).toEqual([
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
    const [event] = await ownerEvents();
    expect(event).toMatchObject({ outcome: 'fallback', reason: 'capacity', source: 'participant' });
    expect(JSON.parse(event!.warnings)[0]).toMatch(/busy/i);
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

    const before = await ownerEvents();
    const first = rank();
    const second = rank();
    await waitFor(async () => fetchMock.mock.calls.length === 2);
    expect(capacity.pythonRankingLoad(draft.id)).toEqual({ active: 2, waiting: 0 });

    const startedAt = Date.now();
    const third = await rank();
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

  it('hands a slot to the next waiter when one is released within the wait window', async () => {
    const experimentId = `capacity-${Date.now()}`;
    const releaseA = await capacity.acquirePythonRankingSlot(experimentId, { waitMs: 0 });
    const releaseB = await capacity.acquirePythonRankingSlot(experimentId, { waitMs: 0 });
    expect(releaseA && releaseB).toBeTruthy();
    expect(await capacity.acquirePythonRankingSlot(experimentId, { waitMs: 0 })).toBeNull();

    const waiting = capacity.acquirePythonRankingSlot(experimentId, { waitMs: 2_000 });
    expect(capacity.pythonRankingLoad(experimentId)).toEqual({ active: 2, waiting: 1 });
    releaseA!();
    const releaseC = await waiting;
    expect(releaseC).toBeTypeOf('function');
    expect(capacity.pythonRankingLoad(experimentId)).toEqual({ active: 2, waiting: 0 });

    const controller = new AbortController();
    const aborted = capacity.acquirePythonRankingSlot(experimentId, { waitMs: 5_000, signal: controller.signal });
    controller.abort();
    expect(await aborted).toBeNull();

    releaseB!();
    releaseC!();
    releaseC!(); // double release is harmless
    expect(capacity.pythonRankingLoad(experimentId)).toEqual({ active: 0, waiting: 0 });
  });

  it('never exposes ranking events to participants or the public dataset', async () => {
    const study = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    expect(study.statusCode).toBe(200);
    expect(study.json().database).not.toHaveProperty('rankingEvents');

    const shared = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/database` });
    expect(shared.statusCode).toBe(200);
    expect(shared.json().database).not.toHaveProperty('rankingEvents');

    const events = await ownerEvents();
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((event) => new Date(event.createdAt).getTime())).toEqual(
      [...events].map((event) => new Date(event.createdAt).getTime()).sort((a, b) => b - a),
    );
  });
});
