import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../../config.js';
import { ExternalResponseTooLargeError, readExternalResponseText } from '../../lib/http-response.js';
import { PROJECT_LIMITS, PROJECT_VALIDATION_STAGES } from './project-files.js';
import {
  MAX_EXPERIMENT_RANK_CANDIDATES,
  type PythonExperimentCandidate,
  type PythonExperimentInteraction,
} from './python-filter-client.js';

// Typed client for the sandbox executor (contract P4). Every call carries the
// bearer token, bounds the response it reads and maps the executor's error
// codes to `ExecutorClientError` kinds. Project files and dataset rows are
// request payload only: they never appear in error messages or logs.

/** P4: JSON bodies <= 32 MiB. */
export const MAX_EXECUTOR_REQUEST_BODY_BYTES = 32 * 1024 * 1024;
export const MAX_EXECUTOR_RESPONSE_BODY_BYTES = 2 * 1024 * 1024;
/** Executor build logs are bounded at 64 KB; anything beyond is clipped. */
export const MAX_EXECUTOR_LOG_LENGTH = 64 * 1024;
const MAX_ERROR_DETAIL_LENGTH = 500;

export type ExecutorErrorKind =
  | 'not-configured'
  | 'unavailable'
  | 'timeout'
  | 'unauthorized'
  | 'busy'
  | 'runtime-unverified'
  | 'sandbox-cold'
  | 'project-error'
  | 'validation'
  | 'storage-full'
  | 'not-found'
  | 'invalid-request'
  | 'invalid-response';

export class ExecutorClientError extends Error {
  readonly kind: ExecutorErrorKind;
  readonly status: number | undefined;
  readonly code: string | undefined;
  /** Researcher-code failure stage (`project-error` only). */
  readonly stage: string | undefined;
  /** Suggested wait before retrying (`busy`, `runtime-unverified`). */
  readonly retryAfterMs: number | undefined;
  readonly requestId: string;

  constructor(kind: ExecutorErrorKind, message: string, details: {
    status?: number;
    code?: string;
    stage?: string;
    retryAfterMs?: number;
    requestId?: string;
  } = {}) {
    super(message);
    this.name = 'ExecutorClientError';
    this.kind = kind;
    this.status = details.status;
    this.code = details.code;
    this.stage = details.stage;
    this.retryAfterMs = details.retryAfterMs;
    this.requestId = details.requestId ?? '';
  }

  /** Fields safe to log: never the researcher's message text. */
  logFields(): Record<string, unknown> {
    return { kind: this.kind, status: this.status, code: this.code, stage: this.stage, requestId: this.requestId };
  }
}

export function isExecutorError(error: unknown, kind?: ExecutorErrorKind): error is ExecutorClientError {
  return error instanceof ExecutorClientError && (kind === undefined || error.kind === kind);
}

/** Fields safe to log for any error coming out of an executor call. */
export function executorErrorLogFields(error: unknown): Record<string, unknown> {
  if (error instanceof ExecutorClientError) return error.logFields();
  return { kind: 'unknown', name: error instanceof Error ? error.name : typeof error };
}

export function executorConfigured(): boolean {
  return config.EXECUTOR_URL.trim().length > 0;
}

const PackageSchema = z.object({
  name: z.string().min(1).max(200),
  version: z.string().max(200).default(''),
});

const RankedEntrySchema = z.object({
  videoId: z.string().min(1).max(500),
  score: z.number().finite(),
});

export const ExecutorReadinessSchema = z.object({
  ready: z.boolean(),
  runtime: z.string().max(80).optional(),
  // True unless the executor's runtime canary proved kernel isolation.
  insecureRuntime: z.boolean().optional(),
  runtimeVerified: z.boolean().optional(),
  bases: z.array(z.object({ id: z.string().max(120), ready: z.boolean() })).max(50).optional(),
  envBytes: z.number().nonnegative().optional(),
  envLimitBytes: z.number().nonnegative().optional(),
});

