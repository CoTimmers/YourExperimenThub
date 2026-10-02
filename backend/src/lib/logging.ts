/**
 * The API's log policy (README.md "Privacy / GDPR", OPERATIONS.md "Logs").
 * A log line may name a request (method, path, request id, status, timing),
 * an experiment, a video or an account by its random id, and an error's type
 * and message. It never carries a client address — nginx's access log is the
 * one place that records it — nor anything that authenticates or identifies
 * a person: passwords, tokens (access, refresh, private-media `?t=`,
 * invitation), API keys, cookies, Authorization headers, email addresses.
 *
 * Three layers, so a careless `log.warn({ err, body })` stays clean:
 *   - `requestLogFields`, the request serializer: method + path, no query
 *     string, no headers;
 *   - pino `redact` for the header and body fields that carry credentials;
 *   - `scrubLogArguments` (pino's logMethod hook), applied to every log call:
 *     values under a secret key are replaced, and every string — messages,
 *     error messages and stacks included — has email addresses, bearer
 *     tokens, JWTs, secret query parameters and invitation fragments masked.
 */

/**
 * What a request log line records about the request (Fastify's `req`
 * serializer): the method and the path. No client address and no query
 * string, which can carry a private-media token (`?t=`) or search terms. The
 * request id is added by Fastify itself (`reqId`).
 */
export function requestLogFields(request: { method?: string; url?: string }): { method: string | undefined; url: string } {
  return { method: request.method, url: (request.url ?? '').split('?', 1)[0]! };
}

export const REDACTED = '[redacted]';

/**
 * pino `redact` paths (exact paths; `scrubLogArguments` covers any depth).
 * Header names are lower-case in Node.
 */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-yeh-session"]',
  'res.headers["set-cookie"]',
  'headers.authorization',
  'headers.cookie',
  'body.password',
  'body.currentPassword',
  'body.newPassword',
  'body.token',
  'body.email',
  'body.openRouterApiKey',
  'body.youtubeApiKey',
  'body.researcherSignupCode',
  'body.captchaToken',
];

/** Keys whose value is never logged, at any depth (compared lower-case, without `-`/`_`). */
const SECRET_KEYS = new Set([
  'password', 'currentpassword', 'newpassword', 'passwordhash',
  'token', 'accesstoken', 'refreshtoken', 'mediatoken', 'invitetoken', 'invitationtoken', 'tokenhash', 'rawtoken',
  'apikey', 'openrouterapikey', 'youtubeapikey', 'resendapikey', 'executortoken',
  'authorization', 'cookie', 'setcookie', 'secret', 'jwtsecret', 'researchersignupcode',
  'captchatoken', 'recaptchasecretkey',
  'email', 'emails', 'participantemails', 'invitedemail',
]);

const normalizedKey = (key: string) => key.toLowerCase().replace(/[-_]/g, '');

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
// Query parameters that authenticate (the private-media `t`, API keys, …).
const SECRET_QUERY = /([?&;](?:t|token|access_token|refresh_token|key|api_?key|code|sig|signature|password|email)=)[^&#\s"'<>]*/gi;
// Invitation links carry their token in the URL fragment.
const FRAGMENT_TOKEN = /#[A-Za-z0-9_-]{20,}/g;
// The refresh cookie, however it ends up in a string.
const REFRESH_COOKIE = /\b(yeh_refresh=)[^;,\s"']+/g;

/** Masks what identifies or authenticates a person in free text. */
export function scrubLogString(value: string): string {
  return value
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(JWT, '[jwt]')
    .replace(REFRESH_COOKIE, `$1${REDACTED}`)
    .replace(SECRET_QUERY, `$1${REDACTED}`)
    .replace(FRAGMENT_TOKEN, `#${REDACTED}`)
    .replace(EMAIL, '[email]');
}

const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 100;

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/** An Error as the plain object pino's error serializer would log, scrubbed. */
function scrubError(error: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: error.constructor?.name ?? 'Error',
    message: scrubLogString(error.message ?? ''),
    stack: typeof error.stack === 'string' ? scrubLogString(error.stack) : undefined,
  };
  for (const [key, value] of Object.entries(error)) {
    if (key in out) continue;
    out[key] = SECRET_KEYS.has(normalizedKey(key)) ? REDACTED : scrubLogValue(value, depth + 1, seen);
  }
  if ('cause' in error && error.cause !== undefined) out.cause = scrubLogValue(error.cause, depth + 1, seen);
  return out;
}

/**
 * A log argument with secrets masked: strings are scrubbed, plain objects,
 * arrays and errors are copied with secret keys replaced. Framework objects
 * (a Fastify request or reply, whose serializers pick a few safe fields),
 * dates and buffers pass unchanged.
 */
export function scrubLogValue(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'string') return scrubLogString(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[circular]';
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (value instanceof Error) {
    seen.add(value);
    return scrubError(value, depth, seen);
  }
  if (Array.isArray(value)) {
    seen.add(value);
    const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => scrubLogValue(item, depth + 1, seen));
    if (value.length > MAX_ARRAY_ITEMS) items.push(`[${value.length - MAX_ARRAY_ITEMS} more]`);
    return items;
  }
  if (!isPlainObject(value)) return value;
  seen.add(value);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    // Fastify's own request/response objects: their serializers log safe fields only.
    if ((key === 'req' || key === 'res') && depth === 0) {
      out[key] = item;
      continue;
    }
    out[key] = SECRET_KEYS.has(normalizedKey(key)) ? REDACTED : scrubLogValue(item, depth + 1, seen);
  }
  return out;
}

/**
 * The arguments of one log call, scrubbed. A bare Error first argument
 * becomes `{ err }` (pino's convention) with its scrubbed message as the
 * message.
 */
export function scrubLogArguments(args: unknown[]): unknown[] {
  if (args[0] instanceof Error) {
    const [error, ...rest] = args as [Error, ...unknown[]];
    args = [{ err: error }, ...(rest.length > 0 ? rest : [error.message])];
  }
  return args.map((arg) => scrubLogValue(arg));
}

type LogMethod = (...args: unknown[]) => void;

/**
 * Fastify/pino logger options of the API (and of the command-line tools
 * that share its code). `stream`: a destination other than stdout (tests,
 * the CLI's stderr).
 */
export function loggerOptions() {
  return {
    level: 'info',
    // Method and path only: no client address, no query string.
    serializers: { req: requestLogFields },
    redact: { paths: LOG_REDACT_PATHS, censor: REDACTED },
    hooks: {
      logMethod(this: unknown, args: unknown[], method: LogMethod) {
        method.apply(this, scrubLogArguments(args));
      },
    },
  };
}
