// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Client = typeof import('./client.ts')
type FetchMock = ReturnType<typeof vi.fn<(input: string, init?: RequestInit) => Promise<Response>>>

/** Deterministic stand-in for BroadcastChannel: delivers synchronously to the other channels of the same name. */
class FakeBroadcastChannel {
  static instances = new Set<FakeBroadcastChannel>()
  name: string
  private listeners = new Set<(event: MessageEvent) => void>()

  constructor(name: string) {
    this.name = name
    FakeBroadcastChannel.instances.add(this)
  }

  addEventListener(_type: 'message', listener: (event: MessageEvent) => void) {
    this.listeners.add(listener)
  }

  postMessage(data: unknown) {
    for (const other of FakeBroadcastChannel.instances) {
      if (other !== this && other.name === this.name) other.deliver(data)
    }
  }

  deliver(data: unknown) {
    for (const listener of this.listeners) listener({ data } as MessageEvent)
  }

  close() {
    FakeBroadcastChannel.instances.delete(this)
  }
}

/** A lock manager that runs requests strictly one after another, like the real one. */
function fakeLockManager() {
  let tail: Promise<unknown> = Promise.resolve()
  const request = vi.fn((_name: string, callback: () => Promise<unknown>) => {
    const run = tail.then(() => callback())
    tail = run.catch(() => undefined)
    return run
  })
  return { request }
}

function setLocks(value: { request: (name: string, callback: () => Promise<unknown>) => Promise<unknown> } | undefined) {
  Object.defineProperty(navigator, 'locks', { value, configurable: true })
}

function jsonResponse(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const unauthorized = () => jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Token expired' } })

function header(init: RequestInit | undefined, name: string): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.[name]
}

function callsTo(fetchMock: FetchMock, path: string) {
  return fetchMock.mock.calls.filter(([url]) => url === `/api/v1${path}`)
}

async function loadClient(): Promise<Client> {
  vi.resetModules()
  return import('./client.ts')
}

/** Another tab on the same origin: receives what this tab broadcasts and can post to it. */
function otherTab() {
  const tab = new FakeBroadcastChannel('yeh-auth')
  const received: unknown[] = []
  tab.addEventListener('message', (event) => received.push(event.data))
  return { tab, received }
}

