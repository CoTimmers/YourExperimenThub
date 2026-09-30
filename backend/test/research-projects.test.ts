import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, experimentDraft, putExperiment, videoRow, waitFor, type ExperimentDraft } from './helpers/research.js';
import { FAKE_EXECUTOR_URL, FakeExecutor, configureFakeExecutor, executorError, jsonResponse } from './helpers/executor.js';

const ENTRY = 'import numpy as np\n\nclass Recommender:\n    SECRET_MARKER = "proj-secret-91af"\n    def rank(self, request):\n        return {c["videoId"]: float(i) for i, c in enumerate(request["candidates"])}\n';
const PROJECT = { 'recommender.py': ENTRY, 'lib/features.py': 'def f(x):\n    return x\n' };
const PERSONA = { id: 'persona-1', name: 'Sam', description: 'Science fan', runCount: 1 };

type RankingEvent = { outcome: string; reason: string; warnings: string; source: string; returnedCount: number; algorithmId: string };

describe('Python project experiments (contract P5)', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let other: TestUser;
  let participant: TestUser;
  let config: typeof import('../src/config.js')['config'];
  let environments: typeof import('../src/modules/research/environments.js');
  let projectRanking: typeof import('../src/modules/research/project-ranking.js');
  let lease: typeof import('../src/modules/research/synthetic-lease.js');
  let guards: typeof import('../src/modules/research/rank-guard.js');
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let fake: FakeExecutor;
  let previous: { EXECUTOR_URL: string; EXECUTOR_TOKEN: string };
  let originalCompute: number;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    other = await createTestUser({ accountType: 'researcher' });
    participant = await createTestUser({ accountType: 'participant' });
    ({ config } = await import('../src/config.js'));
    environments = await import('../src/modules/research/environments.js');
    projectRanking = await import('../src/modules/research/project-ranking.js');
    lease = await import('../src/modules/research/synthetic-lease.js');
    guards = await import('../src/modules/research/rank-guard.js');
    ({ prisma } = await import('../src/lib/prisma.js'));
    previous = configureFakeExecutor(config);
    originalCompute = config.RESEARCH_DAILY_COMPUTE_SECONDS;
    // Several tests below create environments for the same owner.
    config.RESEARCH_MAX_ENVIRONMENTS = 20;
  });

  beforeEach(() => {
    fake = new FakeExecutor();
    vi.stubGlobal('fetch', fake.fetch);
    environments.resetExecutorCaches();
    projectRanking.resetFailedProjectStarts();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    configureFakeExecutor(config);
    config.RESEARCH_DAILY_COMPUTE_SECONDS = originalCompute;
  });

  afterAll(async () => {
    await lease.abortActiveSyntheticRuns('Interrupted: test teardown');
    Object.assign(config, previous);
    config.RESEARCH_MAX_ENVIRONMENTS = 3;
    await app.close();
  });

  const projectDraft = (overrides: Record<string, unknown> = {}) => ({
    algorithms: [],
    customAlgorithmMode: 'project',
    customAlgorithmName: 'my-project',
    customProjectFiles: PROJECT,
    ...overrides,
  });

  async function readyEnvironment(user: TestUser, requirements = 'requests==2.32.3'): Promise<{ id: string }> {
    const created = await app.inject({ method: 'POST', url: '/api/v1/research/environments', headers: user.headers, payload: { name: 'Env', baseId: 'scientific-cpu-1', requirements } });
    expect(created.statusCode, created.body).toBe(202);
    const environment = created.json().environment as { id: string; status: string };
    if (environment.status !== 'ready') {
      fake.completeBuild([...fake.builds.values()].at(-1)!.buildId);
      await prisma.researchEnvironment.update({ where: { id: environment.id }, data: { refreshedAt: new Date(0) } });
      const refreshed = await app.inject({ method: 'GET', url: `/api/v1/research/environments/${environment.id}`, headers: user.headers });
      expect(refreshed.json().environment.status).toBe('ready');
    }
    return environment;
  }

  async function ownerEvents(experimentId: string, user = owner): Promise<RankingEvent[]> {
    const response = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${experimentId}/tables/rankingEvents?limit=500`, headers: user.headers });
    expect(response.statusCode).toBe(200);
    return response.json().items as RankingEvent[];
  }

  async function computeMs(ownerId: string): Promise<number> {
    const rows = await prisma.researchComputeUsage.findMany({ where: { ownerId } });
    return rows.reduce((sum, row) => sum + row.cpuMs, 0);
  }

  describe('drafts', () => {
    it('round-trips project fields for the owner only', async () => {
      const { draft } = await createExperiment(app, owner, projectDraft({ status: 'published', shareData: true, shareAlgorithm: true }), {
        videos: [videoRow('placeholder', 'video-1')],
      });
      const mine = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
      expect(mine.json().experiment).toMatchObject({
        customAlgorithmMode: 'project',
        customAlgorithmName: 'my-project',
        customProjectFiles: PROJECT,
        customProjectEnvironmentId: '',
      });
      const listed = await app.inject({ method: 'GET', url: '/api/v1/research/experiments/mine', headers: owner.headers });
      expect((listed.json().items as Array<{ id: string; customProjectFiles: unknown }>).find((item) => item.id === draft.id)!.customProjectFiles).toEqual(PROJECT);

      const viewer = await createTestUser({ accountType: 'researcher' });
      for (const [url, headers] of [
        [`/api/v1/research/experiments/code/${draft.code}`, participant.headers],
        [`/api/v1/research/shared-datasets/${draft.id}/database`, viewer.headers],
      ] as const) {
        const response = await app.inject({ method: 'GET', url, headers });
        expect(response.statusCode, url).toBe(200);
        expect(response.json().experiment, url).toMatchObject({ customAlgorithmMode: 'project', customAlgorithmName: 'my-project', customProjectFiles: {}, customProjectEnvironmentId: '' });
        expect(response.body, url).not.toContain('proj-secret-91af');
        expect(response.body, url).not.toContain('lib/features.py');
      }
    });

    it('validates project drafts and the feature switch', async () => {
      const save = async (overrides: Record<string, unknown>) => {
        const draft = { ...(await import('./helpers/research.js')).experimentDraft(projectDraft(overrides)) };
        return putExperiment(app, owner, draft);
      };
      expect((await save({ customProjectFiles: { 'lib/x.py': 'x' } })).json().error.message).toMatch(/recommender\.py/);
      expect((await save({ customProjectFiles: { ...PROJECT, '../escape.py': 'x' } })).json().error.message).toMatch(/customProjectFiles/);
      expect((await save({ customAlgorithmMode: 'nope' })).statusCode).toBe(400);
      expect((await save({ customProjectEnvironmentId: 'env-does-not-exist' })).json().error).toEqual({ code: 'VALIDATION', message: 'customProjectEnvironmentId: Unknown environment' });
      const foreign = await readyEnvironment(other);
      expect((await save({ customProjectEnvironmentId: foreign.id })).json().error.message).toBe('customProjectEnvironmentId: Unknown environment');
      // Function mode ignores project fields; the quick-function pairing rule still applies.
      expect((await save({ customAlgorithmMode: 'function', customProjectFiles: {} })).json().error.message).toMatch(/customAlgorithmCode/);

      config.EXECUTOR_URL = '';
      expect((await save({})).json().error).toEqual({ code: 'VALIDATION', message: 'Python projects are not enabled on this server' });
      // A function-mode draft (or an empty project toggle) is unaffected.
      expect((await save({ algorithms: ['popularity'], customAlgorithmMode: 'function', customAlgorithmName: '', customProjectFiles: {} })).statusCode).toBe(200);
      expect((await save({ algorithms: ['popularity'], customAlgorithmName: '', customProjectFiles: {} })).statusCode).toBe(200);
    });

    it('lets drafts reference a building environment but requires a ready one to publish', async () => {
      const created = await app.inject({ method: 'POST', url: '/api/v1/research/environments', headers: owner.headers, payload: { name: 'Slow', baseId: 'scientific-cpu-1', requirements: 'httpx==0.27.2' } });
      const environment = created.json().environment as { id: string };
      const { draft } = await createExperiment(app, owner, projectDraft({ customProjectEnvironmentId: environment.id }));

      const publish = await app.inject({ method: 'PATCH', url: `/api/v1/research/experiments/${draft.id}`, headers: owner.headers, payload: { status: 'published' } });
      expect(publish.statusCode).toBe(400);
      expect(publish.json().error.message).toMatch(/"Slow" is not ready \(status: building\)/);
      // A save never publishes (the status changes through PATCH only), so it does not check readiness either.
      const direct = await putExperiment(app, owner, { ...draft, status: 'published' });
      expect(direct.statusCode, direct.body).toBe(200);
      expect(direct.json()).toMatchObject({ status: 'draft' });
      // Creating a study published right away still requires a ready environment.
      const createdPublished = await putExperiment(app, owner, experimentDraft(projectDraft({ status: 'published', customProjectEnvironmentId: environment.id })));
      expect(createdPublished.statusCode).toBe(400);
      expect(createdPublished.json().error.message).toMatch(/not ready/);

      fake.completeBuild([...fake.builds.values()].at(-1)!.buildId);
      await prisma.researchEnvironment.update({ where: { id: environment.id }, data: { refreshedAt: new Date(0) } });
      await app.inject({ method: 'GET', url: `/api/v1/research/environments/${environment.id}`, headers: owner.headers });
      const published = await app.inject({ method: 'PATCH', url: `/api/v1/research/experiments/${draft.id}`, headers: owner.headers, payload: { status: 'published' } });
      expect(published.statusCode).toBe(200);
      expect(published.json().experiment).toMatchObject({ status: 'published', customProjectEnvironmentId: environment.id });
    });

    it('stops warm sandboxes when a project experiment is saved, archived or deleted', async () => {
      const { draft } = await createExperiment(app, owner, projectDraft());
      const sandboxDeletes = () => fake.callsTo('DELETE', `/sandboxes/${draft.id}`).length;
      expect(sandboxDeletes()).toBe(0);
      expect((await putExperiment(app, owner, { ...draft, customProjectFiles: { ...PROJECT, 'lib/features.py': 'def f(x): return 2 * x' } })).statusCode).toBe(200);
      await waitFor(async () => sandboxDeletes() === 1);
      expect((await app.inject({ method: 'PATCH', url: `/api/v1/research/experiments/${draft.id}`, headers: owner.headers, payload: { status: 'archived' } })).statusCode).toBe(200);
      await waitFor(async () => sandboxDeletes() === 2);
      expect((await app.inject({ method: 'DELETE', url: `/api/v1/research/experiments/${draft.id}`, headers: owner.headers })).statusCode).toBe(204);
      await waitFor(async () => sandboxDeletes() === 3);
      // A save that fails on the executor side never fails the request.
      fake.overrides.deleteSandboxes = () => { throw new TypeError('down'); };
      const { draft: another } = await createExperiment(app, owner, projectDraft());
      expect((await putExperiment(app, owner, { ...another, name: 'Renamed' })).statusCode).toBe(200);
    });
  });

  describe('POST /research/projects/validate', () => {
    const validate = (user: TestUser, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/v1/research/projects/validate', headers: user.headers, payload });

    it('runs the project against the built-in sample on the base image', async () => {
      const user = await createTestUser({ accountType: 'researcher' });
      const response = await validate(user, { files: PROJECT, environmentId: '' });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        valid: true,
        ranking: expect.arrayContaining([{ videoId: 'sample-video-1', score: 1 }]),
        output: 'fit on 8 videos',
        durationMs: 250,
        cpuMs: 180,
        sample: { source: 'builtin', videos: 8, candidates: 8, interactions: 12 },
      });
      const call = fake.callsTo('POST', '/projects/validate')[0]!;
      // Contract C19: the validating researcher is the executor tenant.
      expect(call.body).toMatchObject({ tenantId: user.id, imageTag: null, baseId: 'scientific-cpu-1', files: PROJECT });
      expect(call.body.dataset.videos).toHaveLength(8);
      expect(call.body.dataset.videos[0]).toMatchObject({ videoId: 'sample-video-1', position: 1, tags: ['science', 'physics', 'light'] });
      expect(call.body.request).toMatchObject({ participantId: 'validation-participant', algorithmId: 'project', limit: 8 });
      expect(call.body.request.candidates).toHaveLength(8);
      await waitFor(async () => (await computeMs(user.id)) === 180);
    });

    it('samples an owned experiment, reports invalid projects, and enforces ownership and readiness', async () => {
      const { draft } = await createExperiment(app, owner, projectDraft(), {
        videos: [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 }), videoRow('placeholder', 'video-3', { position: 2, playable: false })],
      });
      const environment = await readyEnvironment(owner);
      // The real executor's failure shape: traceback string + location object.
      fake.overrides.validate = (body) => ({
        valid: false,
        stage: 'rank',
        error: `KeyError: 'videoId' (${body.request.candidates.length} candidates)`,
        traceback: 'File "recommender.py", line 12, in rank\nKeyError: \'videoId\'',
        location: { file: 'recommender.py', line: 12, function: 'rank' },
        output: 'Traceback...',
        durationMs: 90,
        cpuMs: 0,
      });
      const response = await validate(owner, { files: PROJECT, environmentId: environment.id, experimentId: draft.id });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        valid: false,
        stage: 'rank',
        error: "KeyError: 'videoId' (2 candidates)",
        traceback: 'File "recommender.py", line 12, in rank\nKeyError: \'videoId\'',
        location: 'recommender.py:12 (in rank)',
        output: 'Traceback...',
        durationMs: 90,
        cpuMs: 0,
        sample: { source: 'experiment', videos: 2, candidates: 2, interactions: 0 },
      });
      const call = fake.callsTo('POST', '/projects/validate')[0]!;
      expect(call.body).toMatchObject({ baseId: 'scientific-cpu-1', request: { algorithmId: 'my-project', limit: 2 } });
      expect(call.body.imageTag).toMatch(/^yeh-env:/);
      expect(call.body.dataset.videos.map((video: { videoId: string }) => video.videoId)).toEqual(['video-1', 'video-2']);
      // Wall time is charged when the executor reports no CPU time.
      await waitFor(async () => (await computeMs(owner.id)) >= 90);
      // A failure outside the project's files carries location null.
      fake.overrides.validate = () => ({ valid: false, stage: 'load', error: 'ModuleNotFoundError: No module named \'lightfm\'', traceback: '', location: null, output: '', durationMs: 40, cpuMs: 40 });
      const importFailure = await validate(owner, { files: PROJECT, environmentId: environment.id });
      expect(importFailure.statusCode).toBe(200);
      expect(importFailure.json()).toMatchObject({ valid: false, stage: 'load' });
      expect(importFailure.json()).not.toHaveProperty('location');

      expect((await validate(other, { files: PROJECT, environmentId: environment.id })).statusCode).toBe(404);
      expect((await validate(other, { files: PROJECT, environmentId: '', experimentId: draft.id })).statusCode).toBe(404);
      expect((await validate(owner, { files: { 'lib/x.py': 'x' }, environmentId: '' })).json().error.message).toMatch(/recommender\.py/);
      const building = (await app.inject({ method: 'POST', url: '/api/v1/research/environments', headers: owner.headers, payload: { name: 'B', baseId: 'scientific-cpu-1', requirements: 'anyio==4.6.0' } })).json().environment as { id: string };
      const notReady = await validate(owner, { files: PROJECT, environmentId: building.id });
      expect(notReady.statusCode).toBe(409);
      expect(notReady.json().error.message).toMatch(/not ready yet \(status: building\)/);
    });

    it('maps executor conditions and the compute budget', async () => {
      const user = await createTestUser({ accountType: 'researcher' });
      fake.overrides.validate = () => executorError(503, 'EXECUTOR_BUSY', 'busy', {}, { 'retry-after': '3' });
      const busy = await validate(user, { files: PROJECT, environmentId: '' });
      expect(busy.json().error).toMatchObject({ code: 'EXECUTOR_BUSY' });
      expect(busy.headers['retry-after']).toBe('3');
      fake.overrides.validate = () => executorError(503, 'RUNTIME_UNVERIFIED', 'The sandbox runtime has not proven its isolation', {}, { 'retry-after': '30' });
      const unverified = await validate(user, { files: PROJECT, environmentId: '' });
      expect(unverified.statusCode).toBe(503);
      expect(unverified.headers['retry-after']).toBe('30');
      expect(unverified.json().error).toMatchObject({ code: 'RUNTIME_UNVERIFIED', message: expect.stringMatching(/^Project validation was refused/) });
      // Other 503 conditions (e.g. the base image still building) stay EXECUTOR_UNAVAILABLE.
      fake.overrides.validate = () => executorError(503, 'BASE_NOT_READY', 'The sandbox base image is not ready yet.');
      expect((await validate(user, { files: PROJECT, environmentId: '' })).json().error.code).toBe('EXECUTOR_UNAVAILABLE');
      fake.overrides.validate = () => executorError(504, 'TIMEOUT', 'validation exceeded 90 s');
      const timeout = await validate(user, { files: PROJECT, environmentId: '' });
      expect(timeout.statusCode).toBe(503);
      expect(timeout.json().error).toMatchObject({ code: 'EXECUTOR_UNAVAILABLE', message: expect.stringMatching(/did not finish in time/) });
      fake.overrides.validate = () => executorError(400, 'VALIDATION', 'recommender.py must define class Recommender');
      expect((await validate(user, { files: PROJECT, environmentId: '' })).json().error).toEqual({ code: 'VALIDATION', message: 'recommender.py must define class Recommender' });

      config.RESEARCH_DAILY_COMPUTE_SECONDS = 0;
      const exhausted = await validate(user, { files: PROJECT, environmentId: '' });
      expect(exhausted.statusCode).toBe(409);
      expect(exhausted.json().error.code).toBe('COMPUTE_QUOTA_EXCEEDED');
    });
  });

  describe('participant ranking', () => {
    let draft: ExperimentDraft;
    let participantId: string;

    beforeAll(async () => {
      fake = new FakeExecutor();
      vi.stubGlobal('fetch', fake.fetch);
      ({ draft } = await createExperiment(app, owner, projectDraft({ status: 'published' }), {
        videos: [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 }), videoRow('placeholder', 'video-3', { position: 2 })],
        interactions: [{
          experimentId: 'placeholder', interactionId: 'imp-1', userId: 'u1', videoId: 'video-2', eventType: 'rating', rating: '5', liked: '', watchTimeMs: '',
          algorithmId: '', rank: '', recommendationSetId: '', recommendedVideoIds: '', recommendationLatencyMs: '', textFeedback: '',
          createdAt: '2025-01-01T00:00:00.000Z', source: 'imported', metadata: '',
        }],
      }));
      const assignment = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: {} });
      expect(assignment.json()).toMatchObject({ algorithmId: 'my-project', assignmentSource: 'single' });
      participantId = assignment.json().participantId;
    });

    beforeEach(() => {
      guards.resetParticipantRankingGuards();
    });

    const rank = () => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: participant.headers,
      payload: { participantId, algorithmId: 'my-project', candidateIds: ['video-1', 'video-2', 'video-3'], limit: 2 },
    });

    it('ranks through the executor, resending files and dataset once on SANDBOX_COLD', async () => {
      let coldCalls = 0;
      fake.overrides.rank = (body) => {
        if (!body.files) return executorError(409, 'SANDBOX_COLD', 'cold');
        coldCalls += 1;
        return { ranking: [{ videoId: 'video-1', score: 0.2 }, { videoId: 'video-3', score: 0.9 }, { videoId: 'video-2', score: 0.5 }, { videoId: 'not-a-candidate', score: 5 }], warm: false, durationMs: 700, cpuMs: 600, fitMs: 4_000 };
      };
      const response = await rank();
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({
        slateId: expect.any(String),
        algorithmId: 'my-project',
        items: [{ videoId: 'video-3', score: 0.9 }, { videoId: 'video-2', score: 0.5 }],
        fallback: false,
        warnings: ['Unrecognized or duplicate recommendation IDs were removed.'],
      });
      const calls = fake.callsTo('POST', '/rank');
      expect(calls).toHaveLength(2);
      // Contract C19: the experiment owner is the executor tenant.
      // datasetVersion = the experiment's data version: server-generated incarnation token + syncVersion.
      const { dataEpoch } = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id }, select: { dataEpoch: true } });
      expect(calls[0]!.body).toMatchObject({ tenantId: owner.id, experimentId: draft.id, imageTag: null, baseId: 'scientific-cpu-1', datasetVersion: `${dataEpoch}:${draft.syncVersion}` });
      expect(calls[0]!.body.projectHash).toMatch(/^[0-9a-f]{64}$/);
      expect(calls[0]!.body).not.toHaveProperty('files');
      expect(calls[0]!.body).not.toHaveProperty('dataset');
      expect(calls[0]!.body.request).toMatchObject({ participantId, algorithmId: 'my-project', limit: 2 });
      expect(calls[0]!.body.request.candidates.map((candidate: { videoId: string }) => candidate.videoId)).toEqual(['video-1', 'video-2', 'video-3']);
      expect(calls[0]!.body.request.interactions).toEqual([expect.objectContaining({ userId: 'u1', videoId: 'video-2', rating: '5' })]);
      expect(calls[1]!.body.files).toEqual(PROJECT);
      expect(calls[1]!.body.dataset.videos.map((video: { videoId: string; position: number }) => [video.videoId, video.position])).toEqual([['video-1', 1], ['video-2', 2], ['video-3', 3]]);
      expect(calls[1]!.body.dataset.interactions).toHaveLength(1);
      expect(coldCalls).toBe(1);

      const [event] = await ownerEvents(draft.id);
      expect(event).toMatchObject({ outcome: 'python', reason: '', source: 'participant', algorithmId: 'my-project', returnedCount: 2 });
      // Fits are charged to the owner's budget even though participant ranking is not.
      await waitFor(async () => (await computeMs(owner.id)) >= 4_000);

      // A warm sandbox answers the first call.
      fake.overrides.rank = undefined;
      fake.warm.add(`${draft.id}:${calls[0]!.body.projectHash}:base:${dataEpoch}:${draft.syncVersion}`);
      expect((await rank()).json()).toMatchObject({ fallback: false, items: [{ videoId: 'video-3' }, { videoId: 'video-2' }] });
      expect(fake.callsTo('POST', '/rank')).toHaveLength(3);
    });

    it('falls back generically on PROJECT_ERROR and records project_error for the owner', async () => {
      fake.overrides.rank = () => executorError(422, 'PROJECT_ERROR', 'ZeroDivisionError: division by zero in rank()', { stage: 'rank' });
      const response = await rank();
      expect(response.json()).toEqual({
        slateId: expect.any(String),
        algorithmId: 'my-project',
        items: [{ videoId: 'video-1' }, { videoId: 'video-2' }],
        fallback: true,
        warnings: ['Python ranking failed; the dataset order was used.'],
      });
      expect(response.body).not.toContain('ZeroDivisionError');
      const [event] = await ownerEvents(draft.id);
      expect(event).toMatchObject({ outcome: 'fallback', reason: 'project_error', source: 'participant', returnedCount: 2 });
      expect(JSON.parse(event!.warnings)[0]).toBe('[rank] ZeroDivisionError: division by zero in rank()');
    });

    it('charges a failed sandbox start and does not restart it for every request', async () => {
      let coldCalls = 0;
      fake.overrides.rank = async (body) => {
        if (!body.files) return executorError(409, 'SANDBOX_COLD', 'cold');
        coldCalls += 1;
        // The start's wall time is what gets charged: make it measurable (an
        // in-process fake can answer within the same millisecond).
        await new Promise((resolve) => setTimeout(resolve, 5));
        return executorError(422, 'PROJECT_ERROR', "ImportError: cannot import name 'x'", { stage: 'load' });
      };
      const before = await computeMs(owner.id);
      expect((await rank()).json()).toMatchObject({ fallback: true, warnings: ['Python ranking failed; the dataset order was used.'] });
      expect((await rank()).json()).toMatchObject({ fallback: true, warnings: ['Python ranking failed; the dataset order was used.'] });
      // The second request fell back without calling the executor again.
      expect(coldCalls).toBe(1);
      expect(fake.callsTo('POST', '/rank')).toHaveLength(2);
      const events = await ownerEvents(draft.id);
      expect(events.slice(0, 2).map((event) => event.reason)).toEqual(['project_error', 'project_error']);
      // The failed start's wall time is charged to the owner.
      await waitFor(async () => (await computeMs(owner.id)) > before);
      fake.overrides.rank = undefined;
    });

    it('maps EXECUTOR_BUSY to capacity and outages to unavailable', async () => {
      fake.overrides.rank = () => executorError(503, 'EXECUTOR_BUSY', 'at capacity', {}, { 'retry-after': '1' });
      expect((await rank()).json()).toMatchObject({ fallback: true, warnings: ['Python ranking is busy; the dataset order was used.'] });
      expect((await ownerEvents(draft.id))[0]).toMatchObject({ outcome: 'fallback', reason: 'capacity' });

      fake.overrides.rank = () => executorError(504, 'TIMEOUT', 'rank exceeded 5 s');
      expect((await rank()).json()).toMatchObject({ fallback: true, warnings: ['Python ranking was unavailable; the dataset order was used.'] });
      expect((await ownerEvents(draft.id))[0]).toMatchObject({ outcome: 'fallback', reason: 'unavailable' });

      // An unverified runtime is an outage for participants; the owner's event says which.
      fake.overrides.rank = () => executorError(503, 'RUNTIME_UNVERIFIED', 'canary pending', {}, { 'retry-after': '30' });
      expect((await rank()).json()).toMatchObject({ fallback: true, warnings: ['Python ranking was unavailable; the dataset order was used.'] });
      const unverified = (await ownerEvents(draft.id))[0]!;
      expect(unverified).toMatchObject({ outcome: 'fallback', reason: 'unavailable' });
      expect(JSON.parse(unverified.warnings)[0]).toMatch(/has not verified its runtime isolation/);

      fake.overrides.rank = () => { throw new TypeError('connection refused'); };
      expect((await rank()).json()).toMatchObject({ fallback: true });
      expect(JSON.parse((await ownerEvents(draft.id))[0]!.warnings)[0]).toMatch(/could not be reached/);

      // The project excluded every candidate: an empty (valid) result.
      fake.overrides.rank = () => ({ ranking: [], warm: true, durationMs: 1, cpuMs: 1 });
      expect((await rank()).json()).toMatchObject({ items: [], fallback: false, warnings: [] });
      // Only unknown ids: unusable.
      fake.overrides.rank = () => ({ ranking: [{ videoId: 'zzz', score: 1 }], warm: true, durationMs: 1, cpuMs: 1 });
      expect((await rank()).json()).toMatchObject({ fallback: true, warnings: ['Python ranking returned an unusable result; the dataset order was used.'] });
      expect((await ownerEvents(draft.id))[0]).toMatchObject({ outcome: 'fallback', reason: 'unusable_result' });
    });

    it('treats a missing environment or a disabled feature as unavailable', async () => {
      await prisma.researchExperiment.update({ where: { id: draft.id }, data: { customProjectEnvironmentId: 'env-gone' } });
      expect((await rank()).json()).toMatchObject({ fallback: true, warnings: ['Python ranking was unavailable; the dataset order was used.'] });
      const [event] = await ownerEvents(draft.id);
      expect(event).toMatchObject({ outcome: 'fallback', reason: 'unavailable' });
      expect(JSON.parse(event!.warnings)[0]).toMatch(/env-gone does not exist/);
      expect(fake.callsTo('POST', '/rank')).toHaveLength(0);
      await prisma.researchExperiment.update({ where: { id: draft.id }, data: { customProjectEnvironmentId: '' } });

      config.EXECUTOR_URL = '';
      expect((await rank()).json()).toMatchObject({ fallback: true });
      expect(JSON.parse((await ownerEvents(draft.id))[0]!.warnings)[0]).toBe('Python projects are not enabled on this server');
      expect(fake.callsTo('POST', '/rank')).toHaveLength(0);
    });

    it('marks an environment whose image vanished from the executor as failed', async () => {
      config.EXECUTOR_URL = FAKE_EXECUTOR_URL;
      const environment = await readyEnvironment(owner, 'tabulate==0.9.0');
      const stored = await prisma.researchEnvironment.findUniqueOrThrow({ where: { id: environment.id } });
      await prisma.researchExperiment.update({ where: { id: draft.id }, data: { customProjectEnvironmentId: environment.id } });
      fake.overrides.rank = () => executorError(404, 'IMAGE_NOT_FOUND', `unknown image ${stored.imageTag}`);

      expect((await rank()).json()).toMatchObject({ fallback: true, warnings: ['Python ranking was unavailable; the dataset order was used.'] });
      const [event] = await ownerEvents(draft.id);
      expect(event).toMatchObject({ outcome: 'fallback', reason: 'unavailable' });
      expect(JSON.parse(event!.warnings)[0]).toMatch(/image is missing/);
      const after = await prisma.researchEnvironment.findUniqueOrThrow({ where: { id: environment.id } });
      expect(after).toMatchObject({ status: 'failed', imageTag: '' });
      expect(after.error).toMatch(/rebuild the environment/);

      fake.overrides.rank = undefined;
      await prisma.researchExperiment.update({ where: { id: draft.id }, data: { customProjectEnvironmentId: '' } });
    });
  });

  describe('synthetic runner', () => {
    async function runState(id: string) {
      return prisma.researchExperiment.findUniqueOrThrow({ where: { id }, select: { syntheticRunStatus: true, syntheticRunError: true } });
    }

    function openRouter(videoId: string) {
      fake.fallback = async () => jsonResponse({ choices: [{ message: { content: JSON.stringify({ videoId, justification: 'Best fit.' }) } }] });
    }

    async function syntheticProject(overrides: Record<string, unknown> = {}) {
      const { draft } = await createExperiment(app, owner, projectDraft({
        participantMode: 'synthetic',
        experimentPurpose: 'recommender',
        openRouterModel: 'test/model',
        syntheticPersonas: [PERSONA],
        feedbackTypes: ['clicks'],
        interactionDepth: 1,
        ...overrides,
      }), {
        videos: [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 })],
      });
      return draft;
    }

    const start = (id: string, body: Record<string, unknown> = { openRouterApiKey: 'sk-test' }) =>
      app.inject({ method: 'POST', url: `/api/v1/research/experiments/${id}/synthetic-runs`, headers: owner.headers, payload: body });

    const finished = (id: string) => waitFor(async () => ['completed', 'failed'].includes((await runState(id)).syntheticRunStatus), { timeoutMs: 15_000 });

    it('ranks project arms through the executor and charges the run to the compute budget', async () => {
      openRouter('video-1');
      const draft = await syntheticProject();
      expect((await start(draft.id)).statusCode).toBe(202);
      await finished(draft.id);
      expect(await runState(draft.id)).toMatchObject({ syntheticRunStatus: 'completed', syntheticRunError: '' });
      const calls = fake.callsTo('POST', '/rank');
      expect(calls.length).toBeGreaterThanOrEqual(2);
      const { dataEpoch } = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id }, select: { dataEpoch: true } });
      expect(calls[0]!.body).toMatchObject({ experimentId: draft.id, datasetVersion: `${dataEpoch}:${draft.syncVersion}`, request: { participantId: 'synthetic-persona-1-run-1', algorithmId: 'my-project' } });
      expect(calls[1]!.body.files).toEqual(PROJECT);
      const [event] = await ownerEvents(draft.id);
      expect(event).toMatchObject({ outcome: 'python', reason: '', source: 'synthetic', algorithmId: 'my-project' });
      // cpuMs (30) + fitMs (500) of the cold call.
      await waitFor(async () => (await computeMs(owner.id)) >= 530);
      expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: draft.id, participantId: 'synthetic-persona-1-run-1' } })).toBeGreaterThan(0);
    });

    it('fails visibly on PROJECT_ERROR, unready environments, and a spent budget', async () => {
      openRouter('video-1');
      const draft = await syntheticProject();
      fake.overrides.rank = () => executorError(422, 'PROJECT_ERROR', "KeyError: 'title'", { stage: 'fit' });
      expect((await start(draft.id)).statusCode).toBe(202);
      await finished(draft.id);
      const failed = await runState(draft.id);
      expect(failed.syntheticRunStatus).toBe('failed');
      expect(failed.syntheticRunError).toMatch(/\[fit\] KeyError: 'title'.*algorithm and filters were not bypassed/);
      expect((await ownerEvents(draft.id))[0]).toMatchObject({ outcome: 'fallback', reason: 'project_error', source: 'synthetic', returnedCount: 0 });
      expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: draft.id } })).toBe(0);

      // A busy executor is retried, not failed.
      let attempts = 0;
      fake.overrides.rank = (body, call) => {
        attempts += 1;
        if (attempts === 1) return executorError(503, 'EXECUTOR_BUSY', 'busy', {}, { 'retry-after': '1' });
        return { ranking: body.request.candidates.map((candidate: { videoId: string }, index: number) => ({ videoId: candidate.videoId, score: index })), warm: true, durationMs: 5, cpuMs: 5, ...(call.body.files ? {} : {}) };
      };
      expect((await start(draft.id, { openRouterApiKey: 'sk-test', replaceExistingResults: true })).statusCode).toBe(202);
      await finished(draft.id);
      expect(await runState(draft.id)).toMatchObject({ syntheticRunStatus: 'completed' });
      expect(attempts).toBeGreaterThanOrEqual(2);

      // Environment preconditions stop the run before any LLM call.
      const building = (await app.inject({ method: 'POST', url: '/api/v1/research/environments', headers: owner.headers, payload: { name: 'B', baseId: 'scientific-cpu-1', requirements: 'anyio==4.6.0' } })).json().environment as { id: string };
      const unready = await syntheticProject({ customProjectEnvironmentId: building.id });
      fake.overrides.rank = undefined;
      const rankCallsBefore = fake.callsTo('POST', '/rank').length;
      expect((await start(unready.id)).statusCode).toBe(202);
      await finished(unready.id);
      expect((await runState(unready.id)).syntheticRunError).toMatch(/cannot run: Environment .* is not ready \(status: building\)/);
      expect(fake.callsTo('POST', '/rank')).toHaveLength(rankCallsBefore);

      config.RESEARCH_DAILY_COMPUTE_SECONDS = 0;
      const broke = await syntheticProject();
      expect((await start(broke.id)).statusCode).toBe(202);
      await finished(broke.id);
      expect((await runState(broke.id)).syntheticRunError).toMatch(/daily compute budget of 0 CPU-seconds is used up/);
    });
  });
});
