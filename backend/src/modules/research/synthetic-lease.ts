import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../../lib/prisma.js';

// Synthetic runs execute inside an API process as a detached job. Without a
// durable queue the only defence against lost or duplicated runs is a lease:
// the claiming request stores a lease id, the runner bumps a heartbeat on
// every LLM attempt and persisted step and verifies the lease before writing,
// and a run whose heartbeat goes stale is reclaimable/reconciled as failed.

/**
 * Reclaim threshold. The longest legitimate gap between heartbeats is one
 * provider attempt (30 s timeout) plus one retry delay (<= 60 s), a Python
 * ranking call (<= 60 s) or one enrichment batch (< 30 s); 5 minutes leaves
 * ample margin.
 */
export const SYNTHETIC_RUN_STALE_MS = 5 * 60 * 1000;
/** How often stale runs are reconciled while the process is up. */
export const SYNTHETIC_RUN_SWEEP_INTERVAL_MS = 60 * 1000;

const ACTIVE_STATUSES = ['queued', 'running'] as const;

export class SyntheticRunLeaseLostError extends Error {
  constructor(experimentId: string) {
    super(`Synthetic run lease for experiment ${experimentId} is no longer held by this process`);
    this.name = 'SyntheticRunLeaseLostError';
  }
}

export interface SyntheticRunLease {
  experimentId: string;
  leaseId: string;
  signal: AbortSignal;
}

interface ActiveRun {
  leaseId: string;
  controller: AbortController;
  done: Promise<void>;
}

const activeRuns = new Map<string, ActiveRun>();

export function staleHeartbeatBefore(now = new Date()): Date {
  return new Date(now.getTime() - SYNTHETIC_RUN_STALE_MS);
}

/**
 * Claims the run for `experimentId`: succeeds when no run is queued/running or
 * the current one stopped heartbeating. Returns the lease id or null when a
 * live run holds the experiment.
 */
/** True while a run of the experiment is queued/running with a fresh heartbeat. */
export async function syntheticRunIsLive(experimentId: string, now = new Date()): Promise<boolean> {
  const live = await prisma.researchExperiment.count({
    where: {
      id: experimentId,
      syntheticRunStatus: { in: [...ACTIVE_STATUSES] },
      syntheticRunHeartbeatAt: { gte: staleHeartbeatBefore(now) },
    },
  });
  return live > 0;
}

export async function claimSyntheticRun(
  experimentId: string,
  ownerId: string,
): Promise<string | null> {
  const leaseId = randomUUID();
  const now = new Date();
  const claimed = await prisma.researchExperiment.updateMany({
    where: {
      id: experimentId,
      ownerId,
      OR: [
        { syntheticRunStatus: { notIn: [...ACTIVE_STATUSES] } },
        { syntheticRunHeartbeatAt: null },
        { syntheticRunHeartbeatAt: { lt: staleHeartbeatBefore(now) } },
      ],
    },
    data: {
      syntheticRunStatus: 'queued',
      syntheticRunCompleted: 0,
      syntheticRunError: '',
      syntheticRunLeaseId: leaseId,
      syntheticRunHeartbeatAt: now,
      updatedAt: now,
    },
  });
  return claimed.count === 1 ? leaseId : null;
}

/**
 * Bumps the heartbeat (and optionally other run fields) if and only if this
 * process still holds the lease on an active run; otherwise the run was
 * reclaimed or reconciled and the caller must stop persisting.
 */
export async function heartbeatSyntheticRun(
  lease: SyntheticRunLease,
  data: {
    syntheticRunStatus?: 'running';
    syntheticRunCompleted?: number;
    syntheticRunTotal?: number;
    participantCount?: number;
  } = {},
): Promise<void> {
  if (lease.signal.aborted) throw new SyntheticRunLeaseLostError(lease.experimentId);
  const result = await prisma.researchExperiment.updateMany({
    where: {
      id: lease.experimentId,
      syntheticRunLeaseId: lease.leaseId,
      syntheticRunStatus: { in: [...ACTIVE_STATUSES] },
    },
    data: { ...data, syntheticRunHeartbeatAt: new Date(), updatedAt: new Date() },
  });
  if (result.count !== 1) throw new SyntheticRunLeaseLostError(lease.experimentId);
}

