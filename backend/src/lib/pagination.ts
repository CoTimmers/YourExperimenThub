import { badRequest } from './errors.js';

export const MAX_PAGE_SIZE = 50;
export const DEFAULT_PAGE_SIZE = 20;

export function clampLimit(limit: unknown): number {
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(n), MAX_PAGE_SIZE);
}

// Opaque cursor: base64url(JSON). `v` is the sort value (ISO date string or
// number), `id` breaks ties so pagination is stable under equal sort values.
export interface Cursor {
  v: string | number;
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

export function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (
      typeof parsed !== 'object' || parsed === null ||
      !('v' in parsed) || !('id' in parsed) ||
      (typeof parsed.v !== 'string' && typeof parsed.v !== 'number') ||
      typeof parsed.id !== 'string'
    ) {
      throw new Error('bad cursor');
    }
    return { v: parsed.v, id: parsed.id };
  } catch {
    throw badRequest('Invalid cursor');
  }
}

// Cursor sort values arrive as `string | number`; coerce per keyset and reject
// cursors that don't fit the requested sort — a tampered value must be a 400,
// never a Prisma validation error.

// Prisma `Int` columns are signed 32-bit; keyset counters live in that range.
const MAX_INT32 = 2_147_483_647;

/** Integer keyset value (viewCount, likeCount, offsets). */
export function cursorNumber(v: string | number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isInteger(n) || n < -MAX_INT32 - 1 || n > MAX_INT32) throw badRequest('Invalid cursor');
  return n;
}

/** Non-negative offset bounded by `max` (search / recommended feeds). */
export function cursorOffset(v: string | number, max: number): number {
  const n = cursorNumber(v);
  if (n < 0 || n > max) throw badRequest('Invalid cursor');
  return n;
}

/** Recency keyset value: an ISO string (or epoch millis) that parses to a date. */
export function cursorDate(v: string | number): Date {
  const d = new Date(typeof v === 'number' ? v : String(v));
  if (Number.isNaN(d.getTime())) throw badRequest('Invalid cursor');
  return d;
}
