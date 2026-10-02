import { useSyncExternalStore } from 'react'
import { isThirdPartyScriptLoaded, markThirdPartyScriptLoaded } from './thirdPartyPages.ts'

/*
 * Google Analytics 4 (README.md "Optional Google services"): on when the
 * server publishes a measurement ID (`GET /capabilities` → `gaMeasurementId`),
 * and then only for a visitor who accepted it, on the pages of
 * `isAnalyticsPage` (lib/thirdPartyPages.ts), never for a participant account
 * (components/AnalyticsConsent.tsx). Nothing of Google loads before the
 * consent; declining keeps it away for good (until the visitor changes their
 * choice under "Cookie settings").
 *
 * The consent is this browser's (localStorage), not an account's. gtag runs
 * with Consent Mode v2 defaults denied — only `analytics_storage` is granted,
 * after the consent; advertising storage, user data and personalization stay
 * denied — without Google signals or ad personalization, with cookies kept
 * at most 13 months. GA4 does not log or store IP addresses (there is no
 * `anonymize_ip` to set). Page views are sent by the app, one per page,
 * with the address's path only (no query string: search terms stay here).
 */

export type AnalyticsConsent = 'granted' | 'denied'

/** The visitor's choice in this browser. */
export const ANALYTICS_CONSENT_KEY = 'yeh.analytics.consent'
/** Google Analytics' own cookies (`_ga`, `_ga_<container>`), kept at most 13 months. */
const COOKIE_MAX_AGE_SECONDS = 13 * 30 * 24 * 60 * 60

let memoryConsent: AnalyticsConsent | null = null
let settingsOpen = false
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The stored choice (storage blocked: this page's choice). */
export function readAnalyticsConsent(): AnalyticsConsent | null {
  try {
    const raw = window.localStorage.getItem(ANALYTICS_CONSENT_KEY)
    if (raw === null) return memoryConsent
    const choice = (JSON.parse(raw) as { choice?: unknown } | null)?.choice
    return choice === 'granted' || choice === 'denied' ? choice : null
  } catch {
    return memoryConsent
  }
}

function writeAnalyticsConsent(choice: AnalyticsConsent): void {
  memoryConsent = choice
  try {
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, JSON.stringify({ choice, at: new Date().toISOString() }))
  } catch {
    /* Storage blocked: the choice holds for this page only. */
  }
}

export function useAnalyticsConsent(): { consent: AnalyticsConsent | null; settingsOpen: boolean } {
  const consent = useSyncExternalStore(subscribe, readAnalyticsConsent, () => null)
  const open = useSyncExternalStore(subscribe, () => settingsOpen, () => false)
  return { consent, settingsOpen: open }
}

/** "Cookie settings": shows the choice again. */
export function openAnalyticsSettings(): void {
  settingsOpen = true
  notify()
}

export function closeAnalyticsSettings(): void {
  settingsOpen = false
  notify()
}

/**
 * Records the visitor's choice. Withdrawing a consent deletes Google
 * Analytics' cookies and, when its script already runs in this page,
 * reloads the page to leave it behind.
 */
export function chooseAnalytics(choice: AnalyticsConsent): void {
  writeAnalyticsConsent(choice)
  settingsOpen = false
  notify()
  if (choice === 'denied') {
    deleteAnalyticsCookies()
    if (isThirdPartyScriptLoaded('analytics')) window.location.reload()
  }
}

/** Google Analytics' cookies (`_ga`, `_ga_…`, and the legacy `_gid`/`_gat`), on this host and its parent domains. */
export function deleteAnalyticsCookies(): void {
  const names = document.cookie
    .split(';')
    .map((cookie) => cookie.split('=', 1)[0]!.trim())
    .filter((name) => name === '_ga' || name.startsWith('_ga_') || name === '_gid' || name.startsWith('_gat'))
  if (names.length === 0) return
  const labels = window.location.hostname.split('.')
  const domains = ['', ...labels.slice(0, -1).map((_, index) => `; domain=.${labels.slice(index).join('.')}`)]
  for (const name of names) {
    for (const domain of domains) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${domain}`
  }
}

declare global {
  interface Window {
    dataLayer?: unknown[]
    gtag?: (...args: unknown[]) => void
  }
}

/** Google's tag (the CSP allows https://www.googletagmanager.com for it). */
export const GTAG_SCRIPT_URL = 'https://www.googletagmanager.com/gtag/js'

let loadedMeasurementId: string | null = null
let lastPageView: string | null = null

/** Starts Google Analytics in this page (once). Only after the visitor's consent. */
export function loadAnalytics(measurementId: string): void {
  if (loadedMeasurementId) return
  loadedMeasurementId = measurementId
  // From now on this document holds Google code: pages outside the measured ones load fresh.
  markThirdPartyScriptLoaded('analytics')
  window.dataLayer = window.dataLayer ?? []
  // gtag.js reads `arguments` objects from the data layer (not arrays).
  window.gtag = function gtag() {
    window.dataLayer!.push(arguments)
  }
  const gtag = window.gtag
  gtag('consent', 'default', {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: 'denied',
  })
  gtag('consent', 'update', { analytics_storage: 'granted' })
  gtag('set', 'ads_data_redaction', true)
  gtag('js', new Date())
  gtag('config', measurementId, {
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    cookie_expires: COOKIE_MAX_AGE_SECONDS,
    ...(window.location.protocol === 'https:' ? { cookie_flags: 'SameSite=Lax;Secure' } : {}),
  })
  const script = document.createElement('script')
  script.async = true
  script.src = `${GTAG_SCRIPT_URL}?id=${encodeURIComponent(measurementId)}`
  document.head.appendChild(script)
}

/** One page view for `pathname` (the address without its query string or fragment). */
export function sendPageView(pathname: string): void {
  const gtag = window.gtag
  if (!loadedMeasurementId || !gtag || lastPageView === pathname) return
  lastPageView = pathname
  const pageLocation = `${window.location.origin}${pathname}`
  // Every later event of this page reports this address too (not the one with the query string).
  gtag('set', { page_location: pageLocation, page_title: document.title })
  gtag('event', 'page_view', { page_location: pageLocation, page_title: document.title })
}

/** Test hook: a fresh document. */
export function resetAnalyticsForTests(): void {
  loadedMeasurementId = null
  lastPageView = null
  memoryConsent = null
  settingsOpen = false
  delete window.gtag
  delete window.dataLayer
}
