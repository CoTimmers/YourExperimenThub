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
import { isPermanentOutboxError } from '../lib/experiments/outbox'
import { PARTICIPANT_LANGUAGES } from '../lib/experimentContract'
import { loadParticipantStrings } from '../lib/i18n/participant'
import { loadTermsText, type TermsText } from '../lib/i18n/termsText'
import { TERMS_ERROR_CODES, TERMS_REQUIRED_EVENT, TERMS_VERSION } from '../lib/terms'
import { resetPlatformCapabilitiesForTests } from '../lib/usePlatformCapabilities'
import RegisterPage from './RegisterPage'
import TermsPage from './TermsPage'

vi.mock('../api/endpoints', () => ({
  getPlatformCapabilities: vi.fn(),
  getRegistrationOptions: vi.fn(),
  acceptTerms: vi.fn(),
  getResearchExperimentByCode: vi.fn(),
}))
vi.mock('../lib/experiments/outbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/experiments/outbox')>()),
  resumeParticipantOutbox: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const NO_OPERATOR = { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: null, logRetentionDays: null }

function account(accountType: 'participant' | 'researcher', termsVersion: string): User {
  return {
    id: `${accountType}-1`, email: `${accountType}@example.com`, handle: 'h', displayName: 'D', description: '', avatarColor: '#000',
    accountType, createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion, termsAcceptedAt: null,
  }
}

const auth = { updateUser: vi.fn(), logout: vi.fn(async () => true), register: vi.fn(), refreshUser: vi.fn(async () => undefined) }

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

async function renderAt(url: string, user: User | null) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={authValue(user)}>
        <MemoryRouter initialEntries={[url]}>
          <TermsGate>
            <Routes>
              <Route path="/terms" element={<TermsPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/account" element={<div>Account page</div>} />
              <Route path="/forgot-password" element={<div>Forgot password page</div>} />
              <Route path="/reset-password" element={<div>Reset password page</div>} />
              <Route path="/verify-email" element={<div>Verify email page</div>} />
              <Route path="*" element={<div>Study page</div>} />
            </Routes>
          </TermsGate>
        </MemoryRouter>
      </AuthContext.Provider>,
    )
  })
  await settle()
}

const text = () => container?.textContent ?? ''
function button(label: string): HTMLButtonElement {
  const found = Array.from(container!.querySelectorAll('button')).find((node) => node.textContent === label)
  if (!found) throw new Error(`no button "${label}" in: ${text()}`)
  return found
}

beforeAll(async () => {
  await Promise.all((['fr', 'nl', 'de'] as const).flatMap((language) => [loadParticipantStrings(language), loadTermsText(language)]))
})

beforeEach(() => {
  vi.resetAllMocks()
  auth.logout.mockImplementation(async () => true)
  resetPlatformCapabilitiesForTests()
  vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({
    videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: NO_OPERATOR,
    recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' },
  })
  vi.mocked(endpoints.getRegistrationOptions).mockResolvedValue({ researcherSignup: 'open' })
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('the Terms of Use page', () => {
  it('speaks the language of the link and names the operator, the law and the courts the server configured', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({
      videoUploads: false, accountEmails: true, emailVerificationRequired: true,
      privacy: { ...NO_OPERATOR, operatorName: 'Université Exemple', contactEmail: 'legal@example.org' },
      recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: 'Belgique', jurisdiction: 'les tribunaux de Bruxelles' },
    })
    await renderAt('/terms?lang=fr', null)
    expect(container!.querySelector('h1')?.textContent).toBe('Conditions d’utilisation')
    expect(text()).toContain('Université Exemple')
    expect(container!.querySelector('a[href="mailto:legal@example.org"]')).not.toBeNull()
    expect(text()).toContain('Belgique')
    expect(text()).toContain('les tribunaux de Bruxelles')
    // Researchers are the controllers; the operator processes on their behalf (Article 28).
    expect(text()).toContain('responsable du traitement')
    expect(text()).toContain('article 28 du RGPD')
    // The version in force, as a date of the page's language.
    expect(text()).toContain('Version du 2 octobre 2026')
  })

  it('uses the generic law and courts wording when the operator configured none', async () => {
    await renderAt('/terms', null)
    const { en } = await import('../lib/i18n/terms/en')
    expect(text()).toContain(en.law.defaultLaw)
    expect(text()).toContain(en.law.defaultCourts)
    expect(text()).toContain(en.law.consumers)
    expect(text()).toContain(en.operator.missing)
  })
})

