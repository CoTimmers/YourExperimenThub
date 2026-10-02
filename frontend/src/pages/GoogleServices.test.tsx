// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import TermsGate from '../components/TermsGate'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import { loadParticipantStrings } from '../lib/i18n/participant'
import { loadPrivacyNotice } from '../lib/i18n/privacyNotice'
import { loadTermsText } from '../lib/i18n/termsText'
import type { PlatformCapabilities } from '../lib/platformCapabilities'
import { RECAPTCHA_SCRIPT_URL, resetRecaptchaForTests } from '../lib/recaptcha'
import { TERMS_VERSION } from '../lib/terms'
import { isThirdPartyScriptLoaded, resetThirdPartyScriptsForTests } from '../lib/thirdPartyPages'
import { resetPlatformCapabilitiesForTests } from '../lib/usePlatformCapabilities'
import ForgotPasswordPage from './ForgotPasswordPage'
import PrivacyPage from './PrivacyPage'
import RegisterPage from './RegisterPage'
import TermsPage from './TermsPage'

// The optional Google services in the web app (README.md "Optional Google
// services"): reCAPTCHA on registration and "Forgot your password?" only, its
// token sent with the form, Google's attribution instead of the badge; the
// privacy notice and the Terms of Use describe exactly the services the
// server runs, and the Terms version accepted includes them.