describe('api client session handling', () => {
  let fetchMock: FetchMock
  const windowListeners: Array<[string, EventListener]> = []

  function countEvents(name: string) {
    const listener = vi.fn()
    window.addEventListener(name, listener)
    windowListeners.push([name, listener])
    return listener
  }

  beforeEach(() => {
    localStorage.clear()
    FakeBroadcastChannel.instances.clear()
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
    fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>()
    vi.stubGlobal('fetch', fetchMock)
    setLocks(undefined)
  })

  afterEach(() => {
    for (const [name, listener] of windowListeners.splice(0)) window.removeEventListener(name, listener)
    Reflect.deleteProperty(navigator, 'locks')
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('keeps the access token in memory only', async () => {
    const client = await loadClient()
    expect(client.hasSession()).toBe(false)

    client.startSession('secret-token')

    expect(client.getAccessToken()).toBe('secret-token')
    expect(client.hasSession()).toBe(true)
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) as string
      expect(localStorage.getItem(key)).not.toContain('secret-token')
    }
  })

  it('surfaces the error envelope and Retry-After on the thrown ApiError', async () => {
    const client = await loadClient()
    fetchMock.mockImplementation(async () => new Response(
      JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Too many rankings' } }),
      { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '7' } },
    ))
    const error = await client.api.post('/research/experiments/code/X/rank', { limit: 1 }).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(client.ApiError)
    expect(error).toMatchObject({ status: 429, code: 'RATE_LIMITED', message: 'Too many rankings', retryAfterSeconds: 7 })
    expect(client.parseRetryAfter('2.2')).toBe(3)
    expect(client.parseRetryAfter('soon')).toBeUndefined()
    expect(client.parseRetryAfter(null)).toBeUndefined()
  })

  it('downloads a server export with the Bearer token and the attachment file name', async () => {
    const client = await loadClient()
    client.startSession('t-export')
    fetchMock.mockImplementation(async () => new Response('\uFEFFvideoId\r\nv-1\r\n', {
      status: 200,
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="TEST-videos.csv"' },
    }))
    const file = await client.api.download('/research/experiments/e1/export?format=csv&table=videos', 'videos.csv')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/v1/research/experiments/e1/export?format=csv&table=videos')
    expect(header(init, 'Authorization')).toBe('Bearer t-export')
    expect(init?.cache).toBeUndefined()
    expect(file.filename).toBe('TEST-videos.csv')
    expect(await file.blob.text()).toContain('v-1')

    fetchMock.mockImplementation(async () => jsonResponse(400, { error: { code: 'VALIDATION', message: 'table: A CSV export needs a table' } }))
    await expect(client.api.download('/research/experiments/e1/export?format=csv', 'x.csv')).rejects.toMatchObject({ status: 400, code: 'VALIDATION' })
  })

  it('reads attachment file names safely', async () => {
    const client = await loadClient()
    expect(client.attachmentFilename('attachment; filename="A-b.json"', 'f')).toBe('A-b.json')
    expect(client.attachmentFilename("attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.csv", 'f')).toBe('résumé.csv')
    expect(client.attachmentFilename('attachment; filename="../../etc/passwd"', 'f')).toBe('.._.._etc_passwd')
    expect(client.attachmentFilename(null, 'fallback.csv')).toBe('fallback.csv')
    expect(client.attachmentFilename('attachment; filename=""', 'fallback.csv')).toBe('fallback.csv')
  })

  it('attaches the Bearer header with same-origin credentials only when a session exists', async () => {
    const client = await loadClient()
    fetchMock.mockImplementation(async () => jsonResponse(200, { items: [] }))

    await client.api.get('/videos')
    expect(header(fetchMock.mock.calls[0][1], 'Authorization')).toBeUndefined()

    client.startSession('t1')
    await client.api.get('/videos')
    const [url, init] = fetchMock.mock.calls[1]
    expect(url).toBe('/api/v1/videos')
    expect(header(init, 'Authorization')).toBe('Bearer t1')
    expect(init?.credentials).toBe('same-origin')
  })

  it('runs exactly one refresh for concurrent 401s and retries every request with the new token', async () => {
    const client = await loadClient()
    client.startSession('expired')
    fetchMock.mockImplementation(async (url, init) => {
      if (url.endsWith('/auth/refresh')) return jsonResponse(200, { user: { id: 'u1' }, accessToken: 'fresh' })
      if (header(init, 'Authorization') === 'Bearer fresh') return jsonResponse(200, { url })
      return unauthorized()
    })

    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) => client.api.get<{ url: string }>(`/videos/${i}`)),
    )

    const refreshCalls = callsTo(fetchMock, '/auth/refresh')
    expect(refreshCalls).toHaveLength(1)
    const [, refreshInit] = refreshCalls[0]
    expect(refreshInit?.method).toBe('POST')
    expect(header(refreshInit, 'X-YEH-Session')).toBe('1')
    expect(refreshInit?.credentials).toBe('same-origin')
    expect(refreshInit?.body).toBeUndefined()
    expect(results.map((r) => r.url)).toEqual([1, 2, 3, 4, 5].map((i) => `/api/v1/videos/${i}`))
    expect(client.getAccessToken()).toBe('fresh')
    // Each request: one 401 + one retry, plus the single refresh.
    expect(fetchMock).toHaveBeenCalledTimes(11)
  })

  it('does not refresh on a 401 for an anonymous request', async () => {
    const client = await loadClient()
    fetchMock.mockImplementation(async () => unauthorized())

    await expect(client.api.get('/history')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' })
    expect(callsTo(fetchMock, '/auth/refresh')).toHaveLength(0)
  })

  it('refreshes inside the cross-tab lock and shares the new token with other tabs', async () => {
    const locks = fakeLockManager()
    setLocks(locks)
    const client = await loadClient()
    const { received } = otherTab()
    client.startSession('expired')
    received.length = 0
    fetchMock.mockImplementation(async (url, init) => {
      if (url.endsWith('/auth/refresh')) return jsonResponse(200, { accessToken: 'fresh' })
      return header(init, 'Authorization') === 'Bearer fresh' ? jsonResponse(200, {}) : unauthorized()
    })

    await client.api.get('/videos')

    expect(locks.request).toHaveBeenCalledTimes(1)
    expect(locks.request).toHaveBeenCalledWith('yeh-auth-refresh', expect.any(Function))
    expect(callsTo(fetchMock, '/auth/refresh')).toHaveLength(1)
    expect(received).toEqual([{ type: 'token', accessToken: 'fresh' }])
  })

  it('reuses the token another tab obtained while this tab waited for the lock', async () => {
    const locks = fakeLockManager()
    setLocks(locks)
    const client = await loadClient()
    const { tab } = otherTab()
    client.startSession('expired')
    // The other tab finishes its refresh (and broadcasts) just before we get the lock.
    locks.request.mockImplementationOnce(async (_name, callback) => {
      tab.postMessage({ type: 'token', accessToken: 'from-other-tab' })
      return callback()
    })
    fetchMock.mockImplementation(async (url, init) => {
      if (url.endsWith('/auth/refresh')) return jsonResponse(200, { accessToken: 'must-not-happen' })
      return header(init, 'Authorization') === 'Bearer from-other-tab' ? jsonResponse(200, {}) : unauthorized()
    })

    await client.api.get('/videos')

    expect(callsTo(fetchMock, '/auth/refresh')).toHaveLength(0)
    expect(client.getAccessToken()).toBe('from-other-tab')
  })

  it('falls back to the in-tab single flight when navigator.locks is unavailable', async () => {
    const client = await loadClient()
    expect(navigator.locks).toBeUndefined()
    client.startSession('expired')
    fetchMock.mockImplementation(async (url, init) => {
      if (url.endsWith('/auth/refresh')) return jsonResponse(200, { accessToken: 'fresh' })
      return header(init, 'Authorization') === 'Bearer fresh' ? jsonResponse(200, {}) : unauthorized()
    })

    await Promise.all([client.api.get('/a'), client.api.get('/b'), client.refreshSession()])

    expect(callsTo(fetchMock, '/auth/refresh')).toHaveLength(1)
  })

  it('ends the session everywhere when the refresh is rejected', async () => {
    const client = await loadClient()
    const { received } = otherTab()
    const logouts = countEvents('auth:logout')
    client.startSession('expired')
    received.length = 0
    fetchMock.mockImplementation(async (url) =>
      url.endsWith('/auth/refresh')
        ? jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Refresh token expired' } })
        : unauthorized(),
    )

    await expect(client.api.get('/videos')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' })

    expect(client.hasSession()).toBe(false)
    expect(logouts).toHaveBeenCalledTimes(1)
    expect(received).toEqual([{ type: 'logout' }])
    expect(localStorage.getItem('yeh.session')).toBeNull()
  })

  it('keeps the session on a transient refresh failure', async () => {
    const client = await loadClient()
    const logouts = countEvents('auth:logout')
    client.startSession('expired')
    fetchMock.mockImplementation(async (url) =>
      url.endsWith('/auth/refresh') ? jsonResponse(503, { error: { code: 'UNAVAILABLE', message: 'down' } }) : unauthorized(),
    )

    await expect(client.api.get('/videos')).rejects.toMatchObject({ status: 401 })

    expect(logouts).not.toHaveBeenCalled()
    expect(client.getAccessToken()).toBe('expired')
  })

  it('logs out through /auth/logout with the session header and tells the other tabs', async () => {
    const client = await loadClient()
    const { received } = otherTab()
    const logouts = countEvents('auth:logout')
    client.startSession('t1')
    received.length = 0
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }))

    await client.endSession()

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/v1/auth/logout')
    expect(init?.method).toBe('POST')
    expect(header(init, 'X-YEH-Session')).toBe('1')
    expect(init?.credentials).toBe('same-origin')
    expect(init?.body).toBeUndefined()
    expect(client.hasSession()).toBe(false)
    expect(logouts).toHaveBeenCalledTimes(1)
    expect(received).toEqual([{ type: 'logout' }])
  })

  it('still ends the local session when the logout request fails', async () => {
    const client = await loadClient()
    client.startSession('t1')
    fetchMock.mockRejectedValue(new TypeError('offline'))

    await expect(client.endSession()).resolves.toBeUndefined()
    expect(client.hasSession()).toBe(false)
  })

  it('shares login with other tabs and follows their login and logout', async () => {
    const client = await loadClient()
    const { tab, received } = otherTab()
    const sessions = countEvents('auth:session')
    const logouts = countEvents('auth:logout')

    client.startSession('t1')
    expect(received).toEqual([{ type: 'token', accessToken: 't1' }])

    tab.postMessage({ type: 'logout' })
    expect(client.hasSession()).toBe(false)
    expect(logouts).toHaveBeenCalledTimes(1)

    tab.postMessage({ type: 'token', accessToken: 'from-a' })
    expect(client.getAccessToken()).toBe('from-a')
    expect(sessions).toHaveBeenCalledTimes(1)

    // A routine refresh elsewhere just rotates our token; no new session event.
    tab.postMessage({ type: 'token', accessToken: 'from-a-2' })
    expect(client.getAccessToken()).toBe('from-a-2')
    expect(sessions).toHaveBeenCalledTimes(1)
  })

  it('notices when another tab signed in with another account, and never replays a request under its token (REVIEW-3 risk 3)', async () => {
    const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`
    const client = await loadClient()
    const { tab } = otherTab()
    const sessions = countEvents('auth:session')
    client.startSession(jwt('account-1'))
    // The same account refreshing elsewhere: no event.
    tab.postMessage({ type: 'token', accessToken: jwt('account-1') })
    expect(sessions).toHaveBeenCalledTimes(0)
    // Another account signed in elsewhere (the cookie is shared): AuthContext must re-read the user.
    tab.postMessage({ type: 'token', accessToken: jwt('account-2') })
    expect(sessions).toHaveBeenCalledTimes(1)
    expect(client.tokenSubject(client.getAccessToken())).toBe('account-2')

    // A 401 whose refresh returns another account's token keeps its 401 (no replay under that account).
    client.startSession(jwt('account-2'))
    fetchMock.mockImplementation(async (url) => (
      url.endsWith('/auth/refresh') ? jsonResponse(200, { accessToken: jwt('account-3') }) : unauthorized()
    ))
    await expect(client.api.post('/research/experiments/e/interactions', {})).rejects.toMatchObject({ status: 401 })
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/interactions'))).toHaveLength(1)
    expect(sessions).toHaveBeenCalledTimes(2)
  })

  it('sends a keepalive request synchronously with the session token, without a 401 refresh', async () => {
    const client = await loadClient()
    client.startSession('t-keep')
    fetchMock.mockImplementation(async () => unauthorized())
    const sent = client.api.post('/research/experiments/e/interactions', { x: 1 }, { keepalive: true })
    // Issued in the same task (a page being unloaded runs no later one).
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ keepalive: true })
    expect(header(fetchMock.mock.calls[0][1], 'Authorization')).toBe('Bearer t-keep')
    await expect(sent).rejects.toMatchObject({ status: 401 })
    expect(callsTo(fetchMock, '/auth/refresh')).toHaveLength(0)
  })

  it('restores the session at startup with a single refresh before the first request', async () => {
    localStorage.setItem('yeh.session', '1')
    const client = await loadClient()
    fetchMock.mockImplementation(async (url) =>
      url.endsWith('/auth/refresh') ? jsonResponse(200, { accessToken: 'restored' }) : jsonResponse(200, { items: [] }),
    )

    await Promise.all([client.api.get('/history'), client.ensureSession(), client.api.get('/videos/liked')])

    expect(callsTo(fetchMock, '/auth/refresh')).toHaveLength(1)
    expect(client.getAccessToken()).toBe('restored')
    expect(header(callsTo(fetchMock, '/history')[0][1], 'Authorization')).toBe('Bearer restored')
    expect(header(callsTo(fetchMock, '/videos/liked')[0][1], 'Authorization')).toBe('Bearer restored')
  })

  it('skips the startup refresh in a browser that never signed in', async () => {
    const client = await loadClient()

    await client.ensureSession()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(client.hasSession()).toBe(false)
  })

  it('uses a token-free storage ping when BroadcastChannel is unavailable', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const client = await loadClient()
    const sessions = countEvents('auth:session')
    const logouts = countEvents('auth:logout')

    client.startSession('t1')
    const ping = localStorage.getItem('yeh.authPing') ?? ''
    expect(ping).toContain('"type":"session"')
    expect(ping).not.toContain('t1')

    window.dispatchEvent(new StorageEvent('storage', { key: 'yeh.authPing', newValue: JSON.stringify({ type: 'logout' }) }))
    expect(client.hasSession()).toBe(false)
    expect(logouts).toHaveBeenCalledTimes(1)

    // Another tab signed in: the cookie is shared, so this tab fetches its own token.
    fetchMock.mockImplementation(async () => jsonResponse(200, { accessToken: 'mine' }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'yeh.authPing', newValue: JSON.stringify({ type: 'session' }) }))
    await vi.waitFor(() => expect(sessions).toHaveBeenCalledTimes(1))
    expect(client.getAccessToken()).toBe('mine')
    expect(callsTo(fetchMock, '/auth/refresh')).toHaveLength(1)
  })

  it('honours AbortSignal and reports aborts as ApiError ABORTED', async () => {
    const client = await loadClient()
    const aborted = new AbortController()
    aborted.abort()

    await expect(client.api.get('/videos', { signal: aborted.signal })).rejects.toMatchObject({ code: 'ABORTED', status: 0 })
    expect(fetchMock).not.toHaveBeenCalled()

    const live = new AbortController()
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {}))
    await client.api.get('/videos', { signal: live.signal })
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(live.signal)

    fetchMock.mockRejectedValueOnce(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
    await expect(client.api.get('/videos')).rejects.toMatchObject({ code: 'ABORTED' })
  })

  it('surfaces the error envelope as ApiError', async () => {
    const client = await loadClient()
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { error: { code: 'CONFLICT', message: 'Email or handle already taken' } }))
    await expect(client.api.post('/auth/register', {})).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'Email or handle already taken',
    })

    fetchMock.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }))
    await expect(client.api.get('/videos')).rejects.toMatchObject({ status: 502, code: 'UNKNOWN', message: 'Request failed (502)' })

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(client.api.del('/history')).resolves.toBeNull()
  })
})

describe('url helpers', () => {
  it('qs keeps defined, non-empty params only', async () => {
    const { qs } = await loadClient()
    expect(qs({ a: 1, b: 'x y', c: '', d: null, e: undefined, f: false })).toBe('?a=1&b=x+y&f=false')
    expect(qs({})).toBe('')
    expect(qs({ cursor: null })).toBe('')
  })

  it('apiPath encodes every interpolated segment', async () => {
    const { apiPath } = await loadClient()
    expect(apiPath`/channels/${'my_lab'}/videos`).toBe('/channels/my_lab/videos')
    expect(apiPath`/channels/${'a/b?c=1#d'}`).toBe('/channels/a%2Fb%3Fc%3D1%23d')
    expect(apiPath`/videos/${'youtube:abc'}/related`).toBe('/videos/youtube%3Aabc/related')
    expect(apiPath`/comments/${42}/like`).toBe('/comments/42/like')
    expect(apiPath`/history`).toBe('/history')
  })
})
