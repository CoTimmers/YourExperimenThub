import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, putExperiment } from './helpers/research.js';
import {
  FakeExecutor,
  configureFakeExecutor,
  executorError,
  imageTagFor,
} from './helpers/executor.js';

const PROJECT = { 'recommender.py': 'class Recommender:\n    def rank(self, request):\n        return {}' };

describe('research environments (contract P5)', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let other: TestUser;
  let config: typeof import('../src/config.js')['config'];
  let environments: typeof import('../src/modules/research/environments.js');
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let fake: FakeExecutor;
  let previous: { EXECUTOR_URL: string; EXECUTOR_TOKEN: string };
  let quotas: { count: number; totalMb: number; compute: number };

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    other = await createTestUser({ accountType: 'researcher' });
    ({ config } = await import('../src/config.js'));
    environments = await import('../src/modules/research/environments.js');
    ({ prisma } = await import('../src/lib/prisma.js'));
    previous = configureFakeExecutor(config);
    quotas = {
      count: config.RESEARCH_MAX_ENVIRONMENTS,
      totalMb: config.RESEARCH_MAX_ENVIRONMENT_TOTAL_MB,
      compute: config.RESEARCH_DAILY_COMPUTE_SECONDS,
    };
  });

  beforeEach(() => {
    fake = new FakeExecutor();
    vi.stubGlobal('fetch', fake.fetch);
    environments.resetExecutorCaches();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    config.EXECUTOR_URL = previous.EXECUTOR_URL === '' ? 'http://executor.test' : config.EXECUTOR_URL;
    configureFakeExecutor(config);
    config.RESEARCH_MAX_ENVIRONMENTS = quotas.count;
    config.RESEARCH_MAX_ENVIRONMENT_TOTAL_MB = quotas.totalMb;
    config.RESEARCH_DAILY_COMPUTE_SECONDS = quotas.compute;
  });

  afterAll(async () => {
    Object.assign(config, previous);
    await app.close();
  });

  const create = (user: TestUser, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/v1/research/environments', headers: user.headers, payload });
  const list = (user: TestUser) => app.inject({ method: 'GET', url: '/api/v1/research/environments', headers: user.headers });
  const get = (user: TestUser, id: string) => app.inject({ method: 'GET', url: `/api/v1/research/environments/${id}`, headers: user.headers });
  const remove = (user: TestUser, id: string) => app.inject({ method: 'DELETE', url: `/api/v1/research/environments/${id}`, headers: user.headers });
  const rebuild = (user: TestUser, id: string) => app.inject({ method: 'POST', url: `/api/v1/research/environments/${id}/rebuild`, headers: user.headers });
  const capabilities = (user: TestUser) => app.inject({ method: 'GET', url: '/api/v1/research/capabilities', headers: user.headers });

  /** Ages the refresh throttle so the next read asks the executor again. */
  async function ageRefresh(id: string) {
    await prisma.researchEnvironment.update({ where: { id }, data: { refreshedAt: new Date(0) } });
  }

  async function createBuilding(user: TestUser, requirements = 'requests==2.32.3', name = 'My env') {
    const response = await create(user, { name, baseId: 'scientific-cpu-1', requirements });
    expect(response.statusCode, response.body).toBe(202);
    const environment = response.json().environment as { id: string; status: string };
    const buildId = [...fake.builds.values()].at(-1)!.buildId;
    return { environment, buildId };
  }

  it('is disabled cleanly without EXECUTOR_URL', async () => {
    config.EXECUTOR_URL = '';
    const disabled = { error: { code: 'VALIDATION', message: 'Python projects are not enabled on this server' } };
    expect((await app.inject({ method: 'GET', url: '/api/v1/research/environment-bases', headers: owner.headers })).json()).toEqual(disabled);
    expect((await create(owner, { name: 'x', baseId: 'scientific-cpu-1', requirements: 'requests==2.32.3' })).json()).toEqual(disabled);
    expect((await app.inject({ method: 'POST', url: '/api/v1/research/projects/validate', headers: owner.headers, payload: { files: PROJECT, environmentId: '' } })).json()).toEqual(disabled);
    // Reads keep working (rows are local) and quotas are still advertised.
    expect((await list(owner)).statusCode).toBe(200);
    expect((await capabilities(owner)).json()).toMatchObject({
      pythonProjects: false,
      environments: { maxEnvironments: 3, maxTotalBytes: 1024 * 1024 * 1024, maxEnvironmentBytes: 500 * 1024 * 1024, dailyComputeSeconds: 7200 },
    });
    const ready = await app.inject({ method: 'GET', url: '/api/v1/readyz' });
    expect(ready.json()).toMatchObject({ executorConfigured: false });
    expect(ready.json()).not.toHaveProperty('executor');
    expect(fake.calls).toHaveLength(0);
  });

  it('reports pythonProjects from the executor readiness and shows (without gating) it in readyz', async () => {
    expect((await capabilities(owner)).json()).toMatchObject({ pythonProjects: true });
    const readyWithExecutor = (await app.inject({ method: 'GET', url: '/api/v1/readyz' })).json();
    expect(readyWithExecutor).toMatchObject({ executorConfigured: true, executor: true });
    fake.ready = false;
    environments.resetExecutorCaches();
    expect((await capabilities(owner)).json()).toMatchObject({ pythonProjects: false });
    const notReady = await app.inject({ method: 'GET', url: '/api/v1/readyz' });
    // An executor outage never changes the API's own readiness.
    expect(notReady.json()).toMatchObject({ executorConfigured: true, executor: false, ready: readyWithExecutor.ready });
    // The readiness answer is cached briefly; a participant cannot read capabilities.
    fake.ready = true;
    expect((await capabilities(owner)).json()).toMatchObject({ pythonProjects: false });
    const participant = await createTestUser({ accountType: 'participant' });
    expect((await capabilities(participant)).statusCode).toBe(403);
  });

  it('disables Python projects on an insecure executor runtime in production unless ALLOW_INSECURE_EXECUTOR', async () => {
    const saved = { NODE_ENV: config.NODE_ENV, ALLOW_INSECURE_EXECUTOR: config.ALLOW_INSECURE_EXECUTOR };
    const { rankProjectArm } = await import('../src/modules/research/project-ranking.js');
    const rankProject = () => rankProjectArm(
      { experimentId: 'exp-insecure', ownerId: owner.id, dataEpoch: '00000000-0000-4000-8000-000000000002', syncVersion: 1, files: PROJECT, environmentId: '' },
      { participantId: 'p-1', algorithmId: 'project', limit: 1, candidates: [], interactions: [] },
    );
    try {
      fake.insecureRuntime = true;
      // Outside production (development, tests) an insecure runtime is accepted.
      expect((await capabilities(owner)).json()).toMatchObject({ pythonProjects: true });

      config.NODE_ENV = 'production';
      environments.resetExecutorCaches();
      expect((await capabilities(owner)).json()).toMatchObject({ pythonProjects: false });
      const refusedBuild = await create(owner, { name: 'x', baseId: 'scientific-cpu-1', requirements: 'requests==2.32.3' });
      expect(refusedBuild.statusCode).toBe(400);
      expect(refusedBuild.json().error.message).toBe(environments.INSECURE_EXECUTOR_MESSAGE);
      const refusedValidation = await app.inject({ method: 'POST', url: '/api/v1/research/projects/validate', headers: owner.headers, payload: { files: PROJECT } });
      expect(refusedValidation.json()).toMatchObject({ error: { code: 'VALIDATION', message: environments.INSECURE_EXECUTOR_MESSAGE } });
      expect(await rankProject()).toMatchObject({ kind: 'failed', reason: 'unavailable', detail: environments.INSECURE_EXECUTOR_MESSAGE });
      expect(fake.callsTo('POST', '/environments')).toHaveLength(0);
      expect(fake.callsTo('POST', '/projects/validate')).toHaveLength(0);
      expect(fake.callsTo('POST', '/rank')).toHaveLength(0);

      // An executor that never answered its runtime verdict is refused too.
      environments.resetExecutorCaches();
      fake.overrides.readyz = () => { throw new TypeError('down'); };
      expect(await environments.executorRuntimeBlocked()).toBe(true);
      delete fake.overrides.readyz;

      // The explicit override accepts it.
      config.ALLOW_INSECURE_EXECUTOR = true;
      environments.resetExecutorCaches();
      expect((await capabilities(owner)).json()).toMatchObject({ pythonProjects: true });
      expect(await environments.executorRuntimeBlocked()).toBe(false);

      // A verified runtime is accepted; a busy executor (503) still reports it.
      config.ALLOW_INSECURE_EXECUTOR = false;
      fake.insecureRuntime = false;
      fake.ready = false;
      environments.resetExecutorCaches();
      expect((await capabilities(owner)).json()).toMatchObject({ pythonProjects: false });
      expect(await environments.executorRuntimeBlocked()).toBe(false);
    } finally {
      Object.assign(config, saved);
      fake.ready = true;
      fake.insecureRuntime = false;
    }
  });

  it('lists the executor bases and caches the answer', async () => {
    const first = await app.inject({ method: 'GET', url: '/api/v1/research/environment-bases', headers: owner.headers });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ items: fake.bases });
    await app.inject({ method: 'GET', url: '/api/v1/research/environment-bases', headers: owner.headers });
    expect(fake.callsTo('GET', '/bases')).toHaveLength(1);
    // A down executor is a 503 EXECUTOR_UNAVAILABLE.
    environments.resetExecutorCaches();
    fake.overrides.bases = () => { throw new TypeError('down'); };
    const down = await app.inject({ method: 'GET', url: '/api/v1/research/environment-bases', headers: owner.headers });
    expect(down.statusCode).toBe(503);
    expect(down.json().error.code).toBe('EXECUTOR_UNAVAILABLE');
  });

  it('validates requirements with per-line messages before asking the executor', async () => {
    const cases: Array<[string, RegExp]> = [
      ['numpy>=2', /Line 1 .*pin exactly one version/],
      ['requests==2.32.3\nnvidia-cudnn-cu12==9.1.0', /Line 2 .*GPU package.*CPU-only/],
      ['-e git+https://github.com/x/y', /Line 1 .*pip options/],
      ['requests==2.32.3\nrequests==2.31.0', /Line 2 .*already listed/],
      ['', /at least one pinned package/],
      ['# only comments', /at least one pinned package/],
    ];
    for (const [requirements, pattern] of cases) {
      const response = await create(owner, { name: 'bad', baseId: 'scientific-cpu-1', requirements });
      expect(response.statusCode, requirements).toBe(400);
      expect(response.json().error, requirements).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(pattern) });
    }
    expect((await create(owner, { name: '', baseId: 'scientific-cpu-1', requirements: 'requests==2.32.3' })).statusCode).toBe(400);
    expect((await create(owner, { name: 'x', baseId: 'gpu-base', requirements: 'requests==2.32.3' })).json().error.message).toMatch(/Unknown environment base "gpu-base"/);
    expect(fake.callsTo('POST', '/environments')).toHaveLength(0);
  });

  it('creates an environment, mirrors the build until ready, and exposes the log', async () => {
    const user = await createTestUser({ accountType: 'researcher' });
    const created = await create(user, { name: 'Requests', baseId: 'scientific-cpu-1', requirements: '# http\nRequests == 2.32.3\ntorch==2.4.0' });
    expect(created.statusCode).toBe(202);
    expect(created.json().environment).toMatchObject({
      name: 'Requests',
      baseId: 'scientific-cpu-1',
      requirements: '# http\nRequests == 2.32.3\ntorch==2.4.0',
      status: 'building',
      sizeBytes: 0,
      packages: [],
      error: '',
    });
    expect(created.json().warnings).toEqual([expect.stringMatching(/torch.*size cap/)]);
    const { id } = created.json().environment as { id: string };
    // Normalized requirements reach the executor; the researcher's text is kept verbatim.
    // Contract C19: builds carry the researcher as the executor tenant.
    expect(fake.callsTo('POST', '/environments')[0]!.body).toEqual({
      tenantId: user.id,
      baseId: 'scientific-cpu-1',
      requirements: 'requests==2.32.3\ntorch==2.4.0',
    });

    // Freshly refreshed rows are not re-asked on every poll.
    expect((await get(user, id)).json()).toMatchObject({ environment: { status: 'building' }, log: '' });
    expect(fake.callsTo('GET', '/environments/builds/')).toHaveLength(0);
    await ageRefresh(id);
    expect((await get(user, id)).json()).toMatchObject({ environment: { status: 'building' }, log: 'Collecting packages...' });
    expect(fake.callsTo('GET', '/environments/builds/')).toHaveLength(1);

    const buildId = [...fake.builds.keys()][0]!;
    fake.completeBuild(buildId, { sizeBytes: 4_200_000, packages: [{ name: 'requests', version: '2.32.3' }, { name: 'urllib3', version: '2.2.3' }] });
    await ageRefresh(id);
    const listed = await list(user);
    expect(listed.json()).toMatchObject({
      items: [{ id, status: 'ready', sizeBytes: 4_200_000, packages: [{ name: 'requests', version: '2.32.3' }, { name: 'urllib3', version: '2.2.3' }], error: '' }],
      usage: { environments: 1, totalBytes: 4_200_000, computeSecondsToday: 120 },
    });
    expect((await get(user, id)).json().log).toMatch(/Successfully installed requests-2.32.3/);
    // Ready rows are never re-asked.
    const before = fake.callsTo('GET', '/environments/builds/').length;
    await ageRefresh(id);
    await get(user, id);
    expect(fake.callsTo('GET', '/environments/builds/')).toHaveLength(before);

    // Foreign ids are 404 for every owner route.
    expect((await get(other, id)).statusCode).toBe(404);
    expect((await rebuild(other, id)).statusCode).toBe(404);
    expect((await remove(other, id)).statusCode).toBe(404);
    expect((await rebuild(user, id)).statusCode).toBe(409);
  });

  it('turns a forgotten build into "Build interrupted" and lets the researcher rebuild', async () => {
    const user = await createTestUser({ accountType: 'researcher' });
    const { environment, buildId } = await createBuilding(user);
    fake.builds.delete(buildId);
    await ageRefresh(environment.id);
    const interrupted = await get(user, environment.id);
    expect(interrupted.json().environment).toMatchObject({ status: 'failed', error: 'Build interrupted; start it again' });

    const rebuilt = await rebuild(user, environment.id);
    expect(rebuilt.statusCode).toBe(202);
    expect(rebuilt.json().environment).toMatchObject({ id: environment.id, status: 'building', error: '' });
    expect(fake.callsTo('POST', '/environments')).toHaveLength(2);
    const secondBuildId = [...fake.builds.keys()].at(-1);
    expect(secondBuildId).not.toBe(buildId);
    expect((await rebuild(user, environment.id)).json().error.message).toMatch(/still building/);

    // A failed build keeps the executor's error and log.
    fake.failBuild(secondBuildId!, 'ERROR: No matching distribution found for requests==2.32.3', 'Collecting requests==2.32.3\nERROR: No matching distribution');
    await ageRefresh(environment.id);
    const failed = await get(user, environment.id);
    expect(failed.json()).toMatchObject({
      environment: { status: 'failed', error: 'ERROR: No matching distribution found for requests==2.32.3' },
      log: expect.stringContaining('No matching distribution'),
    });
    // The background worker refreshes stale building rows without a reader.
    const { environment: third } = await createBuilding(user, 'httpx==0.27.2', 'Third');
    fake.completeBuild([...fake.builds.keys()].at(-1)!);
    expect(await environments.refreshStaleBuildingEnvironments()).toBe(0);
    await ageRefresh(third.id);
    expect(await environments.refreshStaleBuildingEnvironments()).toBe(1);
    expect((await prisma.researchEnvironment.findUniqueOrThrow({ where: { id: third.id } })).status).toBe('ready');
  });

  it('enforces the per-researcher count and byte quotas', async () => {
    const user = await createTestUser({ accountType: 'researcher' });
    config.RESEARCH_MAX_ENVIRONMENTS = 1;
    await createBuilding(user);
    const second = await create(user, { name: 'Second', baseId: 'scientific-cpu-1', requirements: 'httpx==0.27.2' });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toMatchObject({ code: 'ENVIRONMENT_QUOTA_EXCEEDED', message: expect.stringMatching(/1 environment \(limit 1\)/) });

    // Bytes: a build that finishes over the total quota is failed and its image released.
    const bytesUser = await createTestUser({ accountType: 'researcher' });
    config.RESEARCH_MAX_ENVIRONMENTS = quotas.count;
    config.RESEARCH_MAX_ENVIRONMENT_TOTAL_MB = 1;
    // Unique requirements: rows of other tests would (correctly) keep a shared image referenced.
    const { environment, buildId } = await createBuilding(bytesUser, 'bytes-pkg==1.0.0');
    fake.completeBuild(buildId, { sizeBytes: 2 * 1024 * 1024 });
    await ageRefresh(environment.id);
    const overQuota = await get(bytesUser, environment.id);
    expect(overQuota.json().environment).toMatchObject({ status: 'failed', sizeBytes: 0, error: expect.stringMatching(/Environment quota exceeded.*limit 1 MB/) });
    expect(fake.callsTo('DELETE', '/environments/images/')).toHaveLength(1);
    expect((await list(bytesUser)).json().usage.totalBytes).toBe(0);

    // A known-size (already built) image over the quota is refused up front.
    fake.images.set(imageTagFor('scientific-cpu-1', 'httpx==0.27.2'), { sizeBytes: 3 * 1024 * 1024, packages: [] });
    const refused = await create(bytesUser, { name: 'Big', baseId: 'scientific-cpu-1', requirements: 'httpx==0.27.2' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'ENVIRONMENT_QUOTA_EXCEEDED', message: expect.stringMatching(/3 MB.*exceeds the 1 MB/) });
    expect((await list(bytesUser)).json().usage.environments).toBe(1);
    // Storage full: existing bytes at the cap refuse before any build.
    await prisma.researchEnvironment.update({ where: { id: environment.id }, data: { sizeBytes: BigInt(1024 * 1024) } });
    expect((await create(bytesUser, { name: 'x', baseId: 'scientific-cpu-1', requirements: 'a==1' })).json().error.message).toMatch(/use 1 MB of the 1 MB allowed/);
  });

  it('charges builds to the daily compute budget and refuses when it is spent', async () => {
    const user = await createTestUser({ accountType: 'researcher' });
    config.RESEARCH_DAILY_COMPUTE_SECONDS = 200;
    await createBuilding(user, 'requests==2.32.3');
    expect((await list(user)).json().usage.computeSecondsToday).toBe(120);
    await createBuilding(user, 'httpx==0.27.2');
    expect((await list(user)).json().usage.computeSecondsToday).toBe(240);
    const exhausted = await create(user, { name: 'Third', baseId: 'scientific-cpu-1', requirements: 'anyio==4.6.0' });
    expect(exhausted.statusCode).toBe(409);
    expect(exhausted.json().error).toMatchObject({ code: 'COMPUTE_QUOTA_EXCEEDED', message: expect.stringMatching(/200 CPU-seconds.*240 s used/) });
    expect(fake.callsTo('POST', '/environments')).toHaveLength(2);
    // A build that used more CPU than the flat reservation is charged the difference once it finishes.
    const [firstBuild, secondBuild] = [...fake.builds.keys()];
    fake.completeBuild(secondBuild!, { cpuMs: 200_000 });
    const [firstRow, secondRow] = await prisma.researchEnvironment.findMany({ where: { ownerId: user.id }, orderBy: { createdAt: 'asc' } });
    await ageRefresh(secondRow!.id);
    await get(user, secondRow!.id);
    expect((await list(user)).json().usage.computeSecondsToday).toBe(320);
    // Below the reservation nothing more is charged.
    fake.completeBuild(firstBuild!, { cpuMs: 10_000 });
    await ageRefresh(firstRow!.id);
    await get(user, firstRow!.id);
    expect((await list(user)).json().usage.computeSecondsToday).toBe(320);
    // Reusing an existing image starts no build and costs nothing.
    config.RESEARCH_DAILY_COMPUTE_SECONDS = 10_000;
    const reuser = await createTestUser({ accountType: 'researcher' });
    fake.completeBuild([...fake.builds.keys()][0]!);
    const reused = await create(reuser, { name: 'Same', baseId: 'scientific-cpu-1', requirements: 'requests==2.32.3' });
    expect(reused.statusCode).toBe(202);
    expect(reused.json().environment).toMatchObject({ status: 'ready', sizeBytes: 12_345_678 });
    expect((await list(reuser)).json().usage.computeSecondsToday).toBe(0);
  });

  it('shares one image between identical requirements and deletes it with the last row', async () => {
    const first = await createTestUser({ accountType: 'researcher' });
    const second = await createTestUser({ accountType: 'researcher' });
    // Requirements unique to this test: rows from other tests would (correctly) keep the image alive.
    const { environment: a, buildId } = await createBuilding(first, 'Shared_Pkg==1.0.0');
    fake.completeBuild(buildId);
    await ageRefresh(a.id);
    expect((await get(first, a.id)).json().environment.status).toBe('ready');
    const b = (await create(second, { name: 'Same', baseId: 'scientific-cpu-1', requirements: '# same thing\nshared-pkg == 1.0.0' })).json().environment as { id: string };
    const rows = await prisma.researchEnvironment.findMany({ where: { id: { in: [a.id, b.id] } } });
    expect(new Set(rows.map((row) => row.imageTag)).size).toBe(1);
    expect(new Set(rows.map((row) => row.requirementsHash)).size).toBe(1);

    expect((await remove(first, a.id)).statusCode).toBe(204);
    expect(fake.callsTo('DELETE', '/environments/images/')).toHaveLength(0);
    expect((await remove(second, b.id)).statusCode).toBe(204);
    expect(fake.callsTo('DELETE', '/environments/images/')).toHaveLength(1);
    expect(fake.images.size).toBe(0);
    expect((await remove(second, b.id)).statusCode).toBe(404);
  });

  it('refuses to delete an environment used by any experiment, archived ones included (C18)', async () => {
    const user = await createTestUser({ accountType: 'researcher' });
    const { environment, buildId } = await createBuilding(user);
    fake.completeBuild(buildId);
    const { draft } = await createExperiment(app, user, {
      algorithms: [],
      customAlgorithmMode: 'project',
      customAlgorithmName: 'my-project',
      customProjectFiles: PROJECT,
      customProjectEnvironmentId: environment.id,
    });
    const inUse = await remove(user, environment.id);
    expect(inUse.statusCode).toBe(409);
    expect(inUse.json().error).toMatchObject({ code: 'ENVIRONMENT_IN_USE', message: expect.stringMatching(/used by 1 experiment/) });

    // Archiving no longer releases it, and the experiment keeps its environment.
    const archived = await app.inject({ method: 'PATCH', url: `/api/v1/research/experiments/${draft.id}`, headers: user.headers, payload: { status: 'archived' } });
    expect(archived.statusCode).toBe(200);
    const stillInUse = await remove(user, environment.id);
    expect(stillInUse.statusCode).toBe(409);
    expect(stillInUse.json().error.code).toBe('ENVIRONMENT_IN_USE');
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).customProjectEnvironmentId).toBe(environment.id);

    // Deleting the experiment releases it.
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/research/experiments/${draft.id}`, headers: user.headers })).statusCode).toBe(204);
    expect((await remove(user, environment.id)).statusCode).toBe(204);
  });

  it('refuses a save that references an environment deleted meanwhile', async () => {
    const user = await createTestUser({ accountType: 'researcher' });
    const { environment, buildId } = await createBuilding(user);
    fake.completeBuild(buildId);
    const { draft } = await createExperiment(app, user, {
      algorithms: [],
      customAlgorithmMode: 'project',
      customAlgorithmName: 'my-project',
      customProjectFiles: PROJECT,
      customProjectEnvironmentId: '',
    });
    expect((await remove(user, environment.id)).statusCode).toBe(204);
    const saved = await putExperiment(app, user, { ...draft, syncVersion: 1, customProjectEnvironmentId: environment.id });
    expect(saved.statusCode).toBe(400);
    expect(saved.json().error.message).toMatch(/customProjectEnvironmentId: Unknown environment/);
  });

  it('maps executor failures on build requests to API errors', async () => {
    const user = await createTestUser({ accountType: 'researcher' });
    const body = { name: 'x', baseId: 'scientific-cpu-1', requirements: 'requests==2.32.3' };
    fake.overrides.createEnvironment = () => executorError(507, 'ENV_STORAGE_FULL', 'global cap reached');
    expect((await create(user, body)).json().error).toMatchObject({ code: 'ENV_STORAGE_FULL', message: expect.stringMatching(/storage is full/) });
    fake.overrides.createEnvironment = () => executorError(503, 'EXECUTOR_BUSY', 'one build at a time', {}, { 'retry-after': '5' });
    const busy = await create(user, body);
    expect(busy.json().error).toMatchObject({ code: 'EXECUTOR_BUSY' });
    expect(busy.headers['retry-after']).toBe('5');
    // An executor whose runtime canary has not proven isolation refuses work:
    // a distinct code, not "unavailable", without the operator diagnostics.
    fake.overrides.createEnvironment = () => executorError(
      503, 'RUNTIME_UNVERIFIED', 'The sandbox runtime has not proven its isolation: canary-boot-id-7', {}, { 'retry-after': '30' },
    );
    const unverified = await create(user, body);
    expect(unverified.statusCode).toBe(503);
    expect(unverified.headers['retry-after']).toBe('30');
    expect(unverified.json().error).toMatchObject({
      code: 'RUNTIME_UNVERIFIED',
      message: expect.stringMatching(/^The environment build was refused: the sandbox executor has not yet verified/),
    });
    expect(unverified.body).not.toContain('canary-boot-id-7');
    fake.overrides.createEnvironment = () => executorError(400, 'VALIDATION', 'executor: line 1 is not allowed');
    expect((await create(user, body)).json().error).toEqual({ code: 'VALIDATION', message: 'executor: line 1 is not allowed' });
    fake.overrides.createEnvironment = () => { throw new TypeError('connection refused'); };
    const down = await create(user, body);
    expect(down.statusCode).toBe(503);
    expect(down.json().error.code).toBe('EXECUTOR_UNAVAILABLE');
    expect((await list(user)).json().items).toEqual([]);
  });
});
