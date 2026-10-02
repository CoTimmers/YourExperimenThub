import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import {
  ExecutorClientError,
  MAX_EXECUTOR_RESPONSE_BODY_BYTES,
  deleteExecutorSandboxes,
  executorConfigured,
  executorErrorLogFields,
  getExecutorBuild,
  listExecutorBases,
  rankWithExecutor,
  validateExecutorProject,
} from '../src/modules/research/executor-client.js';

const SECRET_FILE = 'class Recommender:\n    TOKEN = "never-log-me-4bd1"\n';
const FILES = { 'recommender.py': SECRET_FILE };
const REQUEST = {
  participantId: 'p-1',
  algorithmId: 'proj',
  limit: 2,
  candidates: [],
  interactions: [],
};
const TARGET = { experimentId: 'exp-1', projectHash: 'h', imageTag: null, baseId: 'scientific-cpu-1', datasetVersion: 'exp-1:1', request: REQUEST };

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

async function failure(promise: Promise<unknown>): Promise<ExecutorClientError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExecutorClientError) return error;
    throw error;
  }
  throw new Error('expected the executor call to fail');
}

describe('executor client', () => {
  const original = { url: config.EXECUTOR_URL, token: config.EXECUTOR_TOKEN, timeout: config.EXECUTOR_TIMEOUT_MS };

  beforeEach(() => {
    config.EXECUTOR_URL = 'http://executor.test';
    config.EXECUTOR_TOKEN = 't'.repeat(40);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    config.EXECUTOR_URL = original.url;
    config.EXECUTOR_TOKEN = original.token;
    config.EXECUTOR_TIMEOUT_MS = original.timeout;
  });

  it('is disabled cleanly without EXECUTOR_URL', async () => {
    config.EXECUTOR_URL = '';
    expect(executorConfigured()).toBe(false);
    const error = await failure(listExecutorBases());
    expect(error.kind).toBe('not-configured');
    expect(error.message).toBe('Python projects are not enabled on this server');
    // Sandbox cleanup is a no-op rather than an error.
    expect(await deleteExecutorSandboxes('exp-1')).toBe(false);
  });

  it('sends the bearer token, a request id and JSON bodies, and validates the answer', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ranking: [{ videoId: 'v1', score: 0.5 }], warm: true, durationMs: 3, cpuMs: 2 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await rankWithExecutor({ ...TARGET, files: FILES }, { timeoutMs: 1_000 });
    expect(result).toEqual({ ranking: [{ videoId: 'v1', score: 0.5 }], warm: true, durationMs: 3, cpuMs: 2 });
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe('http://executor.test/rank');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${'t'.repeat(40)}`);
    expect(headers['X-Request-ID']).toMatch(/[0-9a-f-]{36}/);
    expect(JSON.parse(String(init.body))).toMatchObject({ experimentId: 'exp-1', projectHash: 'h', imageTag: null, files: FILES });
  });

  it('maps every executor error code to a kind and never quotes project files', async () => {
    const cases: Array<[Response | (() => never), string, Record<string, unknown>]> = [
      [jsonResponse({ error: { code: 'SANDBOX_COLD', message: 'cold' } }, 409), 'sandbox-cold', {}],
      [jsonResponse({ error: { code: 'PROJECT_ERROR', message: 'ZeroDivisionError', stage: 'rank' } }, 422), 'project-error', { stage: 'rank' }],
      [jsonResponse({ stage: 'fit', message: 'boom', error: { code: 'PROJECT_ERROR', message: 'boom' } }, 422), 'project-error', { stage: 'fit' }],
      [jsonResponse({ error: { code: 'EXECUTOR_BUSY', message: 'busy' } }, 503, { 'retry-after': '2' }), 'busy', { retryAfterMs: 2_000 }],
      [jsonResponse({ error: { code: 'RUNTIME_UNVERIFIED', message: 'canary pending' } }, 503, { 'retry-after': '30' }), 'runtime-unverified',
        { retryAfterMs: 30_000, code: 'RUNTIME_UNVERIFIED', status: 503 }],
      [jsonResponse({ error: { code: 'BASE_NOT_READY', message: 'building' } }, 503), 'unavailable', { code: 'BASE_NOT_READY' }],
      [jsonResponse({ error: { code: 'TIMEOUT', message: 'slow' } }, 504), 'timeout', {}],
      [jsonResponse({ error: { code: 'VALIDATION', message: 'bad files' } }, 400), 'validation', {}],
      [jsonResponse({ error: { code: 'ENV_STORAGE_FULL', message: 'full' } }, 507), 'storage-full', {}],
      [jsonResponse({ error: { code: 'NOT_FOUND', message: 'nope' } }, 404), 'not-found', {}],
      [jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'token' } }, 401), 'unauthorized', {}],
      [new Response('<html>oops</html>', { status: 502 }), 'unavailable', { status: 502 }],
      [new Response('{not json', { status: 200 }), 'invalid-response', {}],
      [jsonResponse({ ranking: 'nope' }), 'invalid-response', {}],
      [() => { throw new TypeError('fetch failed'); }, 'unavailable', {}],
    ];
    for (const [response, kind, extra] of cases) {
      vi.stubGlobal('fetch', vi.fn(async () => (typeof response === 'function' ? response() : response)));
      const error = await failure(rankWithExecutor({ ...TARGET, files: FILES }, { timeoutMs: 1_000 }));
      expect(error.kind, kind).toBe(kind);
      expect(error, kind).toMatchObject(extra);
      expect(error.message, kind).not.toContain('never-log-me');
      expect(JSON.stringify(error.logFields()), kind).not.toContain('never-log-me');
      expect(JSON.stringify(executorErrorLogFields(error)), kind).not.toContain('ZeroDivisionError');
    }
  });

  it('times out with an abort and bounds the response body', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })));
    const timeout = await failure(getExecutorBuild('build-1'));
    expect(timeout.kind).toBe('timeout');
    expect(timeout.message).toMatch(/timed out after/);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('x'.repeat(MAX_EXECUTOR_RESPONSE_BODY_BYTES + 1), { status: 200 })));
    const oversized = await failure(getExecutorBuild('build-1'));
    expect(oversized.kind).toBe('invalid-response');
    expect(oversized.message).toMatch(/exceeds/);
  });

  it('refuses request bodies above the executor limit before sending', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const huge = { 'recommender.py': 'x'.repeat(33 * 1024 * 1024) };
    const error = await failure(validateExecutorProject({ imageTag: null, baseId: 'b', files: huge, dataset: { videos: [], interactions: [] }, request: REQUEST }));
    expect(error.kind).toBe('invalid-request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a missing sandbox as already stopped and swallows failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    expect(await deleteExecutorSandboxes('exp-1')).toBe(true);
    const warn = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('down'); }));
    expect(await deleteExecutorSandboxes('exp-1', { warn })).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ kind: 'unavailable', experimentId: 'exp-1' }), expect.any(String));
  });
});
