// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { Page, VideoCard } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import Navbar from '../components/Navbar'
import { SEARCH_DEBOUNCE_MS, SEARCH_TIMEOUT_MESSAGE, searchErrorMessage, searchableQuery } from '../lib/searchQuery'
import SearchPage from './SearchPage'

vi.mock('../api/endpoints', () => ({
  search: vi.fn(),
  getPlatformCapabilities: vi.fn(async () => ({ videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null } })),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const search = vi.mocked(endpoints.search)

function card(id: string): VideoCard {
  return {
    id,
    title: `Video ${id}`,
    thumbnailUrl: null,
    durationSec: 30,
    viewCount: 3,
    publishedAt: '2026-01-01T00:00:00.000Z',
    channel: { id: 'c1', handle: 'chan', displayName: 'Channel', avatarColor: '#000' },
  }
}

const anonymous: AuthContextValue = {
  user: null,
  accountProfile: null,
  ready: true,
  login: vi.fn(),
  register: vi.fn(),
  logout: vi.fn(),
  refreshUser: vi.fn(),
  updateUser: vi.fn(),
  forgetDeletedAccount: vi.fn(),
}

let root: Root | null = null
let container: HTMLDivElement
let navigate: NavigateFunction
let currentLocation = ''

function Probe() {
  navigate = useNavigate()
  const location = useLocation()
  currentLocation = `${location.pathname}${location.search}`
  return null
}

async function mount(entry: string, element = <SearchPage />) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={anonymous}>
        <MemoryRouter initialEntries={[entry]}>
          <Probe />
          <Routes>
            <Route path="*" element={element} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    )
  })
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  search.mockReset()
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  container?.remove()
  vi.useRealTimers()
})

describe('SearchPage', () => {
  it('never sends terms without a word of three letters or digits and explains why (server rule SEARCH_TERMS_TOO_SHORT)', async () => {
    for (const terms of ['ab', 'a%20b', 'a-b', '!!!']) {
      await mount(`/search?q=${terms}`)
      await advance(SEARCH_DEBOUNCE_MS * 3)
      expect(search).not.toHaveBeenCalled()
      expect(container.textContent).toContain('Search terms too short')
      expect(container.textContent).toContain('one word of 3 or more letters or digits')
      await act(async () => root!.unmount())
      root = null
      container.remove()
    }
    expect(searchableQuery('a b cat')).toBe('a b cat')
    expect(searchableQuery('été')).toBe('été')
    expect(searchErrorMessage(new ApiError(400, 'SEARCH_TERMS_TOO_SHORT', 'short'))).toContain('one word of 3 or more')
  })

  it('debounces query changes and aborts the superseded request', async () => {
    const signals: AbortSignal[] = []
    search.mockImplementation((_params, options) => {
      signals.push(options!.signal!)
      return new Promise<Page<VideoCard>>(() => {})
    })
    await mount('/search?q=cats')
    await advance(SEARCH_DEBOUNCE_MS - 50)
    expect(search).not.toHaveBeenCalled()
    // A burst of changes inside the debounce window sends only the last query.
    await act(async () => navigate('/search?q=dogs'))
    await act(async () => navigate('/search?q=birds'))
    await advance(SEARCH_DEBOUNCE_MS + 10)
    expect(search).toHaveBeenCalledTimes(1)
    expect(search.mock.calls[0]![0]).toMatchObject({ q: 'birds', sort: 'relevance' })
    // Changing the sort aborts the running request before the next one starts.
    await act(async () => navigate('/search?q=birds&sort=date'))
    expect(signals[0]!.aborted).toBe(true)
    await advance(SEARCH_DEBOUNCE_MS + 10)
    expect(search).toHaveBeenCalledTimes(2)
    expect(search.mock.calls[1]![0]).toMatchObject({ q: 'birds', sort: 'date' })
  })

  it('aborts an infinite-scroll append when the query changes, and on unmount', async () => {
    let observerCallback: IntersectionObserverCallback | null = null
    class FakeObserver {
      constructor(callback: IntersectionObserverCallback) {
        observerCallback = callback
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', FakeObserver)
    const signals: AbortSignal[] = []
    search.mockImplementation((params, options) => {
      signals.push(options!.signal!)
      if (!params.cursor) return Promise.resolve({ items: [card('a'), card('b')], nextCursor: 'next-1' })
      return new Promise<Page<VideoCard>>(() => {})
    })
    await mount('/search?q=cats')
    await advance(SEARCH_DEBOUNCE_MS + 10)
    expect(container.textContent).toContain('Video a')
    await act(async () => {
      observerCallback!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    })
    expect(search).toHaveBeenCalledTimes(2)
    expect(search.mock.calls[1]![0]).toMatchObject({ q: 'cats', cursor: 'next-1' })
    await act(async () => navigate('/search?q=dogs'))
    expect(signals[1]!.aborted).toBe(true)
    await advance(SEARCH_DEBOUNCE_MS + 10)
    expect(search).toHaveBeenCalledTimes(3)
    await act(async () => root!.unmount())
    root = null
    expect(signals[2]!.aborted).toBe(true)
    vi.unstubAllGlobals()
  })

  it('shows a friendly message when the search times out', async () => {
    search.mockRejectedValue(new ApiError(503, 'SEARCH_TIMEOUT', 'Search took too long; try a more specific query'))
    await mount('/search?q=the')
    await advance(SEARCH_DEBOUNCE_MS + 10)
    expect(container.textContent).toContain(SEARCH_TIMEOUT_MESSAGE)
    expect(container.querySelector('button')?.textContent).toBe('Retry')
  })
})

describe('Navbar search and sign-in link', () => {
  it('does not navigate for terms under three characters and announces the hint', async () => {
    await mount('/browse', <Navbar />)
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    const form = container.querySelector('form')!
    const setValue = (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await act(async () => setValue(' ab '))
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(currentLocation).toBe('/browse')
    const hint = container.querySelector('#navbar-search-hint')!
    expect(hint.getAttribute('aria-live')).toBe('polite')
    expect(hint.textContent).toContain('one word of 3 or more letters or digits')
    expect(input.getAttribute('aria-describedby')).toBe('navbar-search-hint')
    expect(input.maxLength).toBe(100)
    await act(async () => setValue('abc'))
    expect(hint.textContent).toBe('')
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(currentLocation).toBe('/search?q=abc')
  })

  it('keeps from, role and lang on the sign-in pages, and returns to the current page elsewhere', async () => {
    await mount('/register?role=participant&from=%2Fexperiment%2FABC%3Fpid%3D1&lang=fr', <Navbar />)
    const signIn = () => container.querySelector<HTMLAnchorElement>('a.btn-ghost')!.getAttribute('href')
    const params = new URLSearchParams(signIn()!.split('?')[1])
    expect(signIn()!.startsWith('/login?')).toBe(true)
    expect(params.get('from')).toBe('/experiment/ABC?pid=1')
    expect(params.get('role')).toBe('participant')
    expect(params.get('lang')).toBe('fr')

    await act(async () => navigate('/login?from=%2F%5Cevil.com&role=admin'))
    expect(signIn()).toBe('/login')

    await act(async () => navigate('/watch/abc?t=1'))
    expect(signIn()).toBe(`/login?from=${encodeURIComponent('/watch/abc?t=1')}`)
  })
})
