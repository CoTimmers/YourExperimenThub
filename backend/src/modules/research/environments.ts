import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { config } from '../../config.js';
import { AppError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import {
  BUILD_COMPUTE_CHARGE_MS,
  computeSecondsUsedToday,
  recordComputeUsage,
} from './compute-usage.js';
import {
  ExecutorClientError,
  MAX_EXECUTOR_LOG_LENGTH,
  createExecutorEnvironment,
  deleteExecutorImage,
  executorConfigured,
  executorErrorLogFields,
  executorReadiness,
  getExecutorBuild,
  listExecutorBases,
  type ExecutorBase,
  type ExecutorBuildStatus,
  type ExecutorPackage,
} from './executor-client.js';
import { jsonArray, withoutNul } from './shared.js';

// Researcher environments (contract P3/P5): records, quotas and the build
// status mirror of the executor. Rows with the same requirementsHash share
// one executor image; the executor forgets a build when it restarts, which
// the refresh turns into a failed row the researcher can rebuild.

export const ENVIRONMENT_QUOTA_EXCEEDED_CODE = 'ENVIRONMENT_QUOTA_EXCEEDED';
export const ENVIRONMENT_IN_USE_CODE = 'ENVIRONMENT_IN_USE';
export const EXECUTOR_UNAVAILABLE_CODE = 'EXECUTOR_UNAVAILABLE';
export const EXECUTOR_BUSY_CODE = 'EXECUTOR_BUSY';
/** The executor refuses researcher code until its sandbox runtime proved isolation (executor `503 RUNTIME_UNVERIFIED`). */
export const RUNTIME_UNVERIFIED_CODE = 'RUNTIME_UNVERIFIED';
export const ENV_STORAGE_FULL_CODE = 'ENV_STORAGE_FULL';
export const PYTHON_PROJECTS_DISABLED_MESSAGE = 'Python projects are not enabled on this server';
export const INSECURE_EXECUTOR_MESSAGE =
  'Python projects are disabled: the sandbox executor runs researcher code without kernel isolation '
  + '(its runtime did not prove gVisor isolation). The operator must install gVisor or set ALLOW_INSECURE_EXECUTOR=true.';
export const BUILD_INTERRUPTED_MESSAGE = 'Build interrupted; start it again';
/**
 * A creation reserves its row (building, no build id yet) before calling the
 * executor; refreshes leave such a row alone for this long.
 */
export const ENVIRONMENT_RESERVATION_GRACE_MS = 2 * 60 * 1000;
export const ENVIRONMENT_IMAGE_MISSING_MESSAGE =
  'The environment image is missing on the sandbox executor; rebuild the environment.';

/** A `building` row is asked about at most this often (the dashboard polls). */
export const ENVIRONMENT_REFRESH_THROTTLE_MS = 2_000;
/** The background worker only touches rows nobody refreshed recently. */
export const ENVIRONMENT_BACKGROUND_REFRESH_MS = 30_000;
const MAX_ENVIRONMENT_ERROR_LENGTH = 4_000;
const BASES_CACHE_TTL_MS = 60_000;
const READINESS_CACHE_TTL_MS = 10_000;

export type ResearchEnvironmentRow = Prisma.ResearchEnvironmentGetPayload<{}>;

export function pythonProjectsDisabled(): AppError {
  return new AppError(400, 'VALIDATION', PYTHON_PROJECTS_DISABLED_MESSAGE);
}

/** Throws `400 VALIDATION` when `EXECUTOR_URL` is empty. */
export function requirePythonProjects(): void {
  if (!executorConfigured()) throw pythonProjectsDisabled();
}

/** The executor's `Retry-After`, forwarded to the client (whole seconds). */
function retryAfterHeader(error: ExecutorClientError): Record<string, string> {
  return error.retryAfterMs ? { 'retry-after': String(Math.max(1, Math.ceil(error.retryAfterMs / 1_000))) } : {};
}

/** Maps executor call failures on researcher-facing routes to API errors. */
export function executorRouteError(error: unknown, action: string): AppError {
  if (error instanceof ExecutorClientError) {
    switch (error.kind) {
      case 'not-configured':
        return pythonProjectsDisabled();
      case 'validation':
        return new AppError(400, 'VALIDATION', error.message);
      case 'busy':
        return new AppError(
          503,
          EXECUTOR_BUSY_CODE,
          `${action} could not start because the sandbox executor is busy. Try again shortly.`,
          retryAfterHeader(error),
        );
      case 'runtime-unverified':
        return new AppError(
          503,
          RUNTIME_UNVERIFIED_CODE,
          `${action} was refused: the sandbox executor has not yet verified that its sandbox runtime isolates researcher code. `
            + 'Try again in a few minutes; if this persists, the operator must check the executor runtime.',
          retryAfterHeader(error),
        );
      case 'storage-full':
        return new AppError(507, ENV_STORAGE_FULL_CODE, `${action} was refused: the server's environment storage is full. Delete unused environments or ask the operator to raise the cap.`);
      case 'timeout':
        return new AppError(503, EXECUTOR_UNAVAILABLE_CODE, `${action} did not finish in time: ${error.message}`);
      default:
        break;
    }
  }
  const reason = error instanceof ExecutorClientError ? error.message : 'The sandbox executor failed';
  return new AppError(503, EXECUTOR_UNAVAILABLE_CODE, `${action} could not be completed because the sandbox executor is unavailable. ${reason}`);
}

export function environmentLimits() {
  return {
    maxEnvironments: config.RESEARCH_MAX_ENVIRONMENTS,
    maxTotalBytes: config.RESEARCH_MAX_ENVIRONMENT_TOTAL_MB * 1024 * 1024,
    maxEnvironmentBytes: config.RESEARCH_MAX_ENVIRONMENT_MB * 1024 * 1024,
    dailyComputeSeconds: config.RESEARCH_DAILY_COMPUTE_SECONDS,
  };
}

function parsePackages(stored: Prisma.JsonValue): ExecutorPackage[] {
  return jsonArray(stored).flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.name !== 'string') return [];
    return [{ name: item.name.slice(0, 200), version: typeof item.version === 'string' ? item.version.slice(0, 200) : '' }];
  });
}

