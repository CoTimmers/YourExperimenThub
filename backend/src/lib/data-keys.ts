import { createHmac } from 'node:crypto';
import { config } from '../config.js';

// Keys of the identifiers the platform stores or publishes (server-derived
// participant ids, shared-dataset pseudonyms, row order and table cursors,
// anonymous view de-duplication keys): each is an HMAC of DATA_KEY_SECRET over
// a fixed purpose label. JWT_SECRET only signs tokens, so rotating it after a
// leak changes no stored identifier, and a leaked JWT_SECRET does not let
// anyone recompute participant ids or open a table cursor. DATA_KEY_SECRET is
// never rotated once data exists (OPERATIONS.md "Secrets").

/** A key for one purpose (`purpose` is a fixed, versioned label). */
export function dataKey(purpose: string): Buffer {
  return createHmac('sha256', config.DATA_KEY_SECRET).update(purpose).digest();
}
