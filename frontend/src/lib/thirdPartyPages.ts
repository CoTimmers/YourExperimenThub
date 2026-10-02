import { createPath, type To } from 'react-router-dom'
import { isStudyRoute } from './studyShell.ts'

/*
 * Where the optional Google services may run (README.md "Optional Google
 * services"), and the guarantee that they never reach any other page.
 *
 * - reCAPTCHA: registration and "Forgot your password?" only.
 * - Google Analytics: an allowlist of public and researcher pages, after the
 *   visitor's consent, never for a participant account (components/
 *   AnalyticsConsent.tsx). Study pages, participant pages, the sign-in and
 *   account-link pages and any page opened in a study's language (`?lang=`)
 *   are not on it.
 *
 * A Google script, once loaded, stays in the document — and this is a
 * single-page app, so it would follow the visitor into a study (Google
 * Analytics also reports history changes by itself). So a document where one
 * was loaded never shows another page: a navigation to a page outside the
 * script's pages becomes a full page load, which leaves the script behind
 * (`installThirdPartyNavigationGuard`).
 */

/** Pages that load reCAPTCHA. */
export function isRecaptchaPage(pathname: string): boolean {
  return pathname === '/register' || pathname === '/forgot-password'
}

const ANALYTICS_PAGES: readonly RegExp[] = [
  // Public pages.
  /^\/$/,
  /^\/browse\/?$/,
  /^\/search\/?$/,
  /^\/watch\/[^/]+\/?$/,
  /^\/channel\/[^/]+\/?$/,
  /^\/guide(\/.*)?$/,
  /^\/privacy\/?$/,
  /^\/terms\/?$/,
  // Researcher pages.
  /^\/researcher(\/.*)?$/,
  /^\/datasets\/?$/,
  /^\/studio\/?$/,
  /^\/upload\/?$/,
]

/** Pages where Google Analytics may run (with consent, for a visitor who is not signed in as a participant). */
export function isAnalyticsPage(pathname: string, search: string): boolean {
  if (isStudyRoute(pathname, search)) return false
  // A page in a study's language is part of a participant's way into a study.
  if (new URLSearchParams(search).has('lang')) return false
  return ANALYTICS_PAGES.some((pattern) => pattern.test(pathname))
}

export type ThirdPartyScript = 'recaptcha' | 'analytics'

const loadedScripts = new Set<ThirdPartyScript>()

/** Records that `script` was added to this document (it can never be removed again). */
export function markThirdPartyScriptLoaded(script: ThirdPartyScript): void {
  loadedScripts.add(script)
}

export function isThirdPartyScriptLoaded(script: ThirdPartyScript): boolean {
  return loadedScripts.has(script)
}

/** Test hook: a fresh document. */
export function resetThirdPartyScriptsForTests(): void {
  loadedScripts.clear()
}

/** Whether this document may show the page at `pathname` + `search` (no Google script there that does not belong there). */
export function mayShowInThisDocument(pathname: string, search: string): boolean {
  if (loadedScripts.has('recaptcha') && !isRecaptchaPage(pathname)) return false
  if (loadedScripts.has('analytics') && !isAnalyticsPage(pathname, search)) return false
  return true
}

interface GuardedRouter {
  // Method syntax: the router's overloads (a number, or a target and options) fit it.
  navigate(to: To | number | null, options?: { replace?: boolean }): Promise<void>
}

/**
 * Leaves a document that holds a Google script by a full page load whenever
 * the next page is not one of the script's pages: the router's navigations
 * (links, redirects, `navigate()`) before they change the address, and the
 * browser's back and forward buttons before anyone else hears of them. Call
 * before the router is created (`registerPopstateGuard`), then with it.
 */
export function registerPopstateGuard(target: Window = window): void {
  target.addEventListener('popstate', (event) => {
    if (mayShowInThisDocument(target.location.pathname, target.location.search)) return
    // Neither the router nor a Google script hears of this page: reload it fresh.
    event.stopImmediatePropagation()
    target.location.reload()
  })
}

export function guardRouterNavigation<Router extends GuardedRouter>(router: Router, target: Window = window): Router {
  const navigate = router.navigate.bind(router)
  router.navigate = ((to: To | number | null, options?: { replace?: boolean }) => {
    if (loadedScripts.size > 0 && to !== null && typeof to !== 'number') {
      const next = new URL(typeof to === 'string' ? to : createPath(to), target.location.href)
      if (next.origin === target.location.origin && !mayShowInThisDocument(next.pathname, next.search)) {
        if (options?.replace) target.location.replace(next.href)
        else target.location.assign(next.href)
        return Promise.resolve()
      }
    }
    return navigate(to as To, options)
  }) as Router['navigate']
  return router
}
