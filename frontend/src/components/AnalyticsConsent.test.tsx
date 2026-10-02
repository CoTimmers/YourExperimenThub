// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import { ANALYTICS_CONSENT_KEY, GTAG_SCRIPT_URL, resetAnalyticsForTests } from '../lib/analytics'
import type { PlatformCapabilities } from '../lib/platformCapabilities'
import { TERMS_VERSION } from '../lib/terms'
import { isThirdPartyScriptLoaded, resetThirdPartyScriptsForTests } from '../lib/thirdPartyPages'
import { resetPlatformCapabilitiesForTests } from '../lib/usePlatformCapabilities'
import AnalyticsConsent, { CookieSettingsLink } from './AnalyticsConsent'

// Google Analytics (optional, README.md "Optional Google services"): nothing
// of Google before an explicit consent, the choice remembered in this browser,
// changeable from "Cookie settings", and never on study, participant or
// account-link pages or for a participant account.

vi.mock('../api/endpoints', () => ({ getPlatformCapabilities: vi.fn() }))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const GA_ID = 'G-TEST000000'

function capabilities(gaMeasurementId = GA_ID): PlatformCapabilities {
  return {
    videoUploads: false, accountEmails: true, emailVerificationRequired: true,
    privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null },
    recaptchaSiteKey: '', gaMeasurementId, terms: { version: `${TERMS_VERSION}+analytics`, governingLaw: '', jurisdiction: '' },
  }
}

function account(accountType: 'participant' | 'researcher'): User {
  return {
    id: `${accountType}-1`, email: 'a@example.com', handle: 'h', displayName: 'D', description: '', avatarColor: '#000',
    accountType, createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: `${TERMS_VERSION}+analytics`, termsAcceptedAt: null,
  }
}

function authValue(user: User | null): AuthContextValue {
  return {
    user, accountProfile: user ? { accountType: user.accountType } : null, ready: true,
    login: vi.fn(), register: vi.fn(), logout: vi.fn(), refreshUser: vi.fn(), updateUser: vi.fn(), forgetDeletedAccount: vi.fn(),
  }
}

let root: Root | null = null
let container: HTMLDivElement | null = null
let navigate: ((to: string) => void) | null = null

function Navigator() {
  const go = useNavigate()
  navigate = (to) => void go(to)
  return null
}

async function settle() {
  for (let index = 0; index < 6; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function renderAt(url: string, user: User | null = null) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={authValue(user)}>
        <MemoryRouter initialEntries={[url]}>
          <Navigator />
          <footer><CookieSettingsLink /></footer>
          <AnalyticsConsent />
        </MemoryRouter>
      </AuthContext.Provider>,
    )
  })
  await settle()
}

function unmount() {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
}

const banner = () => container!.querySelector('.consent-banner')
const gtagScripts = () => Array.from(document.head.querySelectorAll<HTMLScriptElement>('script')).filter((script) => script.src.startsWith(GTAG_SCRIPT_URL))
function button(label: string): HTMLButtonElement {
  const found = Array.from(container!.querySelectorAll('button')).find((node) => node.textContent === label)
  if (!found) throw new Error(`no button "${label}" in: ${container!.textContent}`)
  return found
}
/** The gtag commands queued so far, as arrays. */
const commands = () => (window.dataLayer ?? []).map((entry) => Array.from(entry as ArrayLike<unknown>))

beforeEach(() => {
  vi.resetAllMocks()
  resetPlatformCapabilitiesForTests()
  resetAnalyticsForTests()
  resetThirdPartyScriptsForTests()
  window.localStorage.clear()
  vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities())
})

afterEach(() => {
  unmount()
  for (const script of document.head.querySelectorAll('script')) script.remove()
})

