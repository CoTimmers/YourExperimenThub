import { config } from '../../config.js';

// Per-experiment, per-replica bound on concurrent Python ranking calls, so one
// heavy experiment cannot monopolise the shared recommender. Participant
// requests wait briefly and then fall back to the dataset order; the synthetic
// runner waits much longer because it must never silently use a fallback.

/** How long a participant ranking request waits for a slot before falling back. */
export const PARTICIPANT_PYTHON_SLOT_WAIT_MS = 1_000;

export class PythonCapacityError extends Error {
  constructor(experimentId: string, waitedMs: number) {
    super(
      `The Python recommender capacity for experiment ${experimentId} on this server was exhausted `
      + `for ${Math.round(waitedMs / 1_000)} s (${pythonRankingConcurrencyLimit()} concurrent calls per experiment).`,
    );
    this.name = 'PythonCapacityError';
  }
}

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
}

interface ExperimentGate {
  active: number;
  waiters: Waiter[];
}

const gates = new Map<string, ExperimentGate>();

export function pythonRankingConcurrencyLimit(): number {
  return config.RESEARCH_PYTHON_MAX_CONCURRENCY_PER_EXPERIMENT;
}

function gateFor(experimentId: string): ExperimentGate {
  let gate = gates.get(experimentId);
  if (!gate) {
    gate = { active: 0, waiters: [] };
    gates.set(experimentId, gate);
  }
  return gate;
}

function releaser(experimentId: string): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const gate = gates.get(experimentId);
    if (!gate) return;
    const next = gate.waiters.shift();
    if (next) {
      // Hand the slot over directly; `active` stays unchanged.
      next.resolve(releaser(experimentId));
      return;
    }
    gate.active -= 1;
    if (gate.active <= 0) gates.delete(experimentId);
  };
}

/**
 * Acquires a ranking slot for the experiment, waiting up to `waitMs`. Returns
 * the release function, or null when no slot became free in time (or the
 * signal aborted). Callers must release in a `finally`.
 */
export function acquirePythonRankingSlot(
  experimentId: string,
  options: { waitMs: number; signal?: AbortSignal },
): Promise<(() => void) | null> {
  const gate = gateFor(experimentId);
  if (gate.active < pythonRankingConcurrencyLimit()) {
    gate.active += 1;
    return Promise.resolve(releaser(experimentId));
  }
  if (options.waitMs <= 0 || options.signal?.aborted) return Promise.resolve(null);

  return new Promise((resolve) => {
    const waiter: Waiter = {
      resolve: (release) => {
        cleanup();
        resolve(release);
      },
      reject: () => {
        cleanup();
        resolve(null);
      },
    };
    const onAbort = () => waiter.reject(new Error('aborted'));
    const timer = setTimeout(() => waiter.reject(new Error('timeout')), options.waitMs);
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      const current = gates.get(experimentId);
      if (current) {
        const index = current.waiters.indexOf(waiter);
        if (index >= 0) current.waiters.splice(index, 1);
        if (current.active <= 0 && current.waiters.length === 0) gates.delete(experimentId);
      }
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    gate.waiters.push(waiter);
  });
}

/** Active + queued calls for an experiment on this replica (diagnostics/tests). */
export function pythonRankingLoad(experimentId: string): { active: number; waiting: number } {
  const gate = gates.get(experimentId);
  return { active: gate?.active ?? 0, waiting: gate?.waiters.length ?? 0 };
}
