import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../../lib/prisma.js';

// Buffered view counters (ARCHITECTURE.md "Views").
//
// `viewCount` is part of the popular-feed index, so every UPDATE of it is a
// non-HOT update that writes a new entry into EVERY index of the Video row —
// including the pg_trgm GIN indexes on title, description and tags. Writing
// one such row version per view made the view endpoint the main source of
// table and GIN bloat. Instead, each replica adds counted views (the dedup row
// is still inserted synchronously, so the dedup semantics are unchanged) to
// an in-memory map and writes the accumulated deltas in one statement per
// interval and on shutdown: a video watched 200 times in five seconds costs
// one row version instead of 200.
//
// Consequences, documented in API-CONTRACT.md: `viewCount` lags by at most
// VIEW_FLUSH_INTERVAL_MS per replica; a crash (not a graceful stop) loses the
// increments of that interval. Replicas flush independently; increments are
// additive, so no coordination is needed.

// Rows per UPDATE statement (two array parameters, whatever the size).
const FLUSH_CHUNK = 1_000;

export class ViewCountBuffer {
  private pending = new Map<string, number>();
  private inFlight: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  /** Records `count` counted views of `videoId` for the next flush. */
  add(videoId: string, count = 1): void {
    this.pending.set(videoId, (this.pending.get(videoId) ?? 0) + count);
  }

  /** Distinct videos waiting for the next flush. */
  get pendingVideos(): number {
    return this.pending.size;
  }

  /**
   * Writes every increment recorded before the call. Flushes never overlap:
   * a call made while one runs waits for it, then writes what arrived since.
   * On a database error the unwritten increments go back into the buffer (the
   * next flush retries them) and the error is rethrown.
   */
  async flush(): Promise<void> {
    while (this.inFlight) await this.inFlight.catch(() => {});
    if (this.pending.size === 0) return;
    const batch = this.pending;
    this.pending = new Map();
    this.inFlight = this.write(batch);
    try {
      await this.inFlight;
    } finally {
      this.inFlight = null;
    }
  }

  private async write(batch: Map<string, number>): Promise<void> {
    // A stable id order keeps the row-lock order of concurrent flushes from
    // several replicas mostly aligned; a deadlock victim simply retries on
    // its next flush (its increments are re-queued below).
    const entries = [...batch].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (let start = 0; start < entries.length; start += FLUSH_CHUNK) {
      const chunk = entries.slice(start, start + FLUSH_CHUNK);
      try {
        // One statement per chunk. Videos deleted since the view simply do
        // not match; the counter CHECK (viewCount >= 0) cannot trip on a
        // positive delta.
        await prisma.$executeRaw`
          UPDATE "Video" AS v
          SET "viewCount" = v."viewCount" + d."n"
          FROM unnest(${chunk.map(([id]) => id)}::text[], ${chunk.map(([, n]) => n)}::int[]) AS d("id", "n")
          WHERE v."id" = d."id"
        `;
      } catch (err) {
        for (const [id, n] of entries.slice(start)) this.add(id, n);
        throw err;
      }
    }
  }

  /** Flushes every `intervalMs` until stop(); failures are logged and retried. */
  start(intervalMs: number, log: FastifyBaseLogger): void {
    this.stop();
    this.timer = setInterval(() => {
      void this.flush().catch((err) => log.warn({ err, pendingVideos: this.pending.size }, 'view count flush failed'));
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** This replica's buffer, flushed by server.ts and on app close (videos/routes.ts). */
export const viewCounts = new ViewCountBuffer();