/** Terminal write, conditional on still owning an active run. Returns false when the lease was lost. */
export async function finishSyntheticRun(
  lease: Pick<SyntheticRunLease, 'experimentId' | 'leaseId'>,
  data: { status: 'completed' | 'failed'; completed: number; error: string; participantCount?: number },
): Promise<boolean> {
  const result = await prisma.researchExperiment.updateMany({
    where: {
      id: lease.experimentId,
      syntheticRunLeaseId: lease.leaseId,
      syntheticRunStatus: { in: [...ACTIVE_STATUSES] },
    },
    data: {
      syntheticRunStatus: data.status,
      syntheticRunCompleted: data.completed,
      syntheticRunError: data.error.slice(0, 5_000),
      ...(data.participantCount !== undefined ? { participantCount: data.participantCount } : {}),
      syntheticRunLeaseId: '',
      updatedAt: new Date(),
    },
  });
  return result.count === 1;
}

/** Audit rows still `running` for an interrupted run can never complete; their persona results were never written. */
export async function failRunningCallRows(experimentId: string, message: string): Promise<void> {
  await prisma.researchExperimentSyntheticLlmCall.updateMany({
    where: { experimentId, status: 'running' },
    data: { status: 'failed', error: message.slice(0, 5_000) },
  });
  await prisma.researchExperimentSyntheticLlmCall.updateMany({
    where: { experimentId, resultStatus: 'pending' },
    data: { resultStatus: 'discarded' },
  });
}

export function isSyntheticRunInterrupted(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted)
    || error instanceof SyntheticRunLeaseLostError
    || (error instanceof Error && error.name === 'AbortError');
}

/**
 * Registers a run executing in this process so shutdown can abort it. The
 * returned lease carries the abort signal the runner must thread through
 * every network call and wait.
 */
export function registerActiveSyntheticRun(
  experimentId: string,
  leaseId: string,
  execute: (lease: SyntheticRunLease) => Promise<void>,
): Promise<void> {
  const controller = new AbortController();
  const lease: SyntheticRunLease = { experimentId, leaseId, signal: controller.signal };
  const done = execute(lease).finally(() => {
    if (activeRuns.get(experimentId)?.leaseId === leaseId) activeRuns.delete(experimentId);
  });
  activeRuns.set(experimentId, { leaseId, controller, done });
  return done;
}

export function activeSyntheticRunCount(): number {
  return activeRuns.size;
}

/**
 * Marks every run owned by this process as failed with `reason`, aborts its
 * in-flight work, and waits (bounded) for the runners to unwind.
 */
export async function abortActiveSyntheticRuns(reason: string, logger?: FastifyBaseLogger): Promise<void> {
  const runs = Array.from(activeRuns.entries());
  await Promise.all(runs.map(async ([experimentId, run]) => {
    try {
      const finished = await finishSyntheticRun({ experimentId, leaseId: run.leaseId }, {
        status: 'failed',
        completed: await currentCompleted(experimentId),
        error: reason,
      });
      if (finished) await failRunningCallRows(experimentId, reason);
    } catch (err) {
      logger?.warn({ err, experimentId }, 'failed to persist synthetic run interruption');
    }
    run.controller.abort(new DOMException(reason, 'AbortError'));
  }));
  await Promise.allSettled(runs.map(([, run]) => run.done));
}

/** How long `cancelSyntheticRun` waits for a runner of this process to unwind. */
const CANCEL_WAIT_MS = 10_000;