vi.mock('../api/endpoints', () => ({
  getPlatformCapabilities: vi.fn(),
  getRegistrationOptions: vi.fn(),
  requestPasswordReset: vi.fn(),
  acceptTerms: vi.fn(),
  getResearchExperimentByCode: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SITE_KEY = 'test-recaptcha-site-key-000000000000'
const GA_ID = 'G-TEST000000'
const NO_OPERATOR = { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }

function capabilities(services: { recaptcha?: boolean; analytics?: boolean } = {}): PlatformCapabilities {
  const version = `${TERMS_VERSION}${services.recaptcha ? '+recaptcha' : ''}${services.analytics ? '+analytics' : ''}`
  return {
    videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: NO_OPERATOR,
    recaptchaSiteKey: services.recaptcha ? SITE_KEY : '', gaMeasurementId: services.analytics ? GA_ID : '',
    terms: { version, governingLaw: '', jurisdiction: '' },
  }
}

function account(termsVersion: string): User {
  return {
    id: 'r1', email: 'r@example.com', handle: 'lab', displayName: 'Lab', description: '', avatarColor: '#000',
    accountType: 'researcher', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion, termsAcceptedAt: null,
  }
}

const auth = { register: vi.fn(), updateUser: vi.fn(), logout: vi.fn(async () => true), refreshUser: vi.fn(async () => undefined) }
function authValue(user: User | null): AuthContextValue {
  return {
    user,
    accountProfile: user ? { accountType: user.accountType } : null,
    ready: true,
    login: vi.fn(),
    register: auth.register,
    logout: auth.logout,
    refreshUser: auth.refreshUser,
    updateUser: auth.updateUser,
    forgetDeletedAccount: vi.fn(),
  }
}

let root: Root | null = null
let container: HTMLDivElement | null = null

async function settle() {
  for (let index = 0; index < 8; index += 1) {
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
          <TermsGate>
            <Routes>
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/privacy" element={<PrivacyPage />} />
              <Route path="/terms" element={<TermsPage />} />
              <Route path="*" element={<div>Researcher page</div>} />
            </Routes>
          </TermsGate>
        </MemoryRouter>
      </AuthContext.Provider>,
    )
  })
  await settle()
}

const text = () => container?.textContent ?? ''
const recaptchaScripts = () => Array.from(document.head.querySelectorAll<HTMLScriptElement>('script')).filter((script) => script.src.startsWith(RECAPTCHA_SCRIPT_URL))

/** Google's script "loads": the API it defines, answering `execute` with `token` (or failing). */
function loadGoogleScript(execute: () => Promise<string>) {
  window.grecaptcha = { ready: (callback) => callback(), execute: vi.fn(execute) }
  for (const script of recaptchaScripts()) script.dispatchEvent(new Event('load'))
}

function fill(selector: string, value: string) {
  const input = container!.querySelector<HTMLInputElement>(selector)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function submitParticipantRegistration() {
  await act(async () => {
    fill('#reg-email', 'p@example.org')
    fill('#reg-password', 'password-123')
  })
  const boxes = Array.from(container!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
  await act(async () => {
    boxes.at(-2)!.click()
    boxes.at(-1)!.click()
  })
  await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  await settle()
}

beforeAll(async () => {
  await Promise.all((['fr', 'nl', 'de'] as const).flatMap((language) => [loadParticipantStrings(language), loadTermsText(language), loadPrivacyNotice(language)]))
})

beforeEach(() => {
  vi.resetAllMocks()
  auth.logout.mockImplementation(async () => true)
  resetPlatformCapabilitiesForTests()
  resetRecaptchaForTests()
  resetThirdPartyScriptsForTests()
  vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities())
  vi.mocked(endpoints.getRegistrationOptions).mockResolvedValue({ researcherSignup: 'open' })
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
  for (const script of document.head.querySelectorAll('script')) script.remove()
  delete window.grecaptcha
})

describe('reCAPTCHA', () => {
  it('is inert when the server has no site key: no script, no token, no attribution', async () => {
    await renderAt('/register?role=participant')
    await submitParticipantRegistration()
    expect(recaptchaScripts()).toHaveLength(0)
    expect(isThirdPartyScriptLoaded('recaptcha')).toBe(false)
    expect(auth.register).toHaveBeenCalledWith(expect.not.objectContaining({ captchaToken: expect.anything() }))
    expect(auth.register).toHaveBeenCalledWith(expect.objectContaining({ termsVersion: TERMS_VERSION }))
    expect(text()).not.toContain('protected by reCAPTCHA')
  })

  it('loads on registration, sends a token for the "register" action and the Terms version with the service', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities({ recaptcha: true }))
    await renderAt('/register?role=participant')
    // Loaded with the page (reCAPTCHA scores how the page is used).
    expect(recaptchaScripts().map((script) => script.src)).toEqual([`${RECAPTCHA_SCRIPT_URL}?render=${SITE_KEY}`])
    expect(isThirdPartyScriptLoaded('recaptcha')).toBe(true)
    loadGoogleScript(async () => 'token-1')
    // Google's attribution instead of the hidden badge, with its two links.
    expect(text()).toContain('This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.')
    expect(container!.querySelector('a[href="https://policies.google.com/privacy"]')).not.toBeNull()
    expect(container!.querySelector('a[href="https://policies.google.com/terms"]')).not.toBeNull()

    await submitParticipantRegistration()
    expect(window.grecaptcha!.execute).toHaveBeenCalledWith(SITE_KEY, { action: 'register' })
    expect(auth.register).toHaveBeenCalledWith(expect.objectContaining({ captchaToken: 'token-1', termsVersion: `${TERMS_VERSION}+recaptcha` }))
  })

  it('says so, in the study language, when the script cannot load or the server refuses the check', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities({ recaptcha: true }))
    await renderAt('/register?role=participant&lang=fr')
    expect(text()).toContain('Ce site est protégé par reCAPTCHA')
    // The preload fails; the submit tries once more, which fails too.
    for (const script of recaptchaScripts()) script.dispatchEvent(new Event('error'))
    await submitParticipantRegistration()
    expect(recaptchaScripts()).toHaveLength(2)
    await act(async () => recaptchaScripts().at(-1)!.dispatchEvent(new Event('error')))
    await settle()
    expect(auth.register).not.toHaveBeenCalled()
    expect(text()).toContain('La vérification de sécurité (Google reCAPTCHA) n’a pas pu être chargée.')

    // A new attempt loads the script again; the server's refusal is explained too.
    auth.register.mockRejectedValueOnce(new ApiError(400, 'CAPTCHA_FAILED', 'failed'))
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    loadGoogleScript(async () => 'token-2')
    await settle()
    expect(auth.register).toHaveBeenCalledWith(expect.objectContaining({ captchaToken: 'token-2' }))
    expect(text()).toContain('La vérification de sécurité a échoué.')
  })

  it('protects "Forgot your password?" with its own action', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities({ recaptcha: true }))
    vi.mocked(endpoints.requestPasswordReset).mockResolvedValue(undefined)
    await renderAt('/forgot-password?lang=de')
    expect(recaptchaScripts()).toHaveLength(1)
    loadGoogleScript(async () => 'token-3')
    expect(text()).toContain('Diese Website ist durch reCAPTCHA geschützt')
    await act(async () => fill('#forgot-email', 'p@example.org'))
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    await settle()
    expect(window.grecaptcha!.execute).toHaveBeenCalledWith(SITE_KEY, { action: 'forgot_password' })
    expect(endpoints.requestPasswordReset).toHaveBeenCalledWith({ email: 'p@example.org', language: 'de', captchaToken: 'token-3' })
  })

  it('never loads on the other pages', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities({ recaptcha: true, analytics: true }))
    for (const url of ['/privacy', '/terms', '/researcher']) {
      await renderAt(url)
      expect(recaptchaScripts(), url).toHaveLength(0)
      act(() => root?.unmount())
      container?.remove()
    }
  })
})