describe('Terms of Use translations', () => {
  function strings(value: unknown): string[] {
    if (typeof value === 'string') return [value]
    if (Array.isArray(value)) return value.flatMap(strings)
    if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
    return []
  }

  it('have the same sections and lists in every language, really translated, French typography respected', async () => {
    const texts = await Promise.all(PARTICIPANT_LANGUAGES.map((language) => loadTermsText(language)))
    const shape = (terms: TermsText) => terms.sections.map((section) => [
      'paragraphs' in section ? section.paragraphs?.length ?? 0 : 0,
      'items' in section ? section.items?.length ?? 0 : 0,
      'after' in section ? section.after?.length ?? 0 : 0,
    ])
    const [english, ...others] = texts
    const englishTexts = new Set(strings(english))
    for (const [index, terms] of others.entries()) {
      const language = PARTICIPANT_LANGUAGES[index + 1]
      expect(shape(terms), language).toEqual(shape(english!))
      const all = strings(terms)
      for (const entry of all) expect(entry.trim(), language).not.toBe('')
      // Only words that are the same in both languages (e.g. "Contact") may match.
      expect(all.filter((entry) => englishTexts.has(entry)).length, language).toBeLessThanOrEqual(3)
      expect(all.filter((entry) => entry.includes('{version}')), language).toHaveLength(1)
    }
    for (const entry of strings(texts[1])) {
      expect(entry).not.toMatch(/ [?!:;»]/)
      expect(entry).not.toMatch(/« /)
      expect(entry).not.toMatch(/'/)
    }
  })
})

describe('accepting the Terms of Use', () => {
  it('registration requires the box for both account types and sends the version shown', async () => {
    await renderAt('/register?role=researcher', null)
    const boxes = () => Array.from(container!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
    expect(container!.querySelector('a[href="/terms"]')?.textContent).toBe('Terms of Use')
    const fill = (selector: string, value: string) => {
      const input = container!.querySelector<HTMLInputElement>(selector)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await act(async () => {
      fill('#reg-email', 'r@example.org')
      fill('#reg-handle', 'lab_r')
      fill('#reg-name', 'Lab R')
      fill('#reg-password', 'password-123')
    })
    // Privacy box only: the terms are missing.
    await act(async () => boxes()[0]!.click())
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    expect(text()).toContain('Please accept the Terms of Use.')
    expect(auth.register).not.toHaveBeenCalled()

    auth.register.mockRejectedValueOnce(new ApiError(409, TERMS_ERROR_CODES.changed, 'changed'))
    await act(async () => boxes()[1]!.click())
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    await settle()
    expect(auth.register).toHaveBeenCalledWith(expect.objectContaining({ accountType: 'researcher', termsVersion: TERMS_VERSION, privacyNoticeAcknowledged: true }))
    expect(text()).toContain('The Terms of Use have just changed. Reload this page')
  })

  it('replaces the page with the acceptance until the account accepts the version in force', async () => {
    const user = account('researcher', '2000-01-01')
    vi.mocked(endpoints.acceptTerms).mockResolvedValue(account('researcher', TERMS_VERSION))
    await renderAt('/researcher', user)
    expect(text()).not.toContain('Study page')
    const dialog = container!.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.querySelector('a[href="/terms"]')?.getAttribute('target')).toBe('_blank')
    expect(button('Accept and continue').disabled).toBe(true)
    // Signing out instead is always possible.
    await act(async () => button('Sign out').click())
    expect(auth.logout).toHaveBeenCalled()
    await act(async () => container!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    await act(async () => button('Accept and continue').click())
    await settle()
    expect(endpoints.acceptTerms).toHaveBeenCalledWith(TERMS_VERSION)
    expect(auth.updateUser).toHaveBeenCalledWith(expect.objectContaining({ termsVersion: TERMS_VERSION }))
  })

  it('keeps the account settings (download, deletion) and the texts open, the acceptance above them', async () => {
    await renderAt('/account', account('participant', ''))
    expect(text()).toContain('Account page')
    expect(container!.querySelector('[role="dialog"]')).toBeNull()
    expect(container!.querySelector('[role="region"]')?.textContent).toContain('Accept and continue')
  })

  it('keeps the pages of the emailed links usable for a signed-in account with stale terms (REVIEW-D nit)', async () => {
    for (const [url, page, accept] of [
      ['/reset-password?lang=fr', 'Reset password page', 'Accepter et continuer'],
      ['/verify-email', 'Verify email page', 'Accept and continue'],
      ['/forgot-password', 'Forgot password page', 'Accept and continue'],
    ] as const) {
      await renderAt(url, account('participant', '2000-01-01'))
      expect(text(), url).toContain(page)
      expect(container!.querySelector('[role="dialog"]'), url).toBeNull()
      expect(container!.querySelector('[role="region"]')?.textContent, url).toContain(accept)
      act(() => root?.unmount())
      container?.remove()
    }
  })

  it('asks a participant inside a study in the study language', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue({ experiment: { participantLanguage: 'de' } } as never)
    await renderAt('/experiment/STUDY-1?PROLIFIC_PID=abc', account('participant', '2000-01-01'))
    expect(endpoints.getResearchExperimentByCode).toHaveBeenCalledWith('STUDY-1', expect.anything())
    const dialog = container!.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('lang')).toBe('de')
    expect(dialog.textContent).toContain('Akzeptieren und fortfahren')
    expect(dialog.querySelector('a[href="/terms?lang=de"]')).not.toBeNull()
  })

  it('says to reload when the acceptance names an older version, or when the server refused a request of this page', async () => {
    vi.mocked(endpoints.acceptTerms).mockRejectedValue(new ApiError(409, TERMS_ERROR_CODES.changed, 'changed'))
    await renderAt('/researcher', account('researcher', ''))
    await act(async () => container!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    await act(async () => button('Accept and continue').click())
    await settle()
    expect(text()).toContain('The Terms of Use have just changed. Reload this page')
    expect(button('Reload the page')).toBeTruthy()
    act(() => root?.unmount())
    container?.remove()

    // This build's version is accepted, but the API refused a request: when the
    // server's terms are this page's (a request that raced the acceptance), nothing changes…
    await renderAt('/researcher', account('researcher', TERMS_VERSION))
    expect(text()).toContain('Study page')
    await act(async () => window.dispatchEvent(new Event(TERMS_REQUIRED_EVENT)))
    await settle()
    expect(text()).toContain('Study page')
    // (the account's acceptance is re-read instead)
    expect(auth.refreshUser).toHaveBeenCalled()
    // …when they are newer, the page must be reloaded to show them.
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({
      videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: NO_OPERATOR,
      recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: '2099-01-01', governingLaw: '', jurisdiction: '' },
    })
    await act(async () => window.dispatchEvent(new Event(TERMS_REQUIRED_EVENT)))
    await settle()
    expect(text()).not.toContain('Study page')
    expect(text()).toContain('Reload the page to read the new version')
  })

  it('keeps study answers the API refused for the terms in the outbox (sent once accepted)', () => {
    expect(isPermanentOutboxError(new ApiError(403, TERMS_ERROR_CODES.notAccepted, 'accept'))).toBe(false)
    expect(isPermanentOutboxError(new ApiError(403, 'FORBIDDEN', 'no'))).toBe(true)
  })
})
