import { createHash } from 'node:crypto';

// An in-memory stand-in for the sandbox executor (contract P4), served through
// a `fetch` stub. Tests drive builds (`completeBuild`, `failBuild`), warm
// sandboxes and per-route overrides; every call is recorded (without files or
// dataset rows, which tests inspect through `calls[n].body` when needed).

export const FAKE_EXECUTOR_URL = 'http://executor.test';
export const FAKE_EXECUTOR_TOKEN = 'executor-test-token-executor-test-token';

export interface FakeBuild {
  buildId: string;
  imageTag: string;
  baseId: string;
  requirements: string;
  status: 'building' | 'ready' | 'failed';
  sizeBytes?: number;
  packages?: Array<{ name: string; version: string }>;
  log: string;
  error?: string;
  cpuMs?: number;
}

export interface FakeExecutorCall {
  method: string;
  path: string;
  body: any;
  headers: Record<string, string>;
}

type Handler = (body: any, call: FakeExecutorCall) => Response | object | Promise<Response | object>;

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export function executorError(status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return jsonResponse({ error: { code, message, ...extra } }, status, headers);
}

export function imageTagFor(baseId: string, requirements: string): string {
  return `yeh-env:${createHash('sha256').update(`${baseId}\n${requirements}`).digest('hex').slice(0, 16)}`;
}