describe('the privacy notice and the Terms of Use follow the services the server runs', () => {
  it('say "no trackers" and name no Google service when none is on', async () => {
    await renderAt('/privacy')
    expect(text()).toContain('No analytics or tracking tools, and no third-party cookies set by the platform.')
    expect(text()).not.toContain('reCAPTCHA')
    expect(text()).not.toContain('Google Analytics')
    act(() => root?.unmount())
    container?.remove()
    await renderAt('/terms')
    expect(text()).not.toContain('Google')
    expect(text()).toContain('Version of October 2, 2026')
  })

  it('describe reCAPTCHA and Google Analytics where they are on, in the page language', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities({ recaptcha: true, analytics: true }))
    await renderAt('/privacy')
    expect(text()).not.toContain('No analytics or tracking tools, and no third-party cookies')
    expect(text()).toContain('No analytics or tracking tools other than the Google services')
    expect(text()).toContain('use Google reCAPTCHA')
    expect(text()).toContain('Audience measurement, only with your consent')
    expect(text()).toContain('research data is never sent to Google')
    expect(text()).toContain('Google Analytics sets its own cookies')
    expect(container!.querySelectorAll('a[href="https://policies.google.com/privacy"]')).toHaveLength(2)
    act(() => root?.unmount())
    container?.remove()

    await renderAt('/terms?lang=nl')
    expect(text()).toContain('Diensten van Google die dit platform gebruikt')
    expect(text()).toContain('door Google reCAPTCHA beschermd')
    expect(text()).toContain('Onderzoekspagina’s en deelnemers aan onderzoeken worden nooit gemeten.')
    expect(container!.querySelector('a[href="https://policies.google.com/terms"]')?.textContent).toBe('Servicevoorwaarden')
  })

  it('shows only the clause of the service that is on', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities({ analytics: true }))
    await renderAt('/terms')
    expect(text()).toContain('measures the audience of the platform’s public pages and researcher pages with Google Analytics')
    expect(text()).not.toContain('reCAPTCHA')
    act(() => root?.unmount())
    container?.remove()
    await renderAt('/privacy?lang=fr')
    expect(text()).toContain('Mesure d’audience, uniquement avec votre consentement')
    expect(text()).not.toContain('reCAPTCHA')
  })

  it('asks a signed-in account to accept the terms again once a service is on, and accepts that version', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities({ analytics: true }))
    vi.mocked(endpoints.acceptTerms).mockResolvedValue(account(`${TERMS_VERSION}+analytics`))
    await renderAt('/researcher', account(TERMS_VERSION))
    expect(text()).not.toContain('Researcher page')
    await act(async () => container!.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!.click())
    const acceptButton = Array.from(container!.querySelectorAll('button')).find((button) => button.textContent === 'Accept and continue')!
    await act(async () => acceptButton.click())
    await settle()
    expect(endpoints.acceptTerms).toHaveBeenCalledWith(`${TERMS_VERSION}+analytics`)
    act(() => root?.unmount())
    container?.remove()

    // The same account with that version accepted goes straight through.
    await renderAt('/researcher', account(`${TERMS_VERSION}+analytics`))
    expect(text()).toContain('Researcher page')
  })
})
