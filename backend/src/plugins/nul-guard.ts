import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { badRequest } from '../lib/errors.js';

// PostgreSQL text values cannot contain U+0000 ("invalid byte sequence for
// encoding UTF8: 0x00"), neither in a column nor in a query parameter. Reject
// it at the edge with 400 VALIDATION instead of letting the first INSERT,
// UPDATE or WHERE clause turn it into a 500.
export const NUL_MESSAGE = 'Text must not contain NUL (U+0000) characters';

export function containsNul(root: unknown): boolean {
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === 'string') {
      if (value.includes('\u0000')) return true;
    } else if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (key.includes('\u0000')) return true;
        pending.push(item);
      }
    }
  }
  return false;
}

export default fp(async function nulGuard(app: FastifyInstance) {
  // Multipart text fields are checked where the upload route collects them.
  app.addHook('preValidation', async (req) => {
    if (containsNul(req.params) || containsNul(req.query) || containsNul(req.body)) {
      throw badRequest(NUL_MESSAGE);
    }
  });
});
