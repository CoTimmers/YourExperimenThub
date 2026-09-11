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
