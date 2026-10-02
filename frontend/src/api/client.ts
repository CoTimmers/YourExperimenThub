/**
 * Tiny typed API client over fetch (base /api/v1, proxied by Vite/nginx).
 *
 * Session handling (API-CONTRACT.md, "Auth session"):
 * - The access token (15-minute Bearer JWT) lives in memory only — never in
 *   localStorage. The refresh token is an HttpOnly cookie (`yeh_refresh`) the
 *   browser sends to /auth/refresh and /auth/logout by itself; JS never sees it.
 *   Those two calls carry the CSRF header `X-YEH-Session: 1`.
 * - On a 401 from an authed call the client refreshes once and retries the
 *   request once. Refreshes are single-flight inside a tab and serialized
 *   across tabs with the Web Locks API (`yeh-auth-refresh`): the backend treats
 *   reuse of a rotated refresh token as theft and revokes the whole family, so
 *   two tabs must never refresh at the same time. A tab that waited for the
 *   lock reuses the token another tab obtained meanwhile.
 * - Tabs share session changes over BroadcastChannel('yeh-auth'): fresh access
 *   tokens, login and logout. Without BroadcastChannel a localStorage `storage`
 *   ping (which never contains a token) tells other tabs to re-sync.
 * - Startup: `ensureSession()` runs one refresh when this browser has a session
 *   hint (`yeh.session`, written at login), so a reload restores the session
 *   before the first authed request goes out.
 * - Window events: 'auth:logout' when the session ends (refresh rejected,
 *   logout here or in another tab) and 'auth:session' when a session appears
 *   from another tab or the tab's token now belongs to another account
 *   (another tab signed in with a different account: the cookie is shared).
 *   AuthContext listens to both — pages don't need to. A request whose 401
 *   refresh returned another account's token is not retried under it.
 *
 * All errors are thrown as ApiError { status, code, message, retryAfterSeconds }
 * surfacing the contract's { error: { code, message } } envelope and the
 * `Retry-After` header of 429/503 answers. Aborted requests reject with
 * ApiError(0, 'ABORTED').
 */

import type { ApiErrorBody } from './types.ts'
import { TERMS_ERROR_CODES, TERMS_REQUIRED_EVENT } from '../lib/terms.ts'

const API_BASE = '/api/v1'
const SESSION_HEADER = 'X-YEH-Session'
const LOCK_NAME = 'yeh-auth-refresh'
const CHANNEL_NAME = 'yeh-auth'
/** localStorage flag meaning "this browser logged in here" — a hint, never a credential. */
const SESSION_HINT_KEY = 'yeh.session'
/** localStorage key used only to fire a `storage` event when BroadcastChannel is unavailable. */
const PING_KEY = 'yeh.authPing'
const REFRESH_TIMEOUT_MS = 15_000
/** `POST /auth/logout` never holds a sign-out longer than this (revocation is best effort). */
export const LOGOUT_TIMEOUT_MS = 5_000
/**
 * The access token is refreshed this long before it expires, while the tab
 * holds a session: a keepalive report (sent when the page is hidden or closed)
 * makes a single attempt without a 401 refresh, so it must never go out with
 * an expired token after a long video without other API calls (REVIEW-3B R1).
 */
export const PROACTIVE_REFRESH_MARGIN_MS = 3 * 60_000

export const AUTH_EVENTS = {
  /** Session ended: refresh rejected, or logout in this or another tab. */
  logout: 'auth:logout',
  /** A session appeared from another tab (login or first refresh there). */
  session: 'auth:session',
} as const

export class ApiError extends Error {
  status: number
  code: string
  /** Whole seconds from the `Retry-After` header (429 RATE_LIMITED, 503 EXECUTOR_BUSY), when the server sent one. */
  retryAfterSeconds?: number

  constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds
  }
}

export interface RequestOptions {
  /** Aborts the request (and skips the 401 retry). The promise rejects with ApiError code 'ABORTED'. */
  signal?: AbortSignal
  /**
   * `fetch(…, { keepalive: true })`: the request outlives the page (tab hidden
   * or closed). With a session in memory it is issued synchronously (a page
   * being unloaded runs no later task) and makes a single attempt (no 401
   * refresh). Browsers cap in-flight keepalive bodies at 64 KiB per page.
   */
  keepalive?: boolean
}

/* ---------- guarded storage (private mode / quota / disabled storage never throw out) ---------- */

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* best effort */
  }
}

