/**
 * Tiny typed API client over fetch (base /api/v1, proxied by Vite/nginx).
 *
 * Token handling:
 * - accessToken + refreshToken live in localStorage.
 * - Authorization: Bearer <accessToken> is attached whenever a token exists.
 * - On a 401 from an authed call, a single-flight POST /auth/refresh runs
 *   (concurrent 401s queue behind one refresh promise), then the request is
 *   retried once. If the refresh itself is rejected, tokens are cleared and a
 *   'auth:logout' window event is dispatched (AuthContext listens for it).
 *
 * All errors are thrown as ApiError { status, code, message } surfacing the
 * contract's { error: { code, message } } envelope.
 */

import type { ApiErrorBody } from './types.ts'

const API_BASE = '/api/v1'
const ACCESS_KEY = 'accessToken'
const REFRESH_KEY = 'refreshToken'

export class ApiError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

/* ---------- token storage ---------- */

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_KEY)
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_KEY)
}

export function setTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(ACCESS_KEY, accessToken)
  localStorage.setItem(REFRESH_KEY, refreshToken)
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_KEY)
  localStorage.removeItem(REFRESH_KEY)
}

export function hasTokens(): boolean {
  return getRefreshToken() !== null
}

/* ---------- single-flight refresh ---------- */

let refreshPromise: Promise<boolean> | null = null

function refreshTokens(): Promise<boolean> {
  refreshPromise ??= doRefresh().finally(() => {
    refreshPromise = null
  })
  return refreshPromise
}

async function doRefresh(): Promise<boolean> {
  const refreshToken = getRefreshToken()
  if (!refreshToken) return false
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })
    if (!res.ok) {
      // Refresh token rejected (expired/rotated/revoked): session is over.
      clearTokens()
      window.dispatchEvent(new Event('auth:logout'))
      return false
    }
    const data = (await res.json()) as { accessToken: string; refreshToken: string }
    setTokens(data.accessToken, data.refreshToken)
    return true
  } catch {
    // Network failure — keep tokens (transient), just fail this attempt.
    return false
  }
}

/* ---------- core request ---------- */

async function parseResponse<T>(status: number, text: string): Promise<T> {
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      /* non-JSON body (proxy error page, etc.) */
    }
  }
  if (status < 200 || status >= 300) {
    const err = (data as Partial<ApiErrorBody> | null)?.error
    throw new ApiError(status, err?.code ?? 'UNKNOWN', err?.message ?? `Request failed (${status})`)
  }
  return data as T
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const attempt = () => {
    const headers: Record<string, string> = {}
    const token = getAccessToken()
    if (token) headers.Authorization = `Bearer ${token}`
    let payload: string | undefined
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    return fetch(API_BASE + path, { method, headers, body: payload })
  }

  const wasAuthed = getAccessToken() !== null
  let res = await attempt()
  if (res.status === 401 && wasAuthed) {
    if (await refreshTokens()) res = await attempt()
  }
  return parseResponse<T>(res.status, res.status === 204 ? '' : await res.text())
}

/* ---------- upload (XMLHttpRequest for progress events) ---------- */

function xhrAttempt(
  path: string,
  form: FormData,
  onProgress?: (percent: number) => void,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', API_BASE + path)
    const token = getAccessToken()
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    if (onProgress) {
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100))
      })
    }
    xhr.addEventListener('load', () => resolve({ status: xhr.status, body: xhr.responseText }))
    xhr.addEventListener('error', () => reject(new ApiError(0, 'NETWORK', 'Network error during upload')))
    xhr.addEventListener('abort', () => reject(new ApiError(0, 'ABORTED', 'Upload aborted')))
    xhr.send(form)
  })
}

/**
 * Multipart upload with progress. onProgress receives an integer percent 0–100.
 * Same 401 → single-flight refresh → retry-once behavior as request().
 */
async function upload<T>(path: string, form: FormData, onProgress?: (percent: number) => void): Promise<T> {
  let res = await xhrAttempt(path, form, onProgress)
  if (res.status === 401 && getAccessToken() !== null) {
    if (await refreshTokens()) res = await xhrAttempt(path, form, onProgress)
  }
  return parseResponse<T>(res.status, res.body)
}

/* ---------- query-string helper ---------- */

/** Builds "?a=1&b=x" from defined, non-empty params; returns "" when nothing to send. */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') sp.set(key, String(value))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

/* ---------- public surface ---------- */

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  del: <T = void>(path: string) => request<T>('DELETE', path),
  upload,
}
