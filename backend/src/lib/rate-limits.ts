import type { FastifyRequest } from 'fastify';
import { accessTokenSubject } from '../plugins/auth.js';

// Rate-limit policy (API-CONTRACT.md "Conventions"), one definition per class
// of route. @fastify/rate-limit runs its keyGenerator in `onRequest`, before
// any preHandler authentication, so `req.user` is never set there. The Bearer
// access token is therefore verified statelessly (signature + expiry, no DB
// round trip) to key authenticated traffic per user; anonymous traffic is
// keyed per client IP. Route blocks below inherit the plugin-level key unless
// they name their own.

export function userOrIpKey(req: FastifyRequest): string {
  const userId = accessTokenSubject(req);
  return userId ? `user:${userId}` : `ip:${req.ip}`;
}

export function ipKey(req: FastifyRequest): string {
  return `ip:${req.ip}`;
}

function limit(max: number, timeWindow: string, keyGenerator?: (req: FastifyRequest) => string) {
  return { config: { rateLimit: { max, timeWindow, ...(keyGenerator ? { keyGenerator } : {}) } } };
}

/** Default for every route without its own block: reads 300/min per user or IP. */
export const GLOBAL_RATE_LIMIT = { max: 300, timeWindow: '1 minute', keyGenerator: userOrIpKey };

/** Mutations: 60/min/user. */
export const mutationLimit = limit(60, '1 minute');

/** `POST /videos`: 10/hour/user. */
export const uploadLimit = limit(10, '1 hour');

/** `POST /videos/:id/view`: 30/min/IP (anonymous views are the common case). */
export const viewLimit = limit(30, '1 minute', ipKey);

/** `/auth/*`: per IP — credentials endpoints have no trustworthy user yet. */
export const authLimit = (max: number) => limit(max, '1 minute', ipKey);

/** `GET /account/export`: a whole personal-data export streams many tables — 5/hour/user. */
export const accountExportLimit = limit(5, '1 hour');

/** `GET /account/deletion-preview`: counts over the account's rows — 30/min/user. */
export const accountPreviewLimit = limit(30, '1 minute');

/**
 * `DELETE /account` re-checks the password: 5/min/user here, and nginx bounds
 * it per client IP like the other credential endpoints.
 */
export const accountDeletionLimit = limit(5, '1 minute');

/**
 * `/media/*`: kept out of the API budget. Seeking issues many Range requests
 * per minute, and a NAT full of viewers must not 429 the JSON API.
 */
export const mediaLimit = limit(1200, '1 minute');