function storageRemove(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    /* best effort */
  }
}

function sessionHintPresent(): boolean {
  try {
    return localStorage.getItem(SESSION_HINT_KEY) !== null
  } catch {
    return true // can't tell — ask the server
  }
}

/* ---------- in-memory session ---------- */

let accessToken: string | null = null

export function getAccessToken(): string | null {
  return accessToken
}

/** True when this tab holds an access token (after `ensureSession()` settled, or after login). */
export function hasSession(): boolean {
  return accessToken !== null
}

function dispatch(name: string): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(name))
}

type TokenOrigin = 'login' | 'refresh' | 'remote'

/** The account (`sub` claim) of an access token; null when it cannot be read. Not a verification — the server verifies. */
export function tokenSubject(token: string | null): string | null {
  if (!token) return null
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const decoded = JSON.parse(atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '='))) as { sub?: unknown }
    return typeof decoded.sub === 'string' ? decoded.sub : null
  } catch {
    return null
  }
}

/** The expiry (`exp` claim, epoch ms) of an access token; null when it cannot be read. */
export function tokenExpiresAt(token: string | null): number | null {
  const payload = token?.split('.')[1]
  if (!payload) return null
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const decoded = JSON.parse(atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '='))) as { exp?: unknown }
    return typeof decoded.exp === 'number' && Number.isFinite(decoded.exp) ? decoded.exp * 1_000 : null
  } catch {
    return null
  }
}

let proactiveRefreshTimer: ReturnType<typeof setTimeout> | null = null

function clearProactiveRefresh(): void {
  if (proactiveRefreshTimer !== null) clearTimeout(proactiveRefreshTimer)
  proactiveRefreshTimer = null
}

/** Refreshes the token PROACTIVE_REFRESH_MARGIN_MS before its expiry (serialized across tabs like any refresh). */
function scheduleProactiveRefresh(token: string): void {
  clearProactiveRefresh()
  const expiresAt = tokenExpiresAt(token)
  if (expiresAt === null || typeof window === 'undefined') return
  const delay = Math.max(1_000, expiresAt - PROACTIVE_REFRESH_MARGIN_MS - Date.now())
  proactiveRefreshTimer = setTimeout(() => {
    proactiveRefreshTimer = null
    if (accessToken === token) void refreshSession()
  }, delay)
}

/**
 * The page is being hidden (keepalive reports follow): when the token expires
 * within the margin, refresh it now, so the reports of a later unload carry a
 * valid token.
 */
export function refreshSessionIfExpiring(marginMs = PROACTIVE_REFRESH_MARGIN_MS): void {
  const expiresAt = tokenExpiresAt(accessToken)
  if (expiresAt !== null && expiresAt - Date.now() < marginMs) void refreshSession()
}

/** Adopts an access token. Tokens obtained here are shared with the other tabs. */
function adoptToken(token: string, origin: TokenOrigin): void {
  const hadSession = accessToken !== null
  const previousSubject = tokenSubject(accessToken)
  accessToken = token
  scheduleProactiveRefresh(token)
  storageSet(SESSION_HINT_KEY, '1')
  // The tab now acts for another account (another tab signed in with it):
  // AuthContext re-reads the user before anything else is sent for the old one.
  const accountChanged = hadSession && tokenSubject(token) !== previousSubject
  if (origin === 'remote') {
    if (!hadSession || accountChanged) dispatch(AUTH_EVENTS.session)
    return
  }
  if (origin === 'refresh' && accountChanged) dispatch(AUTH_EVENTS.session)
  broadcast({ type: 'token', accessToken: token }, origin)
}

/** Forgets the session in this tab (optionally telling the other tabs) and fires 'auth:logout'. */
function dropSession(tellOthers: boolean): void {
  accessToken = null
  clearProactiveRefresh()
  storageRemove(SESSION_HINT_KEY)
  if (tellOthers) broadcast({ type: 'logout' }, 'login')
  dispatch(AUTH_EVENTS.logout)
}

/** Login/register/password change: the response's access token starts the session in every tab. */
export function startSession(token: string): void {
  adoptToken(token, 'login')
}

/* ---------- cross-tab transport ---------- */

type AuthMessage = { type: 'token'; accessToken: string } | { type: 'logout' }

let channel: BroadcastChannel | null = null

