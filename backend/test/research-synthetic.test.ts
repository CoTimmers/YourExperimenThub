import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import {
  createExperiment,
  interactionRow,
  jsonResponse,
  participantUserRow,
  videoRow,
  waitFor,
  type ExperimentDraft,
} from './helpers/research.js';

const PERSONA = { id: 'persona-1', name: 'Sam', description: 'Science fan', runCount: 1 };

describe('synthetic run routes and lease', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let lease: typeof import('../src/modules/research/synthetic-lease.js');
  let runner: typeof import('../src/modules/research/synthetic-runner.js');
  let config: typeof import('../src/config.js')['config'];
  let originalConfig: { recommenderUrl: string };

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    ({ prisma } = await import('../src/lib/prisma.js'));
    lease = await import('../src/modules/research/synthetic-lease.js');
    runner = await import('../src/modules/research/synthetic-runner.js');
    ({ config } = await import('../src/config.js'));
    originalConfig = { recommenderUrl: config.RECOMMENDER_URL };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    config.RECOMMENDER_URL = originalConfig.recommenderUrl;
  });

  afterAll(async () => {
    await lease.abortActiveSyntheticRuns('Interrupted: test teardown');
    await app.close();
  });

  async function syntheticExperiment(overrides: Record<string, unknown> = {}, videoCount = 2): Promise<ExperimentDraft> {
    const { draft } = await createExperiment(app, owner, {
      participantMode: 'synthetic',
      experimentPurpose: 'training',
      openRouterModel: 'test/model',
      syntheticPersonas: [PERSONA],
      feedbackTypes: ['rating'],
      interactionDepth: 1,
      ...overrides,
    }, {
      videos: Array.from({ length: videoCount }, (_, index) => videoRow('placeholder', `video-${index + 1}`, { position: index })),
    });
    return draft;
  }

  function start(id: string, body: Record<string, unknown> = { openRouterApiKey: 'sk-test' }) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${id}/synthetic-runs`,
      headers: owner.headers,
      payload: body,
    });
  }

  async function runState(id: string) {
    return prisma.researchExperiment.findUniqueOrThrow({
      where: { id },
      select: {
        syntheticRunStatus: true,
        syntheticRunError: true,
        syntheticRunCompleted: true,
        syntheticRunTotal: true,
        syntheticRunLeaseId: true,
        syntheticRunHeartbeatAt: true,
      },
    });
  }

  async function rankingEvents(id: string): Promise<Array<Record<string, unknown>>> {
    const response = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${id}/tables/rankingEvents?limit=500`, headers: owner.headers });
    expect(response.statusCode).toBe(200);
    return response.json().items as Array<Record<string, unknown>>;
  }

  function openRouterOk() {
    const fetchMock = vi.fn(async () => jsonResponse({
      choices: [{ message: { content: JSON.stringify({ rating: 4, rationale: 'Good fit.' }) } }],
    }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('validates every precondition with 400 before claiming the run', async () => {
    const notSynthetic = await createExperiment(app, owner);
    expect((await start(notSynthetic.draft.id)).json()).toMatchObject({
      error: { code: 'VALIDATION', message: expect.stringMatching(/not configured for synthetic/) },
    });

    const noKey = await syntheticExperiment();
    const noKeyResponse = await start(noKey.id, {});
    expect(noKeyResponse.statusCode).toBe(400);
    expect(noKeyResponse.json().error.message).toBe('Enter your OpenRouter API key (this server does not provide one)');

    const noPersonas = await syntheticExperiment({ syntheticPersonas: [] });
    expect((await start(noPersonas.id)).json().error.message).toMatch(/At least one synthetic persona/);

    const noVideos = await syntheticExperiment({}, 0);
    expect((await start(noVideos.id)).json().error.message).toMatch(/no playable videos/);

    const noFeedback = await syntheticExperiment({ feedbackTypes: [] });
    expect((await start(noFeedback.id)).json().error.message).toMatch(/feedback signal/);

    const noModel = await syntheticExperiment({ openRouterModel: '' });
    expect((await start(noModel.id)).json().error.message).toMatch(/OpenRouter model/);

    // Any study may save a deeper session; a synthetic run refuses it at start.
    const tooDeep = await syntheticExperiment({ interactionDepth: 101 });
    expect((await start(tooDeep.id)).json().error.message).toMatch(/at most 100 interactions per participant/);

    for (const id of [noKey.id, noPersonas.id, noVideos.id, noFeedback.id, noModel.id, tooDeep.id]) {
      expect((await runState(id)).syntheticRunStatus).toBe('idle');
    }
  });

  it('runs to completion, persists results, and marks audit rows as persisted', async () => {
    const fetchMock = openRouterOk();
    const draft = await syntheticExperiment();
    const response = await start(draft.id);
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ status: 'queued', estimatedCalls: 1 });

    await waitFor(async () => ['completed', 'failed'].includes((await runState(draft.id)).syntheticRunStatus));
    const state = await runState(draft.id);
    expect(state).toMatchObject({ syntheticRunStatus: 'completed', syntheticRunError: '', syntheticRunCompleted: 1, syntheticRunTotal: 1, syntheticRunLeaseId: '' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const interactions = await prisma.researchExperimentInteraction.findMany({ where: { experimentId: draft.id } });
    expect(interactions.map((row) => row.eventType)).toEqual(['rating']);
    const calls = await prisma.researchExperimentSyntheticLlmCall.findMany({ where: { experimentId: draft.id } });
    expect(calls.map((row) => ({ status: row.status, resultStatus: row.resultStatus }))).toEqual([
      { status: 'completed', resultStatus: 'persisted' },
    ]);

    const rerun = await start(draft.id);
    expect(rerun.statusCode).toBe(409);
    expect(rerun.json().error.code).toBe('SYNTHETIC_RESULTS_EXIST');

    const replaced = await start(draft.id, { openRouterApiKey: 'sk-test', replaceExistingResults: true });
    expect(replaced.statusCode).toBe(202);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'completed');
  });

  it('persists a failed status when the provider answer is invalid and marks the persona run discarded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      choices: [{ message: { content: JSON.stringify({ rating: 99, rationale: 'Out of range.' }) } }],
    })));
    const draft = await syntheticExperiment();
    expect((await start(draft.id)).statusCode).toBe(202);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'failed');
    const state = await runState(draft.id);
    expect(state.syntheticRunError).not.toBe('');
    expect(state.syntheticRunLeaseId).toBe('');
    const calls = await prisma.researchExperimentSyntheticLlmCall.findMany({ where: { experimentId: draft.id } });
    expect(calls.map((row) => ({ status: row.status, resultStatus: row.resultStatus }))).toEqual([
      { status: 'invalid', resultStatus: 'discarded' },
    ]);
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: draft.id } })).toBe(0);
  });

  it('answers 409 CONFLICT for a live run and reclaims only a stale heartbeat', async () => {
    openRouterOk();
    const draft = await syntheticExperiment();
    await prisma.researchExperiment.update({
      where: { id: draft.id },
      data: { syntheticRunStatus: 'running', syntheticRunLeaseId: 'other-process', syntheticRunHeartbeatAt: new Date() },
    });
    const live = await start(draft.id);
    expect(live.statusCode).toBe(409);
    expect(live.json().error.code).toBe('CONFLICT');
    // Existing results do not mask the live run behind a replacement prompt.
    await prisma.researchExperimentInteraction.create({
      data: {
        experimentId: draft.id,
        interactionId: 'synthetic-leftover-1',
        participantId: 'synthetic-leftover',
        videoId: 'v1',
        eventType: 'view',
        rating: '',
        liked: '',
        watchTimeMs: '',
        algorithmId: '',
        rank: '',
        recommendationSetId: '',
        recommendedVideoIds: '',
        recommendationLatencyMs: '',
        textFeedback: '',
        createdAt: new Date().toISOString(),
        source: 'synthetic',
        metadata: '',
      },
    });
    const liveWithResults = await start(draft.id);
    expect(liveWithResults.json().error.code).toBe('CONFLICT');

    await prisma.researchExperiment.update({
      where: { id: draft.id },
      data: { syntheticRunHeartbeatAt: new Date(Date.now() - lease.SYNTHETIC_RUN_STALE_MS - 1_000) },
    });
    // Stale heartbeat: the run can be reclaimed (replacing the leftover results).
    const reclaimed = await start(draft.id, { openRouterApiKey: 'sk-test', replaceExistingResults: true });
    expect(reclaimed.statusCode).toBe(202);
    const claimedState = await runState(draft.id);
    expect(claimedState.syntheticRunLeaseId).not.toBe('other-process');
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'completed');
  });

  it('refuses to persist when the lease is not held by the caller', async () => {
    const fetchMock = openRouterOk();
    const draft = await syntheticExperiment();
    await prisma.researchExperiment.update({
      where: { id: draft.id },
      data: { syntheticRunStatus: 'queued', syntheticRunLeaseId: 'real-lease', syntheticRunHeartbeatAt: new Date() },
    });
    const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() } as never;
    await expect(runner.runSyntheticParticipants(draft.id, 'sk-test', logger, 'stale-lease')).rejects.toBeInstanceOf(
      lease.SyntheticRunLeaseLostError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await runState(draft.id)).toMatchObject({ syntheticRunStatus: 'queued', syntheticRunLeaseId: 'real-lease' });
    expect(await prisma.researchExperimentSyntheticLlmCall.count({ where: { experimentId: draft.id } })).toBe(0);
  });

  it('reconciles stale queued/running runs and their dangling audit rows', async () => {
    const stale = await syntheticExperiment();
    const fresh = await syntheticExperiment();
    const staleAt = new Date(Date.now() - lease.SYNTHETIC_RUN_STALE_MS - 60_000);
    await prisma.researchExperiment.update({
      where: { id: stale.id },
      data: { syntheticRunStatus: 'running', syntheticRunLeaseId: 'dead', syntheticRunHeartbeatAt: staleAt, syntheticRunCompleted: 3 },
    });
    await prisma.researchExperiment.update({
      where: { id: fresh.id },
      data: { syntheticRunStatus: 'running', syntheticRunLeaseId: 'alive', syntheticRunHeartbeatAt: new Date() },
    });
    const callRow = {
      participantId: 'synthetic-persona-1-run-4',
      personaId: 'persona-1',
      personaName: 'Sam',
      personaRun: 4,
      callType: 'video_feedback' as const,
      phase: 'training' as const,
      sequence: 1,
      videoId: 'video-1',
      recommendationSetId: '',
      model: 'test/model',
      systemPrompt: '',
      userPrompt: '',
      rawAnswer: '',
      latencyMs: 0,
    };
    await prisma.researchExperimentSyntheticLlmCall.createMany({
      data: [
        { ...callRow, experimentId: stale.id, callId: 'call-running', status: 'running', error: 'Waiting for OpenRouter response.' },
        { ...callRow, experimentId: stale.id, callId: 'call-done', status: 'completed', error: '' },
        { ...callRow, experimentId: fresh.id, callId: 'call-alive', status: 'running', error: 'Waiting for OpenRouter response.' },
      ],
    });

    expect(await lease.reconcileStaleSyntheticRuns()).toBe(1);

    const staleState = await runState(stale.id);
    expect(staleState.syntheticRunStatus).toBe('failed');
    expect(staleState.syntheticRunError).toMatch(/^Interrupted:/);
    expect(staleState.syntheticRunCompleted).toBe(3);
    expect(staleState.syntheticRunLeaseId).toBe('');
    const staleCalls = await prisma.researchExperimentSyntheticLlmCall.findMany({
      where: { experimentId: stale.id },
      orderBy: { callId: 'asc' },
    });
    expect(staleCalls.map((row) => [row.callId, row.status, row.resultStatus])).toEqual([
      ['call-done', 'completed', 'discarded'],
      ['call-running', 'failed', 'discarded'],
    ]);
    expect(staleCalls.find((row) => row.callId === 'call-running')!.error).toMatch(/^Interrupted:/);

    expect((await runState(fresh.id)).syntheticRunStatus).toBe('running');
    expect((await prisma.researchExperimentSyntheticLlmCall.findUniqueOrThrow({
      where: { experimentId_callId: { experimentId: fresh.id, callId: 'call-alive' } },
    })).status).toBe('running');
    await prisma.researchExperiment.update({
      where: { id: fresh.id },
      data: { syntheticRunStatus: 'idle', syntheticRunLeaseId: '' },
    });
  });

  it('aborts in-flight runs on shutdown and persists "Interrupted: server shutdown"', async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);
    const draft = await syntheticExperiment();
    expect((await start(draft.id)).statusCode).toBe(202);
    await waitFor(async () => fetchMock.mock.calls.length === 1);
    expect(lease.activeSyntheticRunCount()).toBeGreaterThan(0);

    await lease.abortActiveSyntheticRuns('Interrupted: server shutdown');

    expect(lease.activeSyntheticRunCount()).toBe(0);
    const state = await runState(draft.id);
    expect(state).toMatchObject({ syntheticRunStatus: 'failed', syntheticRunError: 'Interrupted: server shutdown', syntheticRunLeaseId: '' });
    const calls = await prisma.researchExperimentSyntheticLlmCall.findMany({ where: { experimentId: draft.id } });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ status: 'failed', resultStatus: 'discarded', error: 'Interrupted: server shutdown' });
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: draft.id } })).toBe(0);

    // The interrupted run can be started again right away.
    openRouterOk();
    expect((await start(draft.id)).statusCode).toBe(202);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'completed');
  });

  it('always requires the researcher\'s own OpenRouter key: the platform has none', async () => {
    openRouterOk();
    const draft = await syntheticExperiment();

    const refused = await start(draft.id, {});
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.message).toBe('Enter your OpenRouter API key (this server does not provide one)');
    expect((await runState(draft.id)).syntheticRunStatus).toBe('idle');
    const capabilities = await app.inject({ method: 'GET', url: '/api/v1/research/capabilities', headers: owner.headers });
    expect(capabilities.statusCode).toBe(200);
    expect(capabilities.json()).toEqual({
      emailDelivery: false,
      pythonProjects: false,
      environments: {
        maxEnvironments: config.RESEARCH_MAX_ENVIRONMENTS,
        maxTotalBytes: config.RESEARCH_MAX_ENVIRONMENT_TOTAL_MB * 1024 * 1024,
        maxEnvironmentBytes: config.RESEARCH_MAX_ENVIRONMENT_MB * 1024 * 1024,
        dailyComputeSeconds: config.RESEARCH_DAILY_COMPUTE_SECONDS,
      },
      // No platform video exists in this file's database.
      platformVideos: false,
    });

    const researcherRun = await start(draft.id, { openRouterApiKey: 'sk-researcher' });
    expect(researcherRun.statusCode).toBe(202);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'completed');
    const ownerView = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
    expect(ownerView.json().experiment).not.toHaveProperty('syntheticRunKeySource');

    // Only researchers may read capabilities.
    const participant = await createTestUser({ accountType: 'participant' });
    expect((await app.inject({ method: 'GET', url: '/api/v1/research/capabilities', headers: participant.headers })).statusCode).toBe(403);
  });

  it('records synthetic ranking events and stops the run when Python ranking fails', async () => {
    config.RECOMMENDER_URL = 'http://recommender.test';
    const recommenderPayload = { items: [{ videoId: 'video-2', score: 1 }, { videoId: 'video-1', score: 0.5 }] };
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).startsWith('http://recommender.test')) {
        return new Response(JSON.stringify(recommenderPayload), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return jsonResponse({ choices: [{ message: { content: JSON.stringify({ videoId: 'video-2', justification: 'Best match.' }) } }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const draft = await syntheticExperiment({ experimentPurpose: 'recommender', feedbackTypes: ['clicks'], interactionDepth: 1 });
    expect((await start(draft.id)).statusCode).toBe(202);
    await waitFor(async () => ['completed', 'failed'].includes((await runState(draft.id)).syntheticRunStatus));
    expect((await runState(draft.id)).syntheticRunStatus).toBe('completed');

    const events = await rankingEvents(draft.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      participantId: 'synthetic-persona-1-run-1',
      algorithmId: 'popularity',
      outcome: 'python',
      reason: '',
      warnings: '[]',
      candidateCount: 2,
      returnedCount: 2,
      source: 'synthetic',
    });

    // A recommender failure stops the run and leaves a fallback/unavailable event.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"message":"down"}}', { status: 503 })));
    expect((await start(draft.id, { openRouterApiKey: 'sk-test', replaceExistingResults: true })).statusCode).toBe(202);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'failed');
    expect((await runState(draft.id)).syntheticRunError).toMatch(/algorithm and filters were not bypassed/);
    const failedEvents = await rankingEvents(draft.id);
    expect(failedEvents[0]).toMatchObject({ outcome: 'fallback', reason: 'unavailable', source: 'synthetic', returnedCount: 0 });
    expect(JSON.parse(String(failedEvents[0]!.warnings))[0]).toMatch(/HTTP 503/);
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: draft.id } })).toBe(0);
  });

  it('waits for a busy recommender instead of failing the synthetic run', async () => {
    config.RECOMMENDER_URL = 'http://recommender.test';
    let recommenderCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).startsWith('http://recommender.test')) {
        recommenderCalls += 1;
        if (recommenderCalls === 1) {
          return new Response(JSON.stringify({ error: { code: 'RECOMMENDER_BUSY', message: 'busy' } }), {
            status: 503,
            headers: { 'content-type': 'application/json', 'retry-after': '1' },
          });
        }
        return new Response(JSON.stringify({ items: [{ videoId: 'video-1', score: 1 }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return jsonResponse({ choices: [{ message: { content: JSON.stringify({ videoId: 'video-1', justification: 'Only option.' }) } }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const draft = await syntheticExperiment({ experimentPurpose: 'recommender', feedbackTypes: ['clicks'], interactionDepth: 1 });
    expect((await start(draft.id)).statusCode).toBe(202);
    await waitFor(async () => ['completed', 'failed'].includes((await runState(draft.id)).syntheticRunStatus), { timeoutMs: 15_000 });
    expect(await runState(draft.id)).toMatchObject({ syntheticRunStatus: 'completed', syntheticRunError: '' });
    expect(recommenderCalls).toBe(2);
    const events = await rankingEvents(draft.id);
    expect(events.map((event) => [event.outcome, event.reason])).toEqual([['python', '']]);
  });

  it('reports resultStatus in the owner activity feed and refuses it to strangers', async () => {
    openRouterOk();
    const draft = await syntheticExperiment();
    await start(draft.id);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'completed');

    const activity = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/synthetic-activity`,
      headers: owner.headers,
    });
    expect(activity.statusCode).toBe(200);
    expect(activity.json()).toMatchObject({
      status: 'completed',
      completed: 1,
      total: 1,
      callCount: 1,
      calls: [expect.objectContaining({ status: 'completed', resultStatus: 'persisted' })],
    });

    const stranger = await createTestUser({ accountType: 'researcher' });
    const hidden = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/synthetic-activity`,
      headers: stranger.headers,
    });
    expect(hidden.statusCode).toBe(404);
  });

  it('refuses duplicate persona ids and too many persona runs at save time (C17)', async () => {
    const { experimentDraft, putExperiment } = await import('./helpers/research.js');
    const duplicate = [PERSONA, { ...PERSONA, name: 'Other' }];
    const saved = await putExperiment(app, owner, experimentDraft({ participantMode: 'synthetic', syntheticPersonas: duplicate }));
    expect(saved.statusCode).toBe(400);
    expect(saved.json().error.message).toMatch(/persona ids must be unique/);

    const tooManyRuns = Array.from({ length: 6 }, (_, index) => ({ ...PERSONA, id: `p-${index}`, runCount: 100 }));
    const refused = await putExperiment(app, owner, experimentDraft({ participantMode: 'synthetic', syntheticPersonas: tooManyRuns }));
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.message).toMatch(/at most 500 total persona runs/);
  });

  it('validates non-empty prompt templates at save time; an empty prompt uses the default template', async () => {
    const { experimentDraft, putExperiment } = await import('./helpers/research.js');
    const synthetic = (prompts: Record<string, string>) => experimentDraft({
      participantMode: 'synthetic',
      experimentPurpose: 'training',
      syntheticPersonas: [PERSONA],
      ...prompts,
    });
    expect((await putExperiment(app, owner, synthetic({}))).statusCode).toBe(200);

    const plainText = await putExperiment(app, owner, synthetic({ syntheticSystemPrompt: 'Be a curious viewer.' }));
    expect(plainText.statusCode).toBe(400);
    expect(plainText.json().error.message).toMatch(/^experiment\.syntheticSystemPrompt: The system prompt must keep the Task: section/);

    const template = [
      'System role:', 'You are {{persona_name}}: {{persona_description}}.',
      'Task:', 'Watch.', 'Input:', 'Videos.', 'Instructions:', 'Stay in character.', 'Output:', 'JSON.',
    ].join('\n');
    expect((await putExperiment(app, owner, synthetic({ syntheticSystemPrompt: template }))).statusCode).toBe(200);
  });

  it('replaces only synthetic rows on a rerun and keeps imported rows named synthetic-… (C17)', async () => {
    openRouterOk();
    const { draft } = await createExperiment(app, owner, {
      participantMode: 'synthetic',
      experimentPurpose: 'training',
      openRouterModel: 'test/model',
      syntheticPersonas: [{ ...PERSONA, runCount: 2 }],
      feedbackTypes: ['rating'],
      interactionDepth: 1,
    }, {
      videos: [videoRow('placeholder', 'video-1')],
      users: [participantUserRow('placeholder', 'synthetic-imported-user', { source: 'imported' })],
      interactions: [interactionRow('placeholder', 'synthetic-imported-user', { interactionId: 'synthetic-imported-1', source: 'imported', videoId: 'video-1' })],
    });
    expect((await start(draft.id)).statusCode).toBe(202);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'completed');
    expect(await prisma.researchExperimentUser.count({ where: { experimentId: draft.id, source: 'synthetic' } })).toBe(2);
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).participantCount).toBe(2);

    // The rerun has one persona run: the stale second user must go.
    await prisma.researchExperiment.update({ where: { id: draft.id }, data: { syntheticPersonas: [PERSONA] } });
    expect((await start(draft.id, { openRouterApiKey: 'sk-test', replaceExistingResults: true })).statusCode).toBe(202);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'completed');
    expect((await prisma.researchExperimentUser.findMany({ where: { experimentId: draft.id }, orderBy: { participantId: 'asc' } }))
      .map((row) => [row.participantId, row.source])).toEqual([
      ['synthetic-imported-user', 'imported'],
      ['synthetic-persona-1-run-1', 'synthetic'],
    ]);
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: draft.id, interactionId: 'synthetic-imported-1' } })).toBe(1);
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).participantCount).toBe(1);
  });

  it('keeps the participant count of the persona runs a failed run committed (C17)', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? jsonResponse({ choices: [{ message: { content: JSON.stringify({ rating: 4, rationale: 'Good fit.' }) } }] })
        : jsonResponse({ choices: [{ message: { content: 'not json at all' } }] });
    }));
    const draft = await syntheticExperiment({ syntheticPersonas: [{ ...PERSONA, runCount: 2 }] });
    expect((await start(draft.id)).statusCode).toBe(202);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'failed');
    const row = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row).toMatchObject({ syntheticRunCompleted: 1, participantCount: 1 });
    expect(await prisma.researchExperimentUser.count({ where: { experimentId: draft.id, source: 'synthetic' } })).toBe(1);
  });

  it('refuses a run whose participant ids collide with imported participants', async () => {
    openRouterOk();
    const { draft } = await createExperiment(app, owner, {
      participantMode: 'synthetic',
      experimentPurpose: 'training',
      openRouterModel: 'test/model',
      syntheticPersonas: [PERSONA],
      feedbackTypes: ['rating'],
      interactionDepth: 1,
    }, {
      videos: [videoRow('placeholder', 'video-1')],
      users: [participantUserRow('placeholder', 'synthetic-persona-1-run-1', { source: 'imported' })],
    });
    const refused = await start(draft.id);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.message).toMatch(/collide with imported participants \(synthetic-persona-1-run-1\)/);
  });

  it('clears synthetic results so the structure can change again, never while a run is live (REVIEW-1 L3)', async () => {
    openRouterOk();
    const videos = [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 })];
    const { draft } = await createExperiment(app, owner, {
      participantMode: 'synthetic',
      experimentPurpose: 'training',
      openRouterModel: 'test/model',
      syntheticPersonas: [{ ...PERSONA, runCount: 2 }],
      feedbackTypes: ['rating'],
      interactionDepth: 1,
    }, {
      videos,
      users: [participantUserRow('placeholder', 'imported-kept-row')],
      interactions: [interactionRow('placeholder', 'imported-kept-row', { interactionId: 'imported-kept-1', source: 'imported', videoId: 'video-1' })],
    });
    expect((await start(draft.id)).statusCode).toBe(202);
    await waitFor(async () => (await runState(draft.id)).syntheticRunStatus === 'completed');
    await prisma.researchExperimentRankingEvent.create({
      data: {
        id: `rank-synthetic-${draft.id}`, experimentId: draft.id, participantId: 'synthetic-persona-1-run-1', algorithmId: 'data-collection',
        outcome: 'python', candidateCount: 1, returnedCount: 1, latencyMs: 1, source: 'synthetic',
      },
    });
    const { syncVersion } = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } });
    const { putExperiment, experimentDatabase } = await import('./helpers/research.js');
    const structural = () => putExperiment(app, owner, { ...draft, syncVersion }, experimentDatabase(draft, {
      videos: [videos[0]],
      users: [participantUserRow('placeholder', 'imported-kept-row')],
      interactions: [interactionRow('placeholder', 'imported-kept-row', { interactionId: 'imported-kept-1', source: 'imported', videoId: 'video-1' })],
    }));
    // The run's results lock the structure.
    const locked = await structural();
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error.code).toBe('EXPERIMENT_LOCKED');

    const clear = (user: TestUser = owner) => app.inject({
      method: 'DELETE', url: `/api/v1/research/experiments/${draft.id}/synthetic-results`, headers: user.headers,
    });
    // Never while a run owns the results.
    await prisma.researchExperiment.update({ where: { id: draft.id }, data: { syntheticRunStatus: 'queued' } });
    const active = await clear();
    expect(active.statusCode).toBe(409);
    expect(active.json().error.code).toBe('SYNTHETIC_RUN_ACTIVE');
    await prisma.researchExperiment.update({ where: { id: draft.id }, data: { syntheticRunStatus: 'completed' } });
    // Owner only.
    expect((await clear(await createTestUser({ accountType: 'researcher' }))).statusCode).toBe(404);
    expect((await clear(await createTestUser({ accountType: 'participant' }))).statusCode).toBe(403);

    const llmCalls = await prisma.researchExperimentSyntheticLlmCall.count({ where: { experimentId: draft.id } });
    expect(llmCalls).toBeGreaterThan(0);
    const cleared = await clear();
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json()).toEqual({
      deleted: { users: 2, interactions: expect.any(Number), questionnaireResponses: 0, syntheticLlmCalls: llmCalls, rankingEvents: 1 },
      locked: false,
    });
    expect(cleared.json().deleted.interactions).toBeGreaterThan(0);
    // Imports stay; run state and counts are reset.
    expect((await prisma.researchExperimentUser.findMany({ where: { experimentId: draft.id } })).map((row) => row.participantId))
      .toEqual(['imported-kept-row']);
    expect((await prisma.researchExperimentInteraction.findMany({ where: { experimentId: draft.id } })).map((row) => row.interactionId))
      .toEqual(['imported-kept-1']);
    expect(await prisma.researchExperimentRankingEvent.count({ where: { experimentId: draft.id } })).toBe(0);
    expect(await runState(draft.id)).toMatchObject({ syntheticRunStatus: 'idle', syntheticRunCompleted: 0, syntheticRunTotal: 0, syntheticRunError: '' });
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).participantCount).toBe(0);
    // The structure can change again.
    const saved = await structural();
    expect(saved.statusCode, saved.body).toBe(200);
  });
});