export const ExecutorBasesSchema = z.object({
  items: z.array(z.object({
    id: z.string().min(1).max(120),
    python: z.string().max(80).default(''),
    packages: z.array(PackageSchema).max(5_000).default([]),
  })).max(50),
});

export const ExecutorEnvironmentCreateSchema = z.object({
  buildId: z.string().max(200).default(''),
  imageTag: z.string().max(300).default(''),
  status: z.enum(['building', 'ready']),
  sizeBytes: z.number().nonnegative().optional(),
  packages: z.array(PackageSchema).max(5_000).optional(),
});

export const ExecutorBuildStatusSchema = z.object({
  buildId: z.string().max(200).default(''),
  imageTag: z.string().max(300).default(''),
  status: z.enum(['building', 'ready', 'failed']),
  sizeBytes: z.number().nonnegative().optional(),
  packages: z.array(PackageSchema).max(5_000).optional(),
  log: z.string().max(4 * MAX_EXECUTOR_LOG_LENGTH).default(''),
  error: z.string().max(20_000).optional(),
  // Reported once the build finished; charged on top of the flat reservation.
  durationMs: z.number().nonnegative().optional(),
  cpuMs: z.number().nonnegative().optional(),
});

export const ExecutorImageSchema = z.object({
  imageTag: z.string().max(300),
  sizeBytes: z.number().nonnegative(),
  packages: z.array(PackageSchema).max(5_000).default([]),
});

export const ExecutorValidationResultSchema = z.object({
  valid: z.boolean(),
  stage: z.enum(PROJECT_VALIDATION_STAGES).optional(),
  error: z.string().max(20_000).optional(),
  ranking: z.array(RankedEntrySchema).max(MAX_EXPERIMENT_RANK_CANDIDATES).optional(),
  output: z.string().max(4 * PROJECT_LIMITS.outputMaxBytes).default(''),
  // Traceback limited to the project's own frames, and where the failing
  // project line is (validation failures only; the executor sends null when
  // the failure is outside the project's files).
  traceback: z.string().max(20_000).nullish(),
  location: z.object({
    file: z.string().max(300),
    line: z.number().int().nonnegative().nullish(),
    function: z.string().max(200).nullish(),
  }).nullish(),
  durationMs: z.number().nonnegative().default(0),
  cpuMs: z.number().nonnegative().default(0),
});

export const ExecutorRankResultSchema = z.object({
  ranking: z.array(RankedEntrySchema).max(MAX_EXPERIMENT_RANK_CANDIDATES),
  warm: z.boolean().default(false),
  durationMs: z.number().nonnegative().default(0),
  cpuMs: z.number().nonnegative().default(0),
  fitMs: z.number().nonnegative().optional(),
});

export type ExecutorReadiness = z.infer<typeof ExecutorReadinessSchema>;
export type ExecutorBase = z.infer<typeof ExecutorBasesSchema>['items'][number];
export type ExecutorPackage = z.infer<typeof PackageSchema>;
export type ExecutorEnvironmentCreateResult = z.infer<typeof ExecutorEnvironmentCreateSchema>;
export type ExecutorBuildStatus = z.infer<typeof ExecutorBuildStatusSchema>;
export type ExecutorImage = z.infer<typeof ExecutorImageSchema>;
export type ExecutorValidationResult = z.infer<typeof ExecutorValidationResultSchema>;
export type ExecutorRankResult = z.infer<typeof ExecutorRankResultSchema>;

export interface ExecutorDataset {
  videos: PythonExperimentCandidate[];
  interactions: PythonExperimentInteraction[];
}

export interface ExecutorRankRequest {
  participantId: string;
  algorithmId: string;
  limit: number;
  sourceVideoId?: string;
  candidates: PythonExperimentCandidate[];
  interactions: PythonExperimentInteraction[];
}

export interface ExecutorProjectTarget {
  /** null = the base image alone. */
  imageTag: string | null;
  baseId: string;
}

const EmptySchema = z.unknown();