function broadcast(message: AuthMessage, origin: 'login' | 'refresh'): void {
  if (channel) {
    try {
      channel.postMessage(message)
      return
    } catch {
      /* channel closed — fall through to the storage ping */
    }
  }
  // Storage fallback: the ping carries only the event kind, never a token. Routine
  // refreshes are not announced this way (each tab refreshes on its own under the lock);
  // announcing them would make tabs refresh in a loop.
  if (message.type === 'logout') storageSet(PING_KEY, JSON.stringify({ type: 'logout', at: Date.now() }))
  else if (origin === 'login') storageSet(PING_KEY, JSON.stringify({ type: 'session', at: Date.now() }))
}

function onRemoteMessage(message: unknown): void {
  if (typeof message !== 'object' || message === null) return
  const data = message as Partial<AuthMessage>
  if (data.type === 'logout') {
    dropSession(false)
  } else if (data.type === 'token' && typeof data.accessToken === 'string') {
    adoptToken(data.accessToken, 'remote')
  }
}

function onStoragePing(event: StorageEvent): void {
  if (event.key !== PING_KEY || !event.newValue) return
  let ping: { type?: unknown }
  try {
    ping = JSON.parse(event.newValue) as { type?: unknown }
  } catch {
    return
  }
  if (ping.type === 'logout') {
    dropSession(false)
  } else if (ping.type === 'session') {
    // Another tab logged in; the cookie is shared, so fetch our own access token
    // (a tab that had a session learns this way that the account may have changed).
    const wasAnonymous = accessToken === null
    void refreshSession().then((ok) => {
      if (ok && wasAnonymous) dispatch(AUTH_EVENTS.session)
    })
  }
}

/** Detaches a previous instance of this module (module re-evaluation in HMR/tests) so events are handled once. */
const TRANSPORT_TEARDOWN_KEY = '__yehAuthTransportTeardown'

function installTransport(): void {
  if (typeof window === 'undefined') return
  const host = window as Window & { [TRANSPORT_TEARDOWN_KEY]?: () => void }
  host[TRANSPORT_TEARDOWN_KEY]?.()
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME)
      channel.addEventListener('message', (event: MessageEvent<unknown>) => onRemoteMessage(event.data))
    } catch {
      channel = null
    }
  }
  window.addEventListener('storage', onStoragePing)
  host[TRANSPORT_TEARDOWN_KEY] = () => {
    window.removeEventListener('storage', onStoragePing)
    channel?.close()
    channel = null
  }
}

/* ---------- refresh: single-flight per tab, serialized across tabs ---------- */

let refreshPromise: Promise<boolean> | null = null

/**
 * Refreshes the access token through the HttpOnly cookie. Resolves true when
 * this tab holds a usable token afterwards. Never throws.
 */
export function refreshSession(): Promise<boolean> {
  refreshPromise ??= runRefresh().finally(() => {
    refreshPromise = null
  })
  return refreshPromise
}

async function runRefresh(): Promise<boolean> {
  const stale = accessToken
  return withRefreshLock(async () => {
    // Another tab may have refreshed while we waited for the lock and shared its token.
    if (accessToken !== null && accessToken !== stale) return true
    return doRefresh()
  })
}

async function withRefreshLock(task: () => Promise<boolean>): Promise<boolean> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks) return task()
  try {
    return await locks.request(LOCK_NAME, task)
  } catch {
    // `task` never throws, so this is the lock machinery failing — run unserialized rather than not at all.
    return task()
  }
}

function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined
}

async function doRefresh(): Promise<boolean> {
  let res: Response
  try {
    res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: { [SESSION_HEADER]: '1' },
      credentials: 'same-origin',
      signal: timeoutSignal(REFRESH_TIMEOUT_MS),
    })
  } catch {
    // Network failure / timeout — transient; keep whatever session state we have.
    return false
  }
  if (res.status === 401) {
    // Cookie missing, expired, rotated or revoked: the session is over everywhere.
    dropSession(true)
    return false
  }
  // 403 (CSRF header rejected), 429, 5xx: not a verdict on the session — fail this attempt only.
  if (!res.ok) return false
  let data: { accessToken?: unknown }
  try {
    data = (await res.json()) as { accessToken?: unknown }
  } catch {
    return false
  }
  if (typeof data.accessToken !== 'string') return false
  adoptToken(data.accessToken, 'refresh')
  return true
}

/* ---------- startup ---------- */

let bootstrapPromise: Promise<void> | null = null

/**
 * One-time session bootstrap: when this browser has logged in before (session
 * hint present) run one refresh so the page starts authenticated. Every
 * request awaits this, so pages may fetch immediately after mount.
 */
