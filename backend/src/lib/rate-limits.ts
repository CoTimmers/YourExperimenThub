import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { accessTokenSubject } from '../plugins/auth.js';

// Rate-limit policy (API-CONTRACT.md "Conventions"), one definition per class
// of route. @fastify/rate-limit runs its keyGenerator in `onRequest`, before
// any preHandler authentication, so `req.user` is never set there. The Bearer
// access token is therefore verified statelessly (signature + expiry, no DB
// round trip) to key authenticated traffic per user; anonymous traffic is
// keyed per client IP. Route blocks below inherit the plugin-level key unless
// they name their own.

/** The 8 groups of an IPv6 address (zone id dropped, embedded IPv4 tail decoded), or null. */
function ipv6Groups(address: string): number[] | null {
  let text = address.split('%', 1)[0]!.toLowerCase();
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16)));
  const head = parse(halves[0]!);
  const tail = halves.length === 2 ? parse(halves[1]!) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = [...head, ...new Array<number>(halves.length === 2 ? missing : 0).fill(0), ...tail];
  return groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

/**
 * The client-address part of a rate-limit key. IPv4 clients (also written as
 * IPv4-mapped IPv6) are keyed by their address; IPv6 clients by their /64 —
 * one subscriber's network, where a client can pick any of 2^64 addresses
 * (privacy extensions rotate them anyway), so per-address keys would not
 * bound anything. nginx keys its limits the same way (infra/nginx.conf).
 */
export function clientAddressKey(ip: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (isIP(ip) !== 6) return ip;
  const groups = ipv6Groups(ip);
  return groups ? `${groups.slice(0, 4).map((group) => group.toString(16)).join(':')}::/64` : ip;
}

export function userOrIpKey(req: FastifyRequest): string {
  const userId = accessTokenSubject(req);
  return userId ? `user:${userId}` : `ip:${clientAddressKey(req.ip)}`;
}

export function ipKey(req: FastifyRequest): string {
  return `ip:${clientAddressKey(req.ip)}`;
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

/**
 * `POST /auth/password/forgot`: 10 per 15 minutes per IP (a lab behind one
 * NAT shares it). Each account also receives at most 3 reset emails an hour
 * whoever asks (modules/auth/account-tokens.ts).
 */
export const passwordForgotLimit = limit(10, '15 minutes', ipKey);

/** `POST /auth/email/verification` (a new confirmation link): 5 per 15 minutes per user, besides the hourly cap per account. */
export const verificationEmailLimit = limit(5, '15 minutes');

/** `GET /account/export`: a whole personal-data export streams many tables — 5/hour/user. */
export const accountExportLimit = limit(5, '1 hour');

/** `GET /account/deletion-preview`: counts over the account's rows — 30/min/user. */
export const accountPreviewLimit = limit(30, '1 minute');

/**
 * `DELETE /account` re-checks the password: 5/min/user here, and nginx bounds
 * it per client IP like the other credential endpoints.
 */
export const accountDeletionLimit = limit(5, '1 minute');

/** `/admin/*` (modules/admin): lists and searches 120/min, actions 30/min per administrator. */
export const adminReadLimit = limit(120, '1 minute');
export const adminActionLimit = limit(30, '1 minute');

/**
 * `/media/*`: kept out of the API budget. Seeking issues many Range requests
 * per minute, and a NAT full of viewers must not 429 the JSON API.
 */
export const mediaLimit = limit(1200, '1 minute');
