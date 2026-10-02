import { rateLimited } from '../../lib/errors.js';

// Per-participant bounds on research ranking (contract C13), per API replica
// like the experiment-wide Python slots they protect: one participant must not
// be able to hold an experiment's Python capacity.
//   - at most one ranking in flight per (experiment, participant): an
//     identical concurrent request shares the in-flight result (a double
//     click, a retried fetch); a different one is 429 with Retry-After;
//   - at most RANK_REQUESTS_PER_MINUTE rankings started per minute.

export const RANK_REQUESTS_PER_MINUTE = 30;
const WINDOW_MS = 60_000;
const SWEEP_THRESHOLD = 10_000;

interface InFlight<T> {
  fingerprint: string;
  promise: Promise<T>;
}

const inFlight = new Map<string, InFlight<unknown>>();
/** Requests that joined an in-flight ranking (test hook). */
let sharedCount = 0;
const recentStarts = new Map<string, number[]>();

function sweep(now: number): void {
  if (recentStarts.size < SWEEP_THRESHOLD) return;
  for (const [key, starts] of recentStarts) {
    if (starts.every((startedAt) => now - startedAt >= WINDOW_MS)) recentStarts.delete(key);
  }
}

/**
 * Runs `rank` under the participant's guard. `fingerprint` identifies the
 * request (same body = same ranking); callers sharing an in-flight ranking get
 * the same result object.
 */
export function guardParticipantRanking<T>(key: string, fingerprint: string, rank: () => Promise<T>): Promise<T> {
  const current = inFlight.get(key) as InFlight<T> | undefined;
  if (current) {
    if (current.fingerprint === fingerprint) {
      sharedCount += 1;
      return current.promise;
    }
    throw rateLimited('A recommendation request for this participant is still running; retry when it has finished.', 1);
  }
  const now = Date.now();
  sweep(now);
  const starts = (recentStarts.get(key) ?? []).filter((startedAt) => now - startedAt < WINDOW_MS);
  if (starts.length >= RANK_REQUESTS_PER_MINUTE) {
    recentStarts.set(key, starts);
    const retryAfterMs = starts[0]! + WINDOW_MS - now;
    throw rateLimited(
      `At most ${RANK_REQUESTS_PER_MINUTE} recommendation requests per minute are allowed for one participant.`,
      retryAfterMs / 1_000,
    );
  }
  starts.push(now);
  recentStarts.set(key, starts);
  const promise = (async () => rank())().finally(() => {
    if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
  });
  inFlight.set(key, { fingerprint, promise });
  return promise;
}

/** Test hook: forgets every guard (in-flight entries and per-minute windows). */
export function resetParticipantRankingGuards(): void {
  inFlight.clear();
  recentStarts.clear();
  sharedCount = 0;
}

/** Test hook: how many requests joined an in-flight ranking since the last reset. */
export function sharedParticipantRankings(): number {
  return sharedCount;
}