describe('the analytics consent', () => {
  it('loads nothing before the visitor chose, and nothing at all when the server has no measurement ID', async () => {
    await renderAt('/')
    expect(banner()?.textContent).toContain('Audience measurement')
    expect(gtagScripts()).toHaveLength(0)
    expect(window.gtag).toBeUndefined()
    expect(isThirdPartyScriptLoaded('analytics')).toBe(false)
    unmount()

    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities(''))
    resetPlatformCapabilitiesForTests()
    await renderAt('/')
    expect(banner()).toBeNull()
    expect(container!.querySelector('footer')!.textContent).toBe('')
    expect(gtagScripts()).toHaveLength(0)
  })

  it('loads Google Analytics after "Accept", denied by default for everything but analytics, without ads or signals, and sends path-only page views', async () => {
    await renderAt('/researcher?tab=studies')
    await act(async () => button('Accept').click())
    await settle()
    expect(banner()).toBeNull()
    expect(gtagScripts().map((script) => script.src)).toEqual([`${GTAG_SCRIPT_URL}?id=${GA_ID}`])
    expect(isThirdPartyScriptLoaded('analytics')).toBe(true)
    expect(JSON.parse(window.localStorage.getItem(ANALYTICS_CONSENT_KEY)!)).toMatchObject({ choice: 'granted' })
    const queued = commands()
    expect(queued[0]).toEqual(['consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' }])
    expect(queued[1]).toEqual(['consent', 'update', { analytics_storage: 'granted' }])
    expect(queued.find((command) => command[0] === 'config')).toEqual(['config', GA_ID, expect.objectContaining({
      send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
    })])
    const pageViews = () => commands().filter((command) => command[0] === 'event' && command[1] === 'page_view')
    expect(pageViews()).toEqual([['event', 'page_view', expect.objectContaining({ page_location: `${window.location.origin}/researcher` })]])

    // One page view per page, without the query string.
    await act(async () => navigate!('/search?q=private+words'))
    await settle()
    expect(pageViews().at(-1)).toEqual(['event', 'page_view', expect.objectContaining({ page_location: `${window.location.origin}/search` })])
    expect(JSON.stringify(commands())).not.toContain('private')
  })

  it('remembers "Decline" in this browser: nothing loads, now or on the next visit', async () => {
    await renderAt('/browse')
    await act(async () => button('Decline').click())
    expect(banner()).toBeNull()
    expect(JSON.parse(window.localStorage.getItem(ANALYTICS_CONSENT_KEY)!)).toMatchObject({ choice: 'denied' })
    unmount()
    resetAnalyticsForTests()
    await renderAt('/browse')
    expect(banner()).toBeNull()
    expect(gtagScripts()).toHaveLength(0)
    expect(window.gtag).toBeUndefined()
  })

  it('lets the visitor change the choice from "Cookie settings"; withdrawing deletes the cookies', async () => {
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, JSON.stringify({ choice: 'denied', at: 'x' }))
    await renderAt('/guide')
    expect(banner()).toBeNull()
    await act(async () => button('Cookie settings').click())
    expect(banner()?.textContent).toContain('Your current choice: declined.')
    expect(document.activeElement?.textContent).toBe('Decline')
    await act(async () => button('Accept').click())
    await settle()
    expect(gtagScripts()).toHaveLength(1)
    unmount()

    // Withdrawn on a page that has not loaded the script yet (a reload would follow otherwise).
    resetAnalyticsForTests()
    resetThirdPartyScriptsForTests()
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, JSON.stringify({ choice: 'granted', at: 'x' }))
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities())
    document.cookie = '_ga=GA1.1.123.456; path=/'
    document.cookie = '_ga_TEST000000=GS1.1.1; path=/'
    document.cookie = 'other=kept; path=/'
    await renderAt('/login')
    expect(container!.querySelector('footer')!.textContent).toBe('')
    unmount()
    await renderAt('/datasets', account('researcher'))
    await act(async () => button('Cookie settings').click())
    // (the script of this page counts as loaded: pretend it was not, so no reload)
    resetThirdPartyScriptsForTests()
    await act(async () => button('Decline').click())
    expect(document.cookie).toBe('other=kept')
    expect(JSON.parse(window.localStorage.getItem(ANALYTICS_CONSENT_KEY)!)).toMatchObject({ choice: 'denied' })
  })

  it('never runs, nor asks, on study, participant, sign-in or account-link pages, or for a participant account', async () => {
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, JSON.stringify({ choice: 'granted', at: 'x' }))
    const pages = [
      '/experiment/STUDY-1',
      '/watch/abc?experiment=STUDY-1',
      '/participant',
      '/participant/invite',
      '/login',
      '/register',
      '/forgot-password',
      '/reset-password',
      '/verify-email',
      '/account',
      '/browse?lang=fr',
    ]
    for (const url of pages) {
      await renderAt(url)
      expect(gtagScripts(), url).toHaveLength(0)
      expect(container!.textContent, url).toBe('')
      unmount()
    }
    // A participant account: not even on a public page.
    await renderAt('/', account('participant'))
    expect(gtagScripts()).toHaveLength(0)
    expect(container!.textContent).toBe('')
    expect(window.gtag).toBeUndefined()
    unmount()
    // A researcher on a researcher page: measured (consent given).
    await renderAt('/researcher', account('researcher'))
    expect(gtagScripts()).toHaveLength(1)
  })
})