export function ensureSession(): Promise<void> {
  bootstrapPromise ??= (async () => {
    if (accessToken !== null || !sessionHintPresent()) return
    await refreshSession()
  })()
  return bootstrapPromise
}

/** POST /auth/logout (the cookie is the credential), then drops the session in every tab. Never throws. */
export async function endSession(): Promise<void> {
  await withRefreshLock(async () => {
    try {
      await fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        headers: { [SESSION_HEADER]: '1' },
        credentials: 'same-origin',
        // A hanging revocation never holds the sign-out (the guards are already released).
        signal: timeoutSignal(LOGOUT_TIMEOUT_MS),
      })
    } catch {
      /* revocation is best-effort; local logout proceeds */
    }
    return true
  })
  dropSession(true)
}

if (typeof window !== 'undefined') installTransport()

/* ---------- core request ---------- */

function readErrorEnvelope(data: unknown): Partial<ApiErrorBody['error']> {
  if (typeof data !== 'object' || data === null || !('error' in data)) return {}
  const error = (data as { error: unknown }).error
  if (typeof error !== 'object' || error === null) return {}
  const { code, message } = error as { code?: unknown; message?: unknown }
  return {
    code: typeof code === 'string' ? code : undefined,
    message: typeof message === 'string' ? message : undefined,
  }
}

/** `Retry-After` as whole seconds (delta form only; the API never sends HTTP dates). */
export function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined
  const seconds = Number(value.trim())
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : undefined
}

function errorFromBody(status: number, text: string, retryAfter?: string | null): ApiError {
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      /* non-JSON body (proxy error page, etc.) */
    }
  }
  const err = readErrorEnvelope(data)
  // The account has not accepted the Terms of Use in force: the terms gate asks for them.
  if (status === 403 && err.code === TERMS_ERROR_CODES.notAccepted) dispatch(TERMS_REQUIRED_EVENT)
  return new ApiError(status, err.code ?? 'UNKNOWN', err.message ?? `Request failed (${status})`, parseRetryAfter(retryAfter))
}

function parseResponse<T>(status: number, text: string, retryAfter?: string | null): T {
  if (status < 200 || status >= 300) throw errorFromBody(status, text, retryAfter)
  if (!text) return null as T
  try {
    return JSON.parse(text) as T
  } catch {
    return null as T
  }
}

function abortError(): ApiError {
  return new ApiError(0, 'ABORTED', 'Request aborted')
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError()
}

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError'
}

/**
 * One authenticated round trip with the 401 → refresh → retry-once rule.
 * Uses the browser's default HTTP cache mode, so `ETag`/`If-None-Match`
 * revalidation (the participant study payload, contract C15) is handled by the
 * browser: a `304` reaches this code as the cached `200`.
 */
function fetchOnce(method: string, path: string, body: unknown, signal: AbortSignal | undefined, keepalive: boolean): Promise<Response> {
  const headers: Record<string, string> = {}
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  let payload: string | undefined
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const init: RequestInit = { method, headers, body: payload, signal, credentials: 'same-origin' }
  if (keepalive) init.keepalive = true
  return fetch(API_BASE + path, init).catch((err: unknown) => {
    throw isAbortError(err) ? abortError() : err
  })
}

function send(method: string, path: string, body: unknown, options: RequestOptions): Promise<Response> {
  // A keepalive request is often sent while the page goes away: issue it now,
  // without awaiting the (already settled) bootstrap or refreshing on 401.
  if (options.keepalive && accessToken !== null) {
    if (options.signal?.aborted) return Promise.reject(abortError())
    return fetchOnce(method, path, body, options.signal, true)
  }
  return sendWithRefresh(method, path, body, options)
}

async function sendWithRefresh(method: string, path: string, body: unknown, options: RequestOptions): Promise<Response> {
  const { signal } = options
  await ensureSession()
  throwIfAborted(signal)

  const attempt = () => fetchOnce(method, path, body, signal, options.keepalive === true)

  const wasAuthed = accessToken !== null
  const subject = tokenSubject(accessToken)
  let res = await attempt()
  if (res.status === 401 && wasAuthed) {
    // Never replay a request under another account's token (another tab signed
    // in with a different account meanwhile): it keeps its 401.
    if (await refreshSession() && tokenSubject(accessToken) === subject) {
      throwIfAborted(signal)
      res = await attempt()
    }
  }
  return res
}

