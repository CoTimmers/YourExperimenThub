import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../../config.js';
import { AppError } from '../../lib/errors.js';
import { LARGE_SYNC_BODY_BYTES, MEDIUM_SYNC_BODY_BYTES, RESEARCH_ERROR_CODES } from './schemas.js';

// `PUT …/database` accepts bodies up to MAX_SYNC_BODY_BYTES (a 25 000-row
// import). Fastify stops reading at that limit, but a body is parsed into
// objects several times its size, so the number of sizeable bodies parsed and
// held at the same time is bounded per replica, in two tiers:
// - over LARGE_SYNC_BODY_BYTES (or chunked, no length): MAX_CONCURRENT_LARGE_SYNCS;
// - over MEDIUM_SYNC_BODY_BYTES: MAX_CONCURRENT_MEDIUM_SYNCS.
// Smaller bodies (ordinary draft edits) are not gated. A gated save waits
// (bounded) for a slot, then answers 503 SAVE_BUSY with Retry-After. The slot
// is taken before the body is read (preParsing; the route authenticates in
// onRequest, so only signed-in researchers can queue). Its body must then
// arrive within SYNC_BODY_DEADLINE_MS, else the connection is closed, so a
// trickled body cannot hold a slot for minutes.
//
// A slot is released exactly once: when the response is finished
// (onResponse), when the request is aborted (onRequestAbort), or when the
// connection closes. The close handling is attached BEFORE waiting, so a
// client that disconnects while queued leaves the queue, and a slot granted
// to a request whose connection is already gone is returned at once.

// RESEARCH_MAX_CONCURRENT_LARGE_SAVES (default 2): a maximum-size body peaks
// at ~0.86 GB of API memory while it is parsed and written (measured).
export const MAX_CONCURRENT_LARGE_SYNCS = config.RESEARCH_MAX_CONCURRENT_LARGE_SAVES;
export const MAX_CONCURRENT_MEDIUM_SYNCS = 8;
export const LARGE_SYNC_WAIT_MS = 30_000;
export const SYNC_BODY_DEADLINE_MS = 60_000;
/** Current timings (tests shorten them). */
export const syncGateTiming = { waitMs: LARGE_SYNC_WAIT_MS, bodyDeadlineMs: SYNC_BODY_DEADLINE_MS };
const RETRY_AFTER_SECONDS = 5;

type Waiter = (granted: boolean) => void;

class SlotGate {
  active = 0;
  readonly waiting: Waiter[] = [];

  constructor(readonly limit: number) {}

  private grant(): () => void {
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      const next = this.waiting.shift();
      if (next) next(true);
    };
  }

  /** A slot, or null when none freed up within `waitMs` or `signal` aborted first. */
  acquire(waitMs: number, signal?: AbortSignal): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null);
    if (this.active < this.limit && this.waiting.length === 0) return Promise.resolve(this.grant());
    return new Promise((resolve) => {
      const leave = () => {
        const index = this.waiting.indexOf(onTurn);
        if (index >= 0) this.waiting.splice(index, 1);
      };
      const onAbort = () => {
        clearTimeout(timer);
        leave();
        resolve(null);
      };
      const onTurn: Waiter = (granted) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (!granted) return resolve(null);
        const release = this.grant();
        // Granted to a waiter that gave up in the same tick: hand it on.
        if (signal?.aborted) {
          release();
          return resolve(null);
        }
        resolve(release);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        leave();
        resolve(null);
      }, waitMs);
      timer.unref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(onTurn);
    });
  }

  state(): { active: number; waiting: number } {
    return { active: this.active, waiting: this.waiting.length };
  }
}

const largeGate = new SlotGate(MAX_CONCURRENT_LARGE_SYNCS);
const mediumGate = new SlotGate(MAX_CONCURRENT_MEDIUM_SYNCS);

/** A slot for one large body, or null when none freed up within `waitMs` (or `signal` aborted). */
export function acquireLargeSyncSlot(waitMs = LARGE_SYNC_WAIT_MS, signal?: AbortSignal): Promise<(() => void) | null> {
  return largeGate.acquire(waitMs, signal);
}

/** A slot for one medium body (MEDIUM_SYNC_BODY_BYTES < size ≤ LARGE_SYNC_BODY_BYTES). */
export function acquireMediumSyncSlot(waitMs = LARGE_SYNC_WAIT_MS, signal?: AbortSignal): Promise<(() => void) | null> {
  return mediumGate.acquire(waitMs, signal);
}

/** Test hooks. */
export function largeSyncGateState(): { active: number; waiting: number } {
  return largeGate.state();
}
export function mediumSyncGateState(): { active: number; waiting: number } {
  return mediumGate.state();
}

const heldSlots = new WeakMap<object, () => void>();

function connectionGone(req: FastifyRequest, reply: FastifyReply): boolean {
  return req.raw.destroyed || reply.raw.destroyed || reply.raw.writableFinished || Boolean(req.raw.socket?.destroyed);
}

/** Route `preParsing` hook of `PUT …/database`. */
export async function largeSyncBodyGate<T>(req: FastifyRequest, reply: FastifyReply, payload: T): Promise<T> {
  const declared = Number(req.headers['content-length']);
  const known = req.headers['content-length'] !== undefined && Number.isFinite(declared);
  // A chunked body (no length) may be as large as the limit.
  if (known && declared <= MEDIUM_SYNC_BODY_BYTES) return payload;
  const gate = known && declared <= LARGE_SYNC_BODY_BYTES ? mediumGate : largeGate;

  // Close handling first: a client that leaves while queued gives up its turn.
  const abort = new AbortController();
  let release: (() => void) | null = null;
  let deadline: NodeJS.Timeout | undefined;
  const onClose = () => {
    if (deadline) clearTimeout(deadline);
    abort.abort();
    release?.();
  };
  reply.raw.once('close', onClose);
  req.raw.once('close', () => {
    // The request stream also closes once its body was read; only an
    // incomplete body means the client went away.
    if (!req.raw.complete) onClose();
  });
  if (connectionGone(req, reply)) onClose();

  release = await gate.acquire(syncGateTiming.waitMs, abort.signal);
  if (!release) {
    if (abort.signal.aborted) throw new AppError(499, 'CLIENT_CLOSED', 'The client closed the connection');
    throw new AppError(
      503,
      RESEARCH_ERROR_CODES.saveBusy,
      'Several large studies are being saved right now; retry in a few seconds.',
      { 'retry-after': String(RETRY_AFTER_SECONDS) },
    );
  }
  heldSlots.set(req.raw, release);
  // Granted after the connection went away (close already fired): return it.
  if (connectionGone(req, reply) || abort.signal.aborted) {
    release();
    throw new AppError(499, 'CLIENT_CLOSED', 'The client closed the connection');
  }
  // The body must arrive in full within the deadline, else the connection is
  // closed (which releases the slot through onClose).
  if (!req.raw.complete) {
    deadline = setTimeout(() => {
      if (!req.raw.complete) req.raw.socket?.destroy();
    }, syncGateTiming.bodyDeadlineMs);
    deadline.unref?.();
    req.raw.once('end', () => clearTimeout(deadline));
  }
  return payload;
}

/** Route `onResponse` / `onRequestAbort` hook of `PUT …/database`: frees the slot. */
export async function releaseLargeSyncSlot(req: FastifyRequest): Promise<void> {
  heldSlots.get(req.raw)?.();
  heldSlots.delete(req.raw);
}