/**
 * Stops the queued/running synthetic run of one experiment (its owner is
 * deleting their account): the run is marked failed with `reason` whoever
 * holds its lease — a runner on another replica sees the lease gone at its
 * next heartbeat and stops — and a runner in this process is aborted and
 * awaited (bounded). Returns true when a run was active.
 */
export async function cancelSyntheticRun(experimentId: string, reason: string, logger?: FastifyBaseLogger): Promise<boolean> {
  const row = await prisma.researchExperiment.findUnique({
    where: { id: experimentId },
    select: { syntheticRunStatus: true, syntheticRunLeaseId: true, syntheticRunCompleted: true },
  });
  const active = row !== null && (ACTIVE_STATUSES as readonly string[]).includes(row.syntheticRunStatus);
  if (row && active) {
    const finished = await finishSyntheticRun({ experimentId, leaseId: row.syntheticRunLeaseId }, {
      status: 'failed',
      completed: row.syntheticRunCompleted,
      error: reason,
    });
    if (finished) await failRunningCallRows(experimentId, reason);
  }
  const local = activeRuns.get(experimentId);
  if (local) {
    local.controller.abort(new DOMException(reason, 'AbortError'));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      local.done.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CANCEL_WAIT_MS);
        timer.unref();
      }),
    ]);
    clearTimeout(timer);
    logger?.info({ experimentId }, 'synthetic run cancelled');
  }
  return active;
}

async function currentCompleted(experimentId: string): Promise<number> {
  const row = await prisma.researchExperiment.findUnique({
    where: { id: experimentId },
    select: { syntheticRunCompleted: true },
  });
  return row?.syntheticRunCompleted ?? 0;
}

/**
 * Fails queued/running runs whose heartbeat is stale (dead process) and their
 * dangling audit rows. Safe to run from every replica: the write is
 * conditional on the stale heartbeat, so a live run is never touched.
 */
export async function reconcileStaleSyntheticRuns(logger?: FastifyBaseLogger): Promise<number> {
  const now = new Date();
  const stale = await prisma.researchExperiment.findMany({
    where: {
      syntheticRunStatus: { in: [...ACTIVE_STATUSES] },
      OR: [
        { syntheticRunHeartbeatAt: null },
        { syntheticRunHeartbeatAt: { lt: staleHeartbeatBefore(now) } },
      ],
    },
    select: { id: true, syntheticRunLeaseId: true, syntheticRunHeartbeatAt: true, syntheticRunCompleted: true },
  });
  let reconciled = 0;
  for (const run of stale) {
    const message = 'Interrupted: the run stopped reporting progress (server restart or crash) and was marked failed';
    const result = await prisma.researchExperiment.updateMany({
      where: {
        id: run.id,
        syntheticRunLeaseId: run.syntheticRunLeaseId,
        syntheticRunStatus: { in: [...ACTIVE_STATUSES] },
        OR: [
          { syntheticRunHeartbeatAt: null },
          { syntheticRunHeartbeatAt: { lt: staleHeartbeatBefore(now) } },
        ],
      },
      data: {
        syntheticRunStatus: 'failed',
        syntheticRunError: message,
        syntheticRunLeaseId: '',
        updatedAt: now,
      },
    });
    if (result.count !== 1) continue;
    await failRunningCallRows(run.id, message);
    reconciled += 1;
    logger?.warn({ experimentId: run.id, lastHeartbeatAt: run.syntheticRunHeartbeatAt }, 'stale synthetic run marked failed');
  }
  return reconciled;
}

/** Boot-time and periodic reconciliation of stale runs. */
export function startSyntheticRunSupervisor(logger: FastifyBaseLogger) {
  const sweep = async () => {
    try {
      await reconcileStaleSyntheticRuns(logger);
    } catch (err) {
      logger.warn({ err }, 'synthetic run reconciliation failed');
    }
  };
  void sweep();
  const interval = setInterval(() => {
    void sweep();
  }, SYNTHETIC_RUN_SWEEP_INTERVAL_MS);
  interval.unref();
  return { stop: () => clearInterval(interval), sweep };
}
