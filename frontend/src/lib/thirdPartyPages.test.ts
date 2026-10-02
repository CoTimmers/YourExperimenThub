import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  guardRouterNavigation,
  isAnalyticsPage,
  isRecaptchaPage,
  markThirdPartyScriptLoaded,
  mayShowInThisDocument,
  registerPopstateGuard,
  resetThirdPartyScriptsForTests,
} from './thirdPartyPages'

// Where the optional Google scripts may run, and the full page load that
// leaves one behind before the visitor reaches any other page (a study above
// all): the router's navigations and the browser's back/forward buttons.

/** A stand-in window: an event target with a location whose navigations are recorded. */
function fakeWindow(url: string) {
  const target = new EventTarget() as EventTarget & { location: Record<string, unknown> }
  const current = new URL(url)
  target.location = {
    get href() { return current.href },
    get origin() { return current.origin },
    get pathname() { return current.pathname },
    get search() { return current.search },
    assign: vi.fn(),
    replace: vi.fn(),
    reload: vi.fn(),
  }
  return { window: target as unknown as Window, location: target.location as { assign: ReturnType<typeof vi.fn>; replace: ReturnType<typeof vi.fn>; reload: ReturnType<typeof vi.fn> }, current }
}

afterEach(() => resetThirdPartyScriptsForTests())

describe('the pages of the optional Google services', () => {
  it('runs reCAPTCHA on registration and "Forgot your password?" only', () => {
    expect(isRecaptchaPage('/register')).toBe(true)
    expect(isRecaptchaPage('/forgot-password')).toBe(true)
    for (const path of ['/', '/login', '/reset-password', '/experiment/X', '/account']) expect(isRecaptchaPage(path), path).toBe(false)
  })

  it('measures public and researcher pages only — never a study, a participant, sign-in or account-link page, nor a study-language link', () => {
    for (const [path, search] of [['/', ''], ['/browse', ''], ['/search', '?q=x'], ['/watch/abc', ''], ['/channel/lab', ''], ['/guide/codebook', ''], ['/privacy', ''], ['/terms', ''], ['/researcher', ''], ['/researcher/experiments/1/edit', ''], ['/datasets', ''], ['/studio', ''], ['/upload', '']]) {
      expect(isAnalyticsPage(path!, search!), path).toBe(true)
    }
    for (const [path, search] of [
      ['/experiment/STUDY', ''], ['/watch/abc', '?experiment=STUDY'], ['/participant', ''], ['/participant/invite', ''],
      ['/login', ''], ['/register', ''], ['/forgot-password', ''], ['/reset-password', ''], ['/verify-email', ''],
      ['/account', ''], ['/account/deleted', ''], ['/admin', ''], ['/history', ''], ['/privacy', '?lang=fr'], ['/', '?lang=de'],
    ]) {
      expect(isAnalyticsPage(path!, search!), `${path}${search}`).toBe(false)
    }
  })

  it('lets a document show any page until a Google script was loaded into it', () => {
    expect(mayShowInThisDocument('/experiment/STUDY', '')).toBe(true)
    markThirdPartyScriptLoaded('analytics')
    expect(mayShowInThisDocument('/researcher', '')).toBe(true)
    expect(mayShowInThisDocument('/experiment/STUDY', '')).toBe(false)
    resetThirdPartyScriptsForTests()
    markThirdPartyScriptLoaded('recaptcha')
    expect(mayShowInThisDocument('/forgot-password', '')).toBe(true)
    expect(mayShowInThisDocument('/researcher', '')).toBe(false)
  })
})

describe('leaving a document that holds a Google script', () => {
  function guarded(url: string) {
    const fake = fakeWindow(url)
    const navigate = vi.fn(async (_to: unknown, _options?: { replace?: boolean }): Promise<void> => undefined)
    const router = guardRouterNavigation({ navigate }, fake.window)
    return { ...fake, navigate, router }
  }

  it('navigates inside the app as usual while no Google script was loaded', async () => {
    const { router, navigate, location } = guarded('https://yeh.example/researcher')
    await router.navigate('/experiment/STUDY')
    expect(navigate).toHaveBeenCalledWith('/experiment/STUDY', undefined)
    expect(location.assign).not.toHaveBeenCalled()
  })

  it('turns a navigation to a page outside the script\'s pages into a full page load, before the address changes', async () => {
    const { router, navigate, location } = guarded('https://yeh.example/researcher')
    markThirdPartyScriptLoaded('analytics')
    await router.navigate('/browse')
    expect(navigate).toHaveBeenCalledTimes(1)
    await router.navigate('/experiment/STUDY?PROLIFIC_PID=1')
    expect(location.assign).toHaveBeenCalledWith('https://yeh.example/experiment/STUDY?PROLIFIC_PID=1')
    await router.navigate({ pathname: '/participant' }, { replace: true })
    expect(location.replace).toHaveBeenCalledWith('https://yeh.example/participant')
    expect(navigate).toHaveBeenCalledTimes(1)
    // Back and forward by number are left to the popstate guard.
    await router.navigate(-1)
    expect(navigate).toHaveBeenLastCalledWith(-1, undefined)
  })

  it('reloads a page reached with back/forward before the router or a Google script hears of it', () => {
    const { window: target, location } = fakeWindow('https://yeh.example/experiment/STUDY')
    registerPopstateGuard(target)
    const laterListener = vi.fn()
    target.addEventListener('popstate', laterListener)

    target.dispatchEvent(new Event('popstate'))
    expect(laterListener).toHaveBeenCalledTimes(1)
    expect(location.reload).not.toHaveBeenCalled()

    markThirdPartyScriptLoaded('recaptcha')
    target.dispatchEvent(new Event('popstate'))
    expect(laterListener).toHaveBeenCalledTimes(1)
    expect(location.reload).toHaveBeenCalledTimes(1)
  })
})