async function request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  const res = await send(method, path, body, options)
  return parseResponse<T>(res.status, res.status === 204 ? '' : await res.text(), res.headers.get('retry-after'))
}

/* ---------- authenticated file download (server exports) ---------- */

export interface DownloadedFile {
  blob: Blob
  /** From `Content-Disposition: attachment; filename="…"`, else the caller's fallback. */
  filename: string
}

/** Pure: the file name of a `Content-Disposition` header (plain or RFC 5987 `filename*`). */
export function attachmentFilename(header: string | null | undefined, fallback: string): string {
  if (!header) return fallback
  const extended = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)
  if (extended?.[1]) {
    try {
      return sanitizeFilename(decodeURIComponent(extended[1].trim()), fallback)
    } catch {
      /* fall through to the plain parameter */
    }
  }
  const plain = /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]+)/.exec(header)
  return sanitizeFilename((plain?.[1] ?? plain?.[2] ?? '').trim(), fallback)
}

function sanitizeFilename(name: string, fallback: string): string {
  const clean = Array.from(name, (char) => (char.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(char) ? '_' : char))
    .join('')
    .trim()
  return clean && clean !== '.' && clean !== '..' ? clean : fallback
}

/**
 * GET of a streamed attachment through the authenticated client (Bearer +
 * refresh), read into a Blob. Exports are bounded server-side by the study size
 * limits, so buffering one file is acceptable.
 */
async function download(path: string, fallbackName: string, options: RequestOptions = {}): Promise<DownloadedFile> {
  const res = await send('GET', path, undefined, options)
  if (!res.ok) throw errorFromBody(res.status, await res.text(), res.headers.get('retry-after'))
  let blob: Blob
  try {
    blob = await res.blob()
  } catch (err) {
    throw isAbortError(err) ? abortError() : err
  }
  return { blob, filename: attachmentFilename(res.headers.get('content-disposition'), fallbackName) }
}

/* ---------- upload (XMLHttpRequest for progress events) ---------- */

function xhrAttempt(
  path: string,
  form: FormData,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<{ status: number; body: string; retryAfter: string | null }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', API_BASE + path)
    if (accessToken) xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`)
    if (onProgress) {
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100))
      })
    }
    xhr.addEventListener('load', () => resolve({ status: xhr.status, body: xhr.responseText, retryAfter: xhr.getResponseHeader('retry-after') }))
    xhr.addEventListener('error', () => reject(new ApiError(0, 'NETWORK', 'Network error during upload')))
    xhr.addEventListener('abort', () => reject(abortError()))
    signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(form)
  })
}

/**
 * Multipart upload with progress. onProgress receives an integer percent 0–100.
 * Same 401 → single-flight refresh → retry-once behavior as request().
 */
async function upload<T>(
  path: string,
  form: FormData,
  onProgress?: (percent: number) => void,
  options: RequestOptions = {},
): Promise<T> {
  const { signal } = options
  await ensureSession()
  throwIfAborted(signal)
  const subject = tokenSubject(accessToken)
  let res = await xhrAttempt(path, form, onProgress, signal)
  if (res.status === 401 && accessToken !== null) {
    if (await refreshSession() && tokenSubject(accessToken) === subject) {
      throwIfAborted(signal)
      res = await xhrAttempt(path, form, onProgress, signal)
    }
  }
  return parseResponse<T>(res.status, res.body, res.retryAfter)
}

/* ---------- URL helpers ---------- */

/** Builds "?a=1&b=x" from defined, non-empty params; returns "" when nothing to send. */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') sp.set(key, String(value))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

/**
 * Tagged template for request paths: every interpolated value is URI-encoded,
 * so ids and handles can never inject path segments or query strings.
 * `apiPath\`/channels/${handle}/videos\``
 */
export function apiPath(strings: TemplateStringsArray, ...values: Array<string | number>): string {
  let out = strings[0]
  values.forEach((value, i) => {
    out += encodeURIComponent(String(value)) + strings[i + 1]
  })
  return out
}

/* ---------- public surface ---------- */

export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, undefined, options),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, body, options),
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PATCH', path, body, options),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PUT', path, body, options),
  /** DELETE; a JSON `body` only where the contract asks for one (`DELETE /account`: the password). */
  del: <T = void>(path: string, options?: RequestOptions, body?: unknown) => request<T>('DELETE', path, body, options),
  upload,
  download,
}