export class FakeExecutor {
  readonly calls: FakeExecutorCall[] = [];
  readonly builds = new Map<string, FakeBuild>();
  readonly images = new Map<string, { sizeBytes: number; packages: Array<{ name: string; version: string }> }>();
  readonly warm = new Set<string>();
  ready = true;
  /** What the executor's runtime canary concluded (`insecureRuntime` in /readyz). */
  insecureRuntime = false;
  bases = [
    {
      id: 'scientific-cpu-1',
      python: '3.12.14',
      packages: [
        { name: 'numpy', version: '2.1.1' },
        { name: 'scipy', version: '1.14.1' },
        { name: 'pandas', version: '2.2.3' },
        { name: 'scikit-learn', version: '1.5.2' },
      ],
    },
  ];
  /** Per-route overrides; return a Response or a JSON body. */
  overrides: Partial<Record<'rank' | 'validate' | 'createEnvironment' | 'bases' | 'readyz' | 'build' | 'deleteImage' | 'deleteSandboxes', Handler>> = {};
  /** Handles URLs outside the executor (OpenRouter in synthetic tests). */
  fallback: ((url: string, init?: RequestInit) => Promise<Response>) | null = null;
  private buildCounter = 0;

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.startsWith(FAKE_EXECUTOR_URL)) {
      if (this.fallback) return this.fallback(url, init);
      throw new Error(`Unexpected request outside the fake executor: ${url}`);
    }
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = new URL(url).pathname;
    const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
    const body = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
    const call: FakeExecutorCall = { method, path, body, headers };
    this.calls.push(call);
    if (path !== '/healthz' && headers.authorization !== `Bearer ${FAKE_EXECUTOR_TOKEN}`) {
      return executorError(401, 'UNAUTHORIZED', 'bad token');
    }
    const result = await this.route(method, path, body, call);
    return result instanceof Response ? result : jsonResponse(result);
  };

  callsTo(method: string, pathPrefix: string): FakeExecutorCall[] {
    return this.calls.filter((call) => call.method === method && call.path.startsWith(pathPrefix));
  }

  completeBuild(buildId: string, options: { sizeBytes?: number; packages?: Array<{ name: string; version: string }>; log?: string; cpuMs?: number } = {}): FakeBuild {
    const build = this.builds.get(buildId);
    if (!build) throw new Error(`unknown build ${buildId}`);
    build.status = 'ready';
    if (options.cpuMs !== undefined) build.cpuMs = options.cpuMs;
    build.sizeBytes = options.sizeBytes ?? 12_345_678;
    build.packages = options.packages ?? [{ name: 'requests', version: '2.32.3' }];
    build.log = options.log ?? `${build.log}\nSuccessfully installed ${build.packages.map((item) => `${item.name}-${item.version}`).join(' ')}`;
    this.images.set(build.imageTag, { sizeBytes: build.sizeBytes, packages: build.packages });
    return build;
  }

  failBuild(buildId: string, error: string, log = 'ERROR: build failed'): FakeBuild {
    const build = this.builds.get(buildId);
    if (!build) throw new Error(`unknown build ${buildId}`);
    build.status = 'failed';
    build.error = error;
    build.log = log;
    return build;
  }

  private async route(method: string, path: string, body: any, call: FakeExecutorCall): Promise<Response | object> {
    if (method === 'GET' && path === '/healthz') return { ok: true };
    if (method === 'GET' && path === '/readyz') {
      if (this.overrides.readyz) return this.overrides.readyz(body, call);
      const envBytes = [...this.images.values()].reduce((sum, image) => sum + image.sizeBytes, 0);
      // Like the real executor: 503 (with the same body) while not ready.
      return jsonResponse({
        ready: this.ready,
        runtime: 'runsc',
        insecureRuntime: this.insecureRuntime,
        runtimeVerified: !this.insecureRuntime,
        bases: this.bases.map((base) => ({ id: base.id, ready: true })),
        envBytes,
        envLimitBytes: 20 * 1024 ** 3,
      }, this.ready ? 200 : 503);
    }
    if (method === 'GET' && path === '/bases') {
      if (this.overrides.bases) return this.overrides.bases(body, call);
      return { items: this.bases };
    }
    if (method === 'POST' && path === '/environments') {
      if (this.overrides.createEnvironment) return this.overrides.createEnvironment(body, call);
      const imageTag = imageTagFor(body.baseId, body.requirements);
      const existing = this.images.get(imageTag);
      if (existing) return jsonResponse({ buildId: '', imageTag, status: 'ready', sizeBytes: existing.sizeBytes, packages: existing.packages }, 200);
      this.buildCounter += 1;
      const build: FakeBuild = { buildId: `build-${this.buildCounter}`, imageTag, baseId: body.baseId, requirements: body.requirements, status: 'building', log: 'Collecting packages...' };
      this.builds.set(build.buildId, build);
      return jsonResponse({ buildId: build.buildId, imageTag, status: 'building' }, 202);
    }
    const buildMatch = /^\/environments\/builds\/([^/]+)$/.exec(path);
    if (method === 'GET' && buildMatch) {
      if (this.overrides.build) return this.overrides.build(body, call);
      const build = this.builds.get(decodeURIComponent(buildMatch[1]!));
      if (!build) return executorError(404, 'NOT_FOUND', 'unknown build');
      return {
        buildId: build.buildId,
        imageTag: build.imageTag,
        status: build.status,
        ...(build.sizeBytes !== undefined ? { sizeBytes: build.sizeBytes } : {}),
        ...(build.packages ? { packages: build.packages } : {}),
        log: build.log,
        ...(build.error ? { error: build.error } : {}),
        ...(build.cpuMs !== undefined ? { cpuMs: build.cpuMs, durationMs: build.cpuMs } : {}),
      };
    }
    const imageMatch = /^\/environments\/images\/([^/]+)$/.exec(path);
    if (imageMatch) {
      const imageTag = decodeURIComponent(imageMatch[1]!);
      if (method === 'GET') {
        const image = this.images.get(imageTag);
        return image ? { imageTag, ...image } : executorError(404, 'NOT_FOUND', 'unknown image');
      }
      if (method === 'DELETE') {
        if (this.overrides.deleteImage) return this.overrides.deleteImage(body, call);
        this.images.delete(imageTag);
        return new Response(null, { status: 204 });
      }
    }
    if (method === 'POST' && path === '/projects/validate') {
      if (this.overrides.validate) return this.overrides.validate(body, call);
      return {
        valid: true,
        ranking: body.request.candidates.map((candidate: { videoId: string }, index: number) => ({ videoId: candidate.videoId, score: 1 - index * 0.1 })),
        output: 'fit on ' + body.dataset.videos.length + ' videos',
        durationMs: 250,
        cpuMs: 180,
      };
    }
    if (method === 'POST' && path === '/rank') {
      if (this.overrides.rank) return this.overrides.rank(body, call);
      const key = `${body.experimentId}:${body.projectHash}:${body.imageTag ?? 'base'}:${body.datasetVersion}`;
      const warm = this.warm.has(key);
      if (!warm && !body.files) return executorError(409, 'SANDBOX_COLD', 'no warm sandbox');
      for (const existing of [...this.warm]) if (existing.startsWith(`${body.experimentId}:`)) this.warm.delete(existing);
      this.warm.add(key);
      const candidates = body.request.candidates as Array<{ videoId: string }>;
      return {
        ranking: candidates.map((candidate, index) => ({ videoId: candidate.videoId, score: index })),
        warm,
        durationMs: 40,
        cpuMs: 30,
        ...(warm ? {} : { fitMs: 500 }),
      };
    }
    const sandboxMatch = /^\/sandboxes\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && sandboxMatch) {
      if (this.overrides.deleteSandboxes) return this.overrides.deleteSandboxes(body, call);
      const experimentId = decodeURIComponent(sandboxMatch[1]!);
      for (const existing of [...this.warm]) if (existing.startsWith(`${experimentId}:`)) this.warm.delete(existing);
      return new Response(null, { status: 204 });
    }
    return executorError(404, 'NOT_FOUND', `no route ${method} ${path}`);
  }
}

/** Points the API at the fake executor; returns the previous values for restoration. */
export function configureFakeExecutor(config: { EXECUTOR_URL: string; EXECUTOR_TOKEN: string }) {
  const previous = { EXECUTOR_URL: config.EXECUTOR_URL, EXECUTOR_TOKEN: config.EXECUTOR_TOKEN };
  config.EXECUTOR_URL = FAKE_EXECUTOR_URL;
  config.EXECUTOR_TOKEN = FAKE_EXECUTOR_TOKEN;
  return previous;
}