function executorEndpoint(path: string): string {
  const baseUrl = config.EXECUTOR_URL.trim();
  if (!baseUrl) {
    throw new ExecutorClientError('not-configured', 'Python projects are not enabled on this server');
  }
  try {
    return new URL(path.replace(/^\//, ''), baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
  } catch {
    throw new ExecutorClientError('not-configured', 'The sandbox executor URL is invalid');
  }
}

function retryAfterMs(response: Response): number | undefined {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(60_000, Math.ceil(seconds * 1_000)) : undefined;
}

function mapErrorStatus(
  status: number,
  code: string,
  detail: string,
  response: Response,
  requestId: string,
): ExecutorClientError {
  const suffix = detail ? `: ${detail}` : '';
  const details = { status, code, requestId };
  if (status === 401 || status === 403) {
    return new ExecutorClientError('unauthorized', `The sandbox executor rejected the API token (HTTP ${status})`, details);
  }
  if (status === 400) {
    return new ExecutorClientError('validation', detail || 'The sandbox executor rejected the request', details);
  }
  if (status === 404) {
    return new ExecutorClientError('not-found', detail || 'Not found on the sandbox executor', details);
  }
  if (status === 409 && code === 'SANDBOX_COLD') {
    return new ExecutorClientError('sandbox-cold', 'No warm sandbox matches; resend with files and dataset', details);
  }
  if (status === 422 && code === 'PROJECT_ERROR') {
    return new ExecutorClientError('project-error', detail || 'The project raised an error', details);
  }
  if (status === 503 && code === 'EXECUTOR_BUSY') {
    return new ExecutorClientError('busy', `The sandbox executor is busy${suffix}`, {
      ...details,
      retryAfterMs: retryAfterMs(response),
    });
  }
  // The executor refuses all work until its runtime canary proved kernel
  // isolation (executor/README.md); the detail is operator diagnostics.
  if (status === 503 && code === 'RUNTIME_UNVERIFIED') {
    return new ExecutorClientError('runtime-unverified', `The sandbox executor has not verified its runtime isolation${suffix}`, {
      ...details,
      retryAfterMs: retryAfterMs(response),
    });
  }
  if (status === 504 || code === 'TIMEOUT') {
    return new ExecutorClientError('timeout', `The sandbox execution timed out${suffix}`, details);
  }
  if (status === 507 || code === 'ENV_STORAGE_FULL') {
    return new ExecutorClientError('storage-full', `The sandbox executor's environment storage is full${suffix}`, details);
  }
  return new ExecutorClientError('unavailable', `The sandbox executor returned HTTP ${status}${suffix}`, details);
}

async function executorRequest<T>(input: {
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  payload?: unknown;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  timeoutMs: number;
  /** Treat these statuses as an empty success (204 / idempotent 404). */
  emptyStatuses?: readonly number[];
  /** Non-2xx statuses whose body is still the expected shape (readiness 503). */
  bodyStatuses?: readonly number[];
}): Promise<T> {
  const url = executorEndpoint(input.path);
  const requestId = randomUUID();
  const body = input.payload === undefined ? undefined : JSON.stringify(input.payload);
  if (body !== undefined && Buffer.byteLength(body, 'utf8') > MAX_EXECUTOR_REQUEST_BODY_BYTES) {
    throw new ExecutorClientError('invalid-request', 'The sandbox executor request exceeds the 32 MiB payload limit', { requestId });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  try {
    const response = await fetch(url, {
      method: input.method,
      headers: {
        Authorization: `Bearer ${config.EXECUTOR_TOKEN}`,
        'X-Request-ID': requestId,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body } : {}),
      signal: controller.signal,
    });
    if (input.emptyStatuses?.includes(response.status)) {
      await (response as Partial<Response>).body?.cancel().catch(() => undefined);
      return input.schema.parse(undefined);
    }
    const text = await readExternalResponseText(response, MAX_EXECUTOR_RESPONSE_BODY_BYTES);
    if (!response.ok && !input.bodyStatuses?.includes(response.status)) {
      let detail = '';
      let code = '';
      let stage: string | undefined;
      try {
        // `{ error: { code, message, stage? } }`; PROJECT_ERROR may also carry
        // `stage`/`message` at the top level.
        const raw = JSON.parse(text) as { stage?: unknown; message?: unknown; error?: { message?: unknown; code?: unknown; stage?: unknown } };
        const message = typeof raw.error?.message === 'string' ? raw.error.message : typeof raw.message === 'string' ? raw.message : '';
        if (message) detail = message.slice(0, MAX_ERROR_DETAIL_LENGTH);
        if (typeof raw.error?.code === 'string') code = raw.error.code;
        const rawStage = typeof raw.error?.stage === 'string' ? raw.error.stage : typeof raw.stage === 'string' ? raw.stage : '';
        if (rawStage) stage = rawStage.slice(0, 40);
      } catch { /* status-only diagnostic */ }
      const error = mapErrorStatus(response.status, code, detail, response, requestId);
      if (error.kind === 'project-error' && stage) {
        throw new ExecutorClientError('project-error', error.message, { status: error.status, code, stage, requestId });
      }
      throw error;
    }
    let raw: unknown;
    try {
      raw = text.trim() ? JSON.parse(text) : undefined;
    } catch {
      throw new ExecutorClientError('invalid-response', `The sandbox executor returned invalid JSON (request ${requestId})`, { requestId });
    }
    const parsed = input.schema.safeParse(raw);
    if (!parsed.success) {
      throw new ExecutorClientError(
        'invalid-response',
        `The sandbox executor returned an unexpected response: ${parsed.error.issues[0]?.message ?? 'unknown error'} (request ${requestId})`,
        { requestId },
      );
    }
    return parsed.data;
  } catch (error) {
    if (error instanceof ExecutorClientError) throw error;
    if (error instanceof ExternalResponseTooLargeError) {
      throw new ExecutorClientError('invalid-response', `The sandbox executor response exceeds the ${MAX_EXECUTOR_RESPONSE_BODY_BYTES}-byte limit`, { requestId });
    }
    if (error instanceof Error && error.name === 'AbortError') {
      throw new ExecutorClientError('timeout', `The sandbox executor request timed out after ${input.timeoutMs} ms`, { requestId });
    }
    throw new ExecutorClientError('unavailable', `The sandbox executor could not be reached (request ${requestId})`, { requestId });
  } finally {
    clearTimeout(timer);
  }
}

/** `GET /readyz`; a `503` (busy, base image building, runtime not verified) still reports its body. */
export function executorReadiness(options: { timeoutMs?: number } = {}): Promise<ExecutorReadiness> {
  return executorRequest({
    method: 'GET',
    path: '/readyz',
    schema: ExecutorReadinessSchema,
    timeoutMs: options.timeoutMs ?? Math.min(2_000, config.EXECUTOR_TIMEOUT_MS),
    bodyStatuses: [503],
  });
}

export async function listExecutorBases(): Promise<ExecutorBase[]> {
  const result = await executorRequest({
    method: 'GET',
    path: '/bases',
    schema: ExecutorBasesSchema,
    timeoutMs: config.EXECUTOR_TIMEOUT_MS,
  });
  return result.items;
}

/**
 * Contract C19: calls that run or build researcher code carry `tenantId` (the
 * experiment owner's / researcher's user id); the executor requires it and
 * caps executions, warm sandboxes and builds per tenant.
 */
export function createExecutorEnvironment(input: { tenantId: string; baseId: string; requirements: string }): Promise<ExecutorEnvironmentCreateResult> {
  return executorRequest({
    method: 'POST',
    path: '/environments',
    payload: { tenantId: input.tenantId, baseId: input.baseId, requirements: input.requirements },
    schema: ExecutorEnvironmentCreateSchema,
    timeoutMs: config.EXECUTOR_TIMEOUT_MS,
  });
}

export function getExecutorBuild(buildId: string): Promise<ExecutorBuildStatus> {
  return executorRequest({
    method: 'GET',
    path: `/environments/builds/${encodeURIComponent(buildId)}`,
    schema: ExecutorBuildStatusSchema,
    timeoutMs: config.EXECUTOR_TIMEOUT_MS,
  });
}

export function getExecutorImage(imageTag: string): Promise<ExecutorImage> {
  return executorRequest({
    method: 'GET',
    path: `/environments/images/${encodeURIComponent(imageTag)}`,
    schema: ExecutorImageSchema,
    timeoutMs: config.EXECUTOR_TIMEOUT_MS,
  });
}

/** Removes an environment image (and stops sandboxes using it); a missing image is already gone. */
export async function deleteExecutorImage(imageTag: string): Promise<void> {
  await executorRequest({
    method: 'DELETE',
    path: `/environments/images/${encodeURIComponent(imageTag)}`,
    schema: EmptySchema,
    timeoutMs: config.EXECUTOR_TIMEOUT_MS,
    emptyStatuses: [204, 404],
  });
}

export function validateExecutorProject(input: ExecutorProjectTarget & {
  tenantId: string;
  files: Record<string, string>;
  dataset: ExecutorDataset;
  request: ExecutorRankRequest;
}): Promise<ExecutorValidationResult> {
  return executorRequest({
    method: 'POST',
    path: '/projects/validate',
    payload: {
      tenantId: input.tenantId,
      imageTag: input.imageTag,
      baseId: input.baseId,
      files: input.files,
      dataset: input.dataset,
      request: input.request,
    },
    schema: ExecutorValidationResultSchema,
    timeoutMs: config.EXECUTOR_VALIDATE_TIMEOUT_MS,
  });
}

export interface ExecutorRankInput extends ExecutorProjectTarget {
  /** The experiment owner's user id (contract C19). */
  tenantId: string;
  experimentId: string;
  projectHash: string;
  datasetVersion: string;
  request: ExecutorRankRequest;
  /** Sent only after `409 SANDBOX_COLD`. */
  files?: Record<string, string>;
  dataset?: ExecutorDataset;
}

/**
 * `POST /rank`. Without `files`/`dataset` the executor answers `409 SANDBOX_COLD`
 * (`ExecutorClientError` kind `sandbox-cold`) when no warm sandbox matches.
 */
export function rankWithExecutor(input: ExecutorRankInput, options: { timeoutMs: number }): Promise<ExecutorRankResult> {
  return executorRequest({
    method: 'POST',
    path: '/rank',
    payload: {
      tenantId: input.tenantId,
      experimentId: input.experimentId,
      projectHash: input.projectHash,
      imageTag: input.imageTag,
      baseId: input.baseId,
      datasetVersion: input.datasetVersion,
      ...(input.files ? { files: input.files } : {}),
      ...(input.dataset ? { dataset: input.dataset } : {}),
      request: input.request,
    },
    schema: ExecutorRankResultSchema,
    timeoutMs: options.timeoutMs,
  });
}

/**
 * Stops the warm sandboxes of an experiment. Best effort: resolves `false`
 * (after logging safe fields) instead of throwing, and is a no-op when the
 * executor is not configured.
 */
export async function deleteExecutorSandboxes(
  experimentId: string,
  logger?: { warn: (obj: Record<string, unknown>, msg: string) => void },
): Promise<boolean> {
  if (!executorConfigured()) return false;
  try {
    await executorRequest({
      method: 'DELETE',
      path: `/sandboxes/${encodeURIComponent(experimentId)}`,
      schema: EmptySchema,
      timeoutMs: config.EXECUTOR_TIMEOUT_MS,
      emptyStatuses: [204, 404],
    });
    return true;
  } catch (error) {
    logger?.warn({ ...executorErrorLogFields(error), experimentId }, 'failed to stop executor sandboxes');
    return false;
  }
}
