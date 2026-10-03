// @vitest-environment jsdom
import { StrictMode, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import EmailVerificationBanner from '../components/EmailVerificationBanner'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import { ACCOUNT_TOKEN_LENGTH, AUTH_ERROR_CODES, accountLinkToken } from '../lib/accountLinks'
import { loadParticipantStrings } from '../lib/i18n/participant'
import type { PlatformCapabilities } from '../lib/platformCapabilities'
import { resetPlatformCapabilitiesForTests } from '../lib/usePlatformCapabilities'
import AccountSettingsPage from './AccountSettingsPage'
import ForgotPasswordPage from './ForgotPasswordPage'
import LoginPage from './LoginPage'
import ResetPasswordPage from './ResetPasswordPage'
import VerifyEmailPage from './VerifyEmailPage'
import { TERMS_VERSION } from '../lib/terms.ts'

// Password reset and email confirmation in the web app (API-CONTRACT.md
// "Auth"): the token is read from the URL fragment and removed from the
// address bar, the pages speak the link's language, the sign-in page offers
// "Forgot your password?" only where the server can email the link, and a
// researcher with an unconfirmed address sees what is blocked and can ask
// for a new link.

vi.mock('../api/endpoints', () => ({
  getPlatformCapabilities: vi.fn(),
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  checkAccountLink: vi.fn(),
  verifyEmail: vi.fn(),
  sendEmailVerification: vi.fn(),
  logout: vi.fn(),
  getAccountDeletionPreview: vi.fn(),
  updateAccount: vi.fn(),
  downloadPersonalData: vi.fn(),
  deleteAccount: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const TOKEN = 'A'.repeat(20) + 'b_-'.repeat(7) + 'xy'
const NO_OPERATOR = { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: null, logRetentionDays: null }
const CAPABILITIES: PlatformCapabilities = { videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: NO_OPERATOR, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } }

function account(accountType: 'participant' | 'researcher', overrides: Partial<User> = {}): User {
  return {
    id: `${accountType}-1`, email: `${accountType}@example.com`, handle: 'h', displayName: 'D', description: '', avatarColor: '#000',
    accountType, createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: false, termsVersion: TERMS_VERSION, termsAcceptedAt: null, ...overrides,
  }
}

const refreshUser = vi.fn(async () => undefined)
function authValue(user: User | null): AuthContextValue {
  return {
    user,
    accountProfile: user ? { accountType: user.accountType } : null,
    ready: true,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    refreshUser,
    updateUser: vi.fn(),
    forgetDeletedAccount: vi.fn(),
  }
}

let lastLocation = ''
let navigateTo: ((to: string) => void) | null = null
function LocationProbe() {
  const location = useLocation()
  const navigate = useNavigate()
  lastLocation = `${location.pathname}${location.search}${location.hash}`
  navigateTo = (to) => void navigate(to)
  return null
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

async function renderAt(url: string, user: User | null = null, strict = false) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const tree = (
    <AuthContext.Provider value={authValue(user)}>
      <MemoryRouter initialEntries={[url]}>
        <LocationProbe />
        <EmailVerificationBanner />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/account" element={<AccountSettingsPage />} />
          <Route path="/researcher" element={<div>Dashboard</div>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  )
  await act(async () => {
    root!.render(strict ? <StrictMode>{tree}</StrictMode> : tree)
  })
  await settle()
}

const text = () => container?.textContent ?? ''
function button(label: string): HTMLButtonElement {
  const found = Array.from(container!.querySelectorAll('button')).find((node) => node.textContent === label)
  if (!found) throw new Error(`no button "${label}" in: ${text()}`)
  return found
}
function link(label: string): HTMLAnchorElement {
  const found = Array.from(container!.querySelectorAll('a')).find((node) => node.textContent === label)
  if (!found) throw new Error(`no link "${label}" in: ${text()}`)
  return found
}
function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
async function submit() {
  await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  await settle()
}

// fr/nl/de are lazy chunks: loaded up front so a cold first import cannot race the assertions.
beforeAll(async () => {
  await Promise.all((['fr', 'nl', 'de'] as const).map((language) => loadParticipantStrings(language)))
})

beforeEach(() => {
  vi.resetAllMocks()
  resetPlatformCapabilitiesForTests()
  refreshUser.mockImplementation(async () => undefined)
  vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(CAPABILITIES)
  // A reset link works unless a test says otherwise.
  vi.mocked(endpoints.checkAccountLink).mockResolvedValue(undefined)
  vi.mocked(endpoints.getAccountDeletionPreview).mockResolvedValue({
    accountType: 'participant',
    participation: { studies: 0, interactions: 0, questionnaireResponses: 0 },
    platform: { comments: 0, commentLikes: 0, reactions: 0, subscriptions: 0, watchHistory: 0, videos: 0, videoBytes: 0 },
    invitations: 0,
    research: null,
  })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  container?.remove()
  container = null
})

describe('the link token', () => {
  it('is read from the fragment only when it has the server\'s shape', () => {
    expect(TOKEN).toHaveLength(ACCOUNT_TOKEN_LENGTH)
    expect(accountLinkToken(`#${TOKEN}`)).toBe(TOKEN)
    expect(accountLinkToken(TOKEN)).toBe(TOKEN)
    expect(accountLinkToken(`#${TOKEN}x`)).toBeNull()
    expect(accountLinkToken(`#${TOKEN.slice(1)}!`)).toBeNull()
    expect(accountLinkToken('')).toBeNull()
    expect(accountLinkToken(undefined)).toBeNull()
  })
})

describe('forgot password', () => {
  it('is offered on the sign-in page, in the link\'s language, only where the server can email the link', async () => {
    await renderAt('/login?lang=fr')
    expect(link('Mot de passe oublié ?').getAttribute('href')).toBe('/forgot-password?lang=fr')
    await act(async () => root!.unmount())
    container!.remove()

    resetPlatformCapabilitiesForTests()
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({ ...CAPABILITIES, accountEmails: false })
    await renderAt('/login')
    expect(text()).not.toContain('Forgot your password?')
  })

  it('asks for the link and says the same thing whatever the address', async () => {
    vi.mocked(endpoints.requestPasswordReset).mockResolvedValue(undefined)
    await renderAt('/forgot-password')
    const input = container!.querySelector<HTMLInputElement>('#forgot-email')!
    await act(async () => setInput(input, 'not an address'))
    await submit()
    expect(text()).toContain('Enter a valid email address.')
    expect(endpoints.requestPasswordReset).not.toHaveBeenCalled()

    await act(async () => setInput(input, ' someone@example.org '))
    await submit()
    expect(endpoints.requestPasswordReset).toHaveBeenCalledWith({ email: 'someone@example.org' })
    expect(text()).toContain('If an account exists for someone@example.org, a link to choose a new password is on its way.')
    expect(link('Back to sign in').getAttribute('href')).toBe('/login')
  })

  it('sends the page language with the request and explains a server without email', async () => {
    vi.mocked(endpoints.requestPasswordReset).mockRejectedValue(
      new ApiError(503, AUTH_ERROR_CODES.emailDeliveryUnavailable, 'This server cannot send email'),
    )
    await renderAt('/forgot-password?lang=de')
    expect(text()).toContain('Passwort zurücksetzen')
    await act(async () => setInput(container!.querySelector<HTMLInputElement>('#forgot-email')!, 'jemand@example.org'))
    await submit()
    expect(endpoints.requestPasswordReset).toHaveBeenCalledWith({ email: 'jemand@example.org', language: 'de' })
    expect(text()).toContain('Dieser Server kann keine E-Mails senden')
  })

  it('shows no form where the server cannot send email', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({ ...CAPABILITIES, accountEmails: false })
    await renderAt('/forgot-password?lang=nl')
    expect(container!.querySelector('form')).toBeNull()
    expect(text()).toContain('Deze server kan geen e-mails versturen')
  })
})

describe('reset password', () => {
  it('takes the token out of the address bar and sets the new password', async () => {
    vi.mocked(endpoints.resetPassword).mockResolvedValue(undefined)
    await renderAt(`/reset-password?lang=fr#${TOKEN}`)
    expect(lastLocation).toBe('/reset-password?lang=fr')
    // Checked once on opening, without being used.
    expect(endpoints.checkAccountLink).toHaveBeenCalledTimes(1)
    expect(endpoints.checkAccountLink).toHaveBeenCalledWith({ token: TOKEN, purpose: 'password_reset' })
    expect(text()).toContain('Choisir un nouveau mot de passe')
    expect(text()).toContain('Votre nouveau mot de passe remplace l’ancien')
    const input = container!.querySelector<HTMLInputElement>('#reset-password')!
    await act(async () => setInput(input, 'short'))
    await submit()
    expect(text()).toContain('Votre mot de passe doit comporter au moins 8 caractères.')
    expect(endpoints.resetPassword).not.toHaveBeenCalled()

    await act(async () => setInput(input, 'a-long-new-password'))
    await submit()
    // The link's language: the "your password was changed" email is written in it.
    expect(endpoints.resetPassword).toHaveBeenCalledWith({ token: TOKEN, password: 'a-long-new-password', language: 'fr' })
    expect(text()).toContain('Votre mot de passe a été modifié.')
    expect(link('Se connecter').getAttribute('href')).toBe('/login?lang=fr')
    // Nobody was signed in here: nothing to end.
    expect(endpoints.logout).not.toHaveBeenCalled()
  })

  it('starts over when a second link is opened in the same tab (a fragment-only navigation)', async () => {
    vi.mocked(endpoints.resetPassword).mockResolvedValue(undefined)
    await renderAt(`/reset-password#${TOKEN}`)
    await act(async () => setInput(container!.querySelector<HTMLInputElement>('#reset-password')!, 'a-long-new-password'))
    await submit()
    expect(text()).toContain('Your password has been changed.')
    const second = 'B'.repeat(ACCOUNT_TOKEN_LENGTH)
    await act(async () => navigateTo!(`/reset-password#${second}`))
    await settle()
    expect(lastLocation).toBe('/reset-password')
    expect(endpoints.checkAccountLink).toHaveBeenLastCalledWith({ token: second, purpose: 'password_reset' })
    await act(async () => setInput(container!.querySelector<HTMLInputElement>('#reset-password')!, 'another-long-password'))
    await submit()
    expect(endpoints.resetPassword).toHaveBeenLastCalledWith({ token: second, password: 'another-long-password' })
  })

  it('ends the session of this tab after a reset (the server ended every session)', async () => {
    vi.mocked(endpoints.resetPassword).mockResolvedValue(undefined)
    vi.mocked(endpoints.logout).mockResolvedValue(undefined)
    await renderAt(`/reset-password#${TOKEN}`, account('participant', { emailVerified: true }))
    await act(async () => setInput(container!.querySelector<HTMLInputElement>('#reset-password')!, 'a-long-new-password'))
    await submit()
    expect(endpoints.logout).toHaveBeenCalledTimes(1)
    expect(text()).toContain('Your password has been changed.')
  })

  it('checks the link on opening: an expired, used or replaced one offers a new link instead of the form', async () => {
    vi.mocked(endpoints.checkAccountLink).mockRejectedValue(new ApiError(400, AUTH_ERROR_CODES.invalidToken, 'invalid'))
    await renderAt(`/reset-password?lang=fr#${TOKEN}`)
    expect(endpoints.checkAccountLink).toHaveBeenCalledWith({ token: TOKEN, purpose: 'password_reset' })
    expect(text()).toContain('Ce lien a expiré ou a déjà été utilisé.')
    expect(link('Obtenir un nouveau lien').getAttribute('href')).toBe('/forgot-password?lang=fr')
    expect(container!.querySelector('form')).toBeNull()
    expect(endpoints.resetPassword).not.toHaveBeenCalled()
  })

  it('shows a neutral loading state while the link is checked', async () => {
    let answer: () => void = () => undefined
    vi.mocked(endpoints.checkAccountLink).mockReturnValue(new Promise<void>((resolve) => { answer = resolve }))
    await renderAt(`/reset-password?lang=de#${TOKEN}`)
    expect(text()).toContain('Ihr Link wird geprüft…')
    expect(container!.querySelector('form')).toBeNull()
    expect(text()).not.toContain('Dieser Link ist abgelaufen')
    await act(async () => answer())
    await settle()
    expect(text()).not.toContain('Ihr Link wird geprüft…')
    expect(container!.querySelector('#reset-password')).not.toBeNull()
  })

  it('shows the form when the check fails for another reason; the submit still catches a link that stopped working', async () => {
    vi.mocked(endpoints.checkAccountLink).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    vi.mocked(endpoints.resetPassword).mockRejectedValue(new ApiError(400, AUTH_ERROR_CODES.invalidToken, 'invalid'))
    await renderAt(`/reset-password?lang=nl#${TOKEN}`)
    await act(async () => setInput(container!.querySelector<HTMLInputElement>('#reset-password')!, 'a-long-new-password'))
    await submit()
    expect(text()).toContain('Deze link is verlopen of al gebruikt.')
    expect(link('Een nieuwe link aanvragen').getAttribute('href')).toBe('/forgot-password?lang=nl')
    await act(async () => root!.unmount())
    container!.remove()

    vi.mocked(endpoints.checkAccountLink).mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'Too many', 60))
    await renderAt(`/reset-password#${TOKEN}`)
    expect(container!.querySelector('#reset-password')).not.toBeNull()
  })

  it('offers a new link for a link without a token, without asking the server', async () => {
    await renderAt('/reset-password')
    expect(text()).toContain('This link has expired or was already used.')
    expect(link('Get a new link').getAttribute('href')).toBe('/forgot-password')
    expect(container!.querySelector('form')).toBeNull()
    expect(endpoints.checkAccountLink).not.toHaveBeenCalled()
  })
})

describe('email confirmation link', () => {
  it('confirms once (even when React runs the effect twice) and reloads the signed-in account', async () => {
    vi.mocked(endpoints.verifyEmail).mockResolvedValue(undefined)
    await renderAt(`/verify-email?lang=nl#${TOKEN}`, account('researcher'), true)
    expect(lastLocation).toBe('/verify-email?lang=nl')
    expect(endpoints.verifyEmail).toHaveBeenCalledTimes(1)
    expect(endpoints.verifyEmail).toHaveBeenCalledWith(TOKEN)
    expect(text()).toContain('Bedankt, uw e-mailadres is bevestigd.')
    expect(refreshUser).toHaveBeenCalled()
    expect(link('Doorgaan').getAttribute('href')).toBe('/researcher?lang=nl')
  })

  it('works without a session, and points to the account settings for a new link', async () => {
    vi.mocked(endpoints.verifyEmail).mockRejectedValueOnce(new ApiError(400, AUTH_ERROR_CODES.invalidToken, 'invalid'))
    await renderAt(`/verify-email#${TOKEN}`)
    expect(text()).toContain('This link is invalid or has expired.')
    expect(link('Open your account settings').getAttribute('href')).toBe('/account')
    await act(async () => root!.unmount())
    container!.remove()

    vi.mocked(endpoints.verifyEmail).mockResolvedValue(undefined)
    await renderAt(`/verify-email#${TOKEN}`)
    expect(text()).toContain('Thank you, your email address is confirmed.')
    expect(link('Continue').getAttribute('href')).toBe('/login')
  })
})

describe('a researcher\'s unconfirmed address', () => {
  it('says what is blocked and sends a new link', async () => {
    vi.mocked(endpoints.sendEmailVerification).mockResolvedValue(undefined)
    await renderAt('/researcher', account('researcher'))
    expect(text()).toContain('Confirm your email address.')
    expect(text()).toContain('cannot create or publish studies, send invitations, upload videos or build Python environments')
    await act(async () => button('Send a new link').click())
    await settle()
    expect(endpoints.sendEmailVerification).toHaveBeenCalledTimes(1)
    expect(text()).toContain('A new link is on its way to researcher@example.com')
  })

  it('reports too many links, and a server that cannot send email', async () => {
    vi.mocked(endpoints.sendEmailVerification).mockRejectedValue(new ApiError(429, 'RATE_LIMITED', 'Too many', 600))
    await renderAt('/researcher', account('researcher'))
    await act(async () => button('Send a new link').click())
    await settle()
    expect(text()).toContain('Several links were sent recently.')
    await act(async () => root!.unmount())
    container!.remove()

    resetPlatformCapabilitiesForTests()
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({ ...CAPABILITIES, accountEmails: false })
    await renderAt('/researcher', account('researcher'))
    expect(text()).toContain('This server cannot send emails: ask its operator to confirm your address.')
    expect(container!.querySelectorAll('button')).toHaveLength(0)
  })

  it('is not shown to a confirmed researcher, a participant, or where the server does not require it', async () => {
    await renderAt('/researcher', account('researcher', { emailVerified: true }))
    expect(text()).not.toContain('Confirm your email address')
    await act(async () => root!.unmount())
    container!.remove()

    await renderAt('/researcher', account('participant'))
    expect(text()).not.toContain('Confirm your email address')
    await act(async () => root!.unmount())
    container!.remove()

    resetPlatformCapabilitiesForTests()
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({ ...CAPABILITIES, emailVerificationRequired: false })
    await renderAt('/researcher', account('researcher'))
    expect(text()).not.toContain('Confirm your email address')
  })
})

describe('account settings', () => {
  it('offers a participant a new confirmation link in the link\'s language', async () => {
    vi.mocked(endpoints.sendEmailVerification).mockResolvedValue(undefined)
    await renderAt('/account?lang=fr', account('participant'))
    expect(text()).toContain('Votre adresse e-mail n’est pas encore confirmée')
    // Participants are never blocked: no researcher sentence.
    expect(text()).not.toContain('Until then')
    await act(async () => button('Envoyer un nouveau lien de confirmation').click())
    await settle()
    expect(endpoints.sendEmailVerification).toHaveBeenCalledWith({ language: 'fr' })
    expect(text()).toContain('Un lien de confirmation est en route vers participant@example.com.')
  })

  it('says when the address is confirmed', async () => {
    await renderAt('/account', account('participant', { emailVerified: true }))
    expect(text()).toContain('Your email address is confirmed.')
    expect(text()).not.toContain('Send a new confirmation link')
  })
})