/** jsonb value of the `packages` column for an executor report. */
function packagesColumn(packages: readonly ExecutorPackage[] | undefined): Prisma.InputJsonValue {
  return withoutNul((packages ?? []).map((item) => ({ name: item.name, version: item.version })));
}

export function toEnvironmentPayload(row: ResearchEnvironmentRow) {
  return {
    id: row.id,
    name: row.name,
    baseId: row.baseId,
    requirements: row.requirements,
    status: row.status,
    sizeBytes: Number(row.sizeBytes),
    packages: parsePackages(row.packages),
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type EnvironmentPayload = ReturnType<typeof toEnvironmentPayload>;

export async function ownerEnvironmentUsage(
  ownerId: string,
  db: Pick<typeof prisma, 'researchEnvironment'> = prisma,
) {
  const [environments, bytes, computeSecondsToday] = await Promise.all([
    db.researchEnvironment.count({ where: { ownerId } }),
    db.researchEnvironment.aggregate({ where: { ownerId }, _sum: { sizeBytes: true } }),
    computeSecondsUsedToday(ownerId),
  ]);
  return { environments, totalBytes: Number(bytes._sum.sizeBytes ?? 0n), computeSecondsToday };
}

// ---- executor caches -------------------------------------------------------

let basesCache: { at: number; items: ExecutorBase[] } | null = null;
let readinessCache: { at: number; ready: boolean } | null = null;
/**
 * Last known runtime verdict of the executor. Sticky across failed readiness
 * calls (a busy executor may time out /readyz); unknown until first read.
 */
let lastInsecureRuntime: boolean | null = null;

/** Drops the cached executor answers (tests, and after configuration changes). */
export function resetExecutorCaches(): void {
  basesCache = null;
  readinessCache = null;
  lastInsecureRuntime = null;
}

export async function listExecutorBasesCached(): Promise<ExecutorBase[]> {
  const now = Date.now();
  if (basesCache && now - basesCache.at < BASES_CACHE_TTL_MS) return basesCache.items;
  const items = await listExecutorBases();
  basesCache = { at: now, items };
  return items;
}

/**
 * Whether researcher code may run on an executor reporting this runtime:
 * always outside production; in production only when the executor proved
 * kernel isolation (`insecureRuntime: false`) or ALLOW_INSECURE_EXECUTOR is set.
 */
export function executorRuntimeAcceptable(insecureRuntime: boolean | undefined): boolean {
  if (insecureRuntime === false) return true;
  return config.NODE_ENV !== 'production' || config.ALLOW_INSECURE_EXECUTOR;
}

async function refreshReadiness(): Promise<{ ready: boolean }> {
  const now = Date.now();
  if (readinessCache && now - readinessCache.at < READINESS_CACHE_TTL_MS) return readinessCache;
  let ready = false;
  try {
    const readiness = await executorReadiness();
    lastInsecureRuntime = readiness.insecureRuntime ?? true;
    ready = readiness.ready && executorRuntimeAcceptable(lastInsecureRuntime);
  } catch {
    ready = false;
  }
  readinessCache = { at: now, ready };
  return readinessCache;
}

/** `pythonProjects` capability: executor configured, ready and running an acceptable runtime (cached briefly). */
export async function pythonProjectsAvailable(): Promise<boolean> {
  if (!executorConfigured()) return false;
  return (await refreshReadiness()).ready;
}

/**
 * Throws `400 VALIDATION` before researcher code is sent to an executor whose
 * last known runtime is not acceptable (see `executorRuntimeAcceptable`).
 * Unknown (never read) counts as unacceptable in production.
 */
export async function assertExecutorRuntimeAcceptable(): Promise<void> {
  if (!(await executorRuntimeBlocked())) return;
  throw new AppError(400, 'VALIDATION', INSECURE_EXECUTOR_MESSAGE);
}

/** True when researcher code must not be sent to the executor (see above). */
export async function executorRuntimeBlocked(): Promise<boolean> {
  if (!executorConfigured()) return false;
  if (executorRuntimeAcceptable(undefined)) return false; // not production, or explicitly allowed
  await refreshReadiness();
  return lastInsecureRuntime !== false;
}

// ---- builds ----------------------------------------------------------------

function clipLog(value: string): string {
  return value.length > MAX_EXECUTOR_LOG_LENGTH
    ? `${value.slice(0, MAX_EXECUTOR_LOG_LENGTH - 40)}\n[log truncated at ${MAX_EXECUTOR_LOG_LENGTH} bytes]`
    : value;
}

function clipError(value: string): string {
  return value.length > MAX_ENVIRONMENT_ERROR_LENGTH ? `${value.slice(0, MAX_ENVIRONMENT_ERROR_LENGTH - 1)}…` : value;
}

/**
 * Asks the executor to build (or reuse) the image for normalized requirements.
 * A started build is charged to the researcher's compute budget; an already
 * existing image costs nothing.
 */
export async function requestEnvironmentBuild(input: {
  ownerId: string;
  baseId: string;
  normalizedRequirements: string;
  logger?: FastifyBaseLogger;
}) {
  const result = await createExecutorEnvironment({
    tenantId: input.ownerId,
    baseId: input.baseId,
    requirements: input.normalizedRequirements,
  });
  if (result.status === 'building') await recordComputeUsage(input.ownerId, BUILD_COMPUTE_CHARGE_MS, input.logger);
  return result;
}

/** Column values for a fresh executor answer to `POST /environments`. */
export function buildStartData(result: Awaited<ReturnType<typeof requestEnvironmentBuild>>) {
  return {
    buildId: result.buildId,
    imageTag: result.imageTag,
    status: result.status,
    sizeBytes: BigInt(Math.floor(result.sizeBytes ?? 0)),
    packages: packagesColumn(result.packages),
    error: '',
    log: '',
    refreshedAt: new Date(),
  };
}

/**
 * Applies a build status to a `building` row. The conditional update makes the
 * transition idempotent across replicas: only one of several concurrent
 * refreshes changes the row.
 */
async function applyBuildStatus(row: ResearchEnvironmentRow, status: ExecutorBuildStatus, logger?: FastifyBaseLogger): Promise<ResearchEnvironmentRow> {
  const now = new Date();
  if (status.status === 'building') {
    await prisma.researchEnvironment.updateMany({
      where: { id: row.id, status: 'building' },
      data: { log: clipLog(status.log), refreshedAt: now, ...(status.imageTag ? { imageTag: status.imageTag } : {}) },
    });
  } else {
    const data: Prisma.ResearchEnvironmentUpdateManyMutationInput = status.status === 'ready'
      ? {
          status: 'ready',
          imageTag: status.imageTag || row.imageTag,
          sizeBytes: BigInt(Math.floor(status.sizeBytes ?? 0)),
          packages: packagesColumn(status.packages),
          error: '',
          log: clipLog(status.log),
          refreshedAt: now,
        }
      : {
          // Failed rows hold no image: only rows that can run count as references.
          status: 'failed',
          imageTag: '',
          error: clipError(status.error || 'The build failed'),
          log: clipLog(status.log),
          refreshedAt: now,
        };
    const applied = await prisma.researchEnvironment.updateMany({ where: { id: row.id, status: 'building' }, data });
    if (applied.count === 1) {
      // Exactly one replica applies the transition, so the build's actual CPU
      // time beyond the flat reservation taken at start is charged once.
      const extraMs = (status.cpuMs ?? 0) - BUILD_COMPUTE_CHARGE_MS;
      if (extraMs > 0) await recordComputeUsage(row.ownerId, extraMs, logger);
      if (status.status === 'ready') await enforceTotalBytesQuota(row.id, row.ownerId, logger);
    }
  }
  return prisma.researchEnvironment.findUniqueOrThrow({ where: { id: row.id } });
}

/**
 * A build's size is only known when it is ready. When it pushes the owner's
 * total over the quota the environment is failed (and its image released) so
 * the hard limit holds even though creation was allowed.
 */
async function enforceTotalBytesQuota(environmentId: string, ownerId: string, logger?: FastifyBaseLogger): Promise<void> {
  const totals = await prisma.researchEnvironment.aggregate({ where: { ownerId }, _sum: { sizeBytes: true } });
  const totalBytes = Number(totals._sum.sizeBytes ?? 0n);
  const { maxTotalBytes } = environmentLimits();
  if (totalBytes <= maxTotalBytes) return;
  const row = await prisma.researchEnvironment.findUnique({ where: { id: environmentId } });
  if (!row || row.status !== 'ready') return;
  const failed = await prisma.researchEnvironment.updateMany({
    where: { id: environmentId, status: 'ready' },
    data: {
      status: 'failed',
      imageTag: '',
      sizeBytes: 0n,
      error: `Environment quota exceeded: this environment is ${formatMb(Number(row.sizeBytes))} and would bring your total to `
        + `${formatMb(totalBytes)} (limit ${formatMb(maxTotalBytes)}). Delete another environment or pin fewer packages.`,
    },
  });
  if (failed.count === 1 && row.imageTag) await releaseEnvironmentImage(row.imageTag, logger);
}

function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) || mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

/** Refreshes a `building` row from the executor (throttled); other statuses are returned as they are. */
export async function refreshEnvironment(
  row: ResearchEnvironmentRow,
  options: { logger?: FastifyBaseLogger; force?: boolean } = {},
): Promise<ResearchEnvironmentRow> {
  if (row.status !== 'building' || !executorConfigured()) return row;
  if (!options.force && row.refreshedAt && Date.now() - row.refreshedAt.getTime() < ENVIRONMENT_REFRESH_THROTTLE_MS) return row;
  if (!row.buildId) {
    // A reservation whose executor call is still in flight.
    if (Date.now() - row.createdAt.getTime() < ENVIRONMENT_RESERVATION_GRACE_MS) return row;
    // Otherwise the creating request died between reservation and answer:
    // the row can never be resolved.
    await prisma.researchEnvironment.updateMany({
      where: { id: row.id, status: 'building' },
      data: { status: 'failed', imageTag: '', error: BUILD_INTERRUPTED_MESSAGE, refreshedAt: new Date() },
    });
    return prisma.researchEnvironment.findUniqueOrThrow({ where: { id: row.id } });
  }
  try {
    const status = await getExecutorBuild(row.buildId);
    return await applyBuildStatus(row, status, options.logger);
  } catch (error) {
    if (error instanceof ExecutorClientError && error.kind === 'not-found') {
      // The executor restarted and forgot the build.
      await prisma.researchEnvironment.updateMany({
        where: { id: row.id, status: 'building' },
        data: { status: 'failed', imageTag: '', error: BUILD_INTERRUPTED_MESSAGE, refreshedAt: new Date() },
      });
      return prisma.researchEnvironment.findUniqueOrThrow({ where: { id: row.id } });
    }
    options.logger?.warn({ ...executorErrorLogFields(error), environmentId: row.id }, 'environment build refresh failed');
    return row;
  }
}

export async function refreshEnvironments(rows: ResearchEnvironmentRow[], logger?: FastifyBaseLogger): Promise<ResearchEnvironmentRow[]> {
  return Promise.all(rows.map((row) => refreshEnvironment(row, { logger })));
}

/** Background pass over `building` rows nobody refreshed recently (bounded). */
export async function refreshStaleBuildingEnvironments(logger?: FastifyBaseLogger): Promise<number> {
  if (!executorConfigured()) return 0;
  const cutoff = new Date(Date.now() - ENVIRONMENT_BACKGROUND_REFRESH_MS);
  const rows = await prisma.researchEnvironment.findMany({
    where: { status: 'building', OR: [{ refreshedAt: null }, { refreshedAt: { lt: cutoff } }] },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: 25,
  });
  for (const row of rows) await refreshEnvironment(row, { logger, force: true });
  return rows.length;
}

export function startEnvironmentRefreshWorker(logger: FastifyBaseLogger) {
  let current: Promise<void> | null = null;
  const run = (): Promise<void> => {
    if (current) return current;
    current = refreshStaleBuildingEnvironments(logger)
      .then(() => undefined)
      .catch((err: unknown) => logger.warn({ err }, 'environment refresh worker failed'))
      .finally(() => {
        current = null;
      });
    return current;
  };
  const interval = setInterval(() => {
    void run();
  }, ENVIRONMENT_BACKGROUND_REFRESH_MS);
  interval.unref();
  return {
    stop: () => clearInterval(interval),
    run,
  };
}

// ---- experiment references ---------------------------------------------------

/**
 * Checks an experiment's project settings on save/publish (contract P5): the
 * feature must be enabled, a referenced environment must belong to the owner,
 * and a published experiment may only reference a `ready` one (drafts may
 * point at a building or failed build).
 */
export async function assertExperimentProjectConfiguration(
  experiment: {
    status: string;
    customAlgorithmMode: string;
    customAlgorithmName: string;
    customProjectFiles: Readonly<Record<string, string>>;
    customProjectEnvironmentId: string;
  },
  ownerId: string,
): Promise<void> {
  if (experiment.customAlgorithmMode !== 'project') return;
  const hasFiles = Object.keys(experiment.customProjectFiles).length > 0;
  const configured = hasFiles || experiment.customAlgorithmName.trim().length > 0;
  const environmentId = experiment.customProjectEnvironmentId.trim();
  if (!configured && !environmentId) return;
  if (!executorConfigured()) throw pythonProjectsDisabled();
  if (!environmentId) return;
  const environment = await prisma.researchEnvironment.findFirst({
    where: { id: environmentId, ownerId },
    select: { name: true, status: true },
  });
  if (!environment) throw new AppError(400, 'VALIDATION', 'customProjectEnvironmentId: Unknown environment');
  if (experiment.status === 'published' && environment.status !== 'ready') {
    throw new AppError(
      400,
      'VALIDATION',
      `customProjectEnvironmentId: The environment "${environment.name}" is not ready (status: ${environment.status}). `
      + 'Wait for the build to finish or choose another environment before publishing.',
    );
  }
}

// ---- deletion --------------------------------------------------------------

/** Experiments (any status, archived included) referencing the environment (`409 ENVIRONMENT_IN_USE`, contract C18). */
export function environmentInUseCount(
  environmentId: string,
  db: Pick<typeof prisma, 'researchExperiment'> = prisma,
): Promise<number> {
  return db.researchExperiment.count({ where: { customProjectEnvironmentId: environmentId } });
}

/**
 * Deletes the executor image when no environment row references it any more
 * (identical requirements share one image). Best effort: a failure is logged
 * and the executor's own storage accounting keeps the image until retried.
 */
export async function releaseEnvironmentImage(imageTag: string, logger?: FastifyBaseLogger): Promise<boolean> {
  if (!imageTag || !executorConfigured()) return false;
  const references = await prisma.researchEnvironment.count({ where: { imageTag } });
  if (references > 0) return false;
  try {
    await deleteExecutorImage(imageTag);
    return true;
  } catch (error) {
    logger?.warn({ ...executorErrorLogFields(error), imageTag }, 'failed to delete executor image');
    return false;
  }
}

/** Marks the environment as used (at most once per hour per row per replica). */
const lastUsedMarks = new Map<string, number>();
/**
 * The executor answered `404 IMAGE_NOT_FOUND` for a ready environment (image
 * removed out of band, executor host replaced): every row using that image is
 * marked failed so the researcher sees it and can rebuild.
 */
export async function markEnvironmentImageMissing(imageTag: string): Promise<void> {
  if (!imageTag) return;
  await prisma.researchEnvironment.updateMany({
    where: { imageTag, status: 'ready' },
    data: { status: 'failed', imageTag: '', error: ENVIRONMENT_IMAGE_MISSING_MESSAGE, refreshedAt: new Date() },
  });
}

export function markEnvironmentUsed(environmentId: string): void {
  const now = Date.now();
  const last = lastUsedMarks.get(environmentId) ?? 0;
  if (now - last < 60 * 60 * 1000) return;
  lastUsedMarks.set(environmentId, now);
  void prisma.researchEnvironment.updateMany({ where: { id: environmentId }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
}
