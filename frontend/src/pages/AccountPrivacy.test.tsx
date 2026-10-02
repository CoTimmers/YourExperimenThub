// @vitest-environment jsdom
import { Suspense, act, lazy, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Navigate, Route, RouterProvider, Routes, createMemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import type { AccountDeletionPreview } from '../lib/accountContract'
import { downloadBlob } from '../lib/download'
import { loadParticipantStrings } from '../lib/i18n/participant'
import { loadPrivacyNotice } from '../lib/i18n/privacyNotice'
import { resetPlatformCapabilitiesForTests } from '../lib/usePlatformCapabilities'
import { useAuth as useAuthForTest } from '../context/useAuth'
import AccountDeletedPage from './AccountDeletedPage'
import AccountSettingsPage from './AccountSettingsPage'
import PrivacyPage from './PrivacyPage'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/endpoints', () => ({
  getPlatformCapabilities: vi.fn(),
  updateAccount: vi.fn(),
  downloadPersonalData: vi.fn(),
  getAccountDeletionPreview: vi.fn(),
  deleteAccount: vi.fn(),
}))
vi.mock('../lib/download', () => ({ downloadBlob: vi.fn(), downloadText: vi.fn() }))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const NO_OPERATOR = { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: null, logRetentionDays: null }
const NO_TERMS = { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' }

function account(accountType: 'participant' | 'researcher', overrides: Partial<User> = {}): User {
  return {
    id: `${accountType}-1`, email: `${accountType}@example.com`, handle: 'h', displayName: 'D', description: '', avatarColor: '#000',
    accountType, createdAt: 'x', contactAgain: true, contactAgainUpdatedAt: '2026-09-01T10:00:00.000Z', emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null, ...overrides,
  }
}

const auth = {
  updateUser: vi.fn(),
  forgetDeletedAccount: vi.fn(async () => undefined),
}

function authValue(user: User | null): AuthContextValue {
  return {
    user,
    accountProfile: user ? { accountType: user.accountType } : null,
    ready: true,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    refreshUser: vi.fn(),
    updateUser: auth.updateUser,
    forgetDeletedAccount: auth.forgetDeletedAccount,
  }
}

function preview(overrides: Partial<AccountDeletionPreview> = {}): AccountDeletionPreview {
  return {
    accountType: 'participant',
    participation: { studies: 2, interactions: 14, questionnaireResponses: 3 },
    platform: { comments: 1, commentLikes: 0, reactions: 2, subscriptions: 1, watchHistory: 4, videos: 0, videoBytes: 0 },
    invitations: 0,
    research: null,
    ...overrides,
  }
}

function LocationProbe({ label }: { label: string }) {
  const location = useLocation()
  return <div>{label} {location.pathname}{location.search}</div>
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
          <Routes>
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/account" element={<AccountSettingsPage />} />
            <Route path="/account/deleted" element={<><LocationProbe label="Deleted page" /><AccountDeletedPage /></>} />
          </Routes>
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
function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

// The fr/nl/de texts are lazy chunks: loaded up front so a cold first import
// cannot race the assertions (the lazy path is covered in lib/i18n).
beforeAll(async () => {
  await Promise.all((['fr', 'nl', 'de'] as const).flatMap((language) => [loadParticipantStrings(language), loadPrivacyNotice(language)]))
})

beforeEach(() => {
  vi.resetAllMocks()
  resetPlatformCapabilitiesForTests()
  auth.forgetDeletedAccount.mockImplementation(async () => undefined)
  vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({ videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: NO_OPERATOR, recaptchaSiteKey: '', gaMeasurementId: '', terms: NO_TERMS })
  vi.mocked(endpoints.getAccountDeletionPreview).mockResolvedValue(preview())
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('PrivacyPage', () => {
  it('names the operator and speaks the language of the link, with <html lang>', async () => {
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({
      videoUploads: false,
      accountEmails: true,
      emailVerificationRequired: true,
      privacy: { operatorName: 'Université Exemple', contactEmail: 'dpo@example.org', policyUrl: '', backupRetentionDays: 45, logRetentionDays: 14 },
      recaptchaSiteKey: '', gaMeasurementId: '', terms: NO_TERMS,
    })
    await renderAt('/privacy?lang=fr', null)
    expect(container!.querySelector('h1')?.textContent).toBe('Politique de confidentialité')
    expect(document.documentElement.lang).toBe('fr')
    expect(text()).toContain('Université Exemple')
    // The backup retention the operator configured (PRIVACY_BACKUP_RETENTION_DAYS).
    expect(text()).toContain('pendant au plus 45 jours')
    expect(text()).not.toContain('{backupDays}')
    // And the log retention (PRIVACY_LOG_RETENTION_DAYS).
    expect(text()).toContain('Journaux du serveur\u00a0: au plus 14 jours, puis supprimés automatiquement.')
    expect(text()).not.toContain('{logDays}')
    expect(container!.querySelector('a[href="mailto:dpo@example.org"]')?.textContent).toBe('dpo@example.org')
    expect(text()).toContain('le cookie de connexion (« yeh_refresh »)')
    // The account settings keep the language; the other languages are one click away.
    expect(container!.querySelector('a[href="/account?lang=fr"]')?.textContent).toBe('Ouvrir les paramètres de votre compte')
    expect(Array.from(container!.querySelectorAll('nav a')).map((link) => link.getAttribute('href')))
      .toEqual(['/privacy?lang=en', '/privacy?lang=nl', '/privacy?lang=de'])
  })

  it('says when the operator has not published its identity, and links the operator\'s own policy', async () => {
    await renderAt('/privacy?lang=de', null)
    expect(container!.querySelector('h1')?.textContent).toBe('Datenschutzhinweise')
    expect(text()).toContain('Der Betreiber dieser Installation hat seinen Namen und seine Kontaktadresse noch nicht veröffentlicht.')
    await act(async () => root!.unmount())
    container!.remove()

    resetPlatformCapabilitiesForTests()
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({
      videoUploads: false,
      accountEmails: true,
      emailVerificationRequired: true,
      privacy: { operatorName: '', contactEmail: '', policyUrl: 'https://example.org/privacy', backupRetentionDays: null, logRetentionDays: null },
      recaptchaSiteKey: '', gaMeasurementId: '', terms: NO_TERMS,
    })
    await renderAt('/privacy', null)
    const policy = container!.querySelector<HTMLAnchorElement>('a[href="https://example.org/privacy"]')!
    expect(policy.textContent).toBe('Read the operator’s full privacy policy')
    expect(policy.rel).toContain('noopener')
    // No retention from the server: the backups item names the operator's rules instead of a number.
    const { en } = await import('../lib/i18n/privacy/en')
    expect(text()).toContain(en.backupRetentionUnknown)
    expect(text()).not.toContain('{backupDays}')
    expect(text()).toContain(en.logRetentionUnknown)
    expect(text()).not.toContain('{logDays}')
  })
})

describe('AccountSettingsPage', () => {
  it('withdraws the contact consent on the server and adopts the answer', async () => {
    const updated = account('participant', { contactAgain: false })
    vi.mocked(endpoints.updateAccount).mockResolvedValue(updated)
    await renderAt('/account?lang=nl', account('participant'))
    expect(container!.querySelector('h1')?.textContent).toBe('Uw account')
    const toggle = container!.querySelector<HTMLInputElement>('.account-check input')!
    expect(toggle.checked).toBe(true)
    await act(async () => toggle.click())
    await settle()
    expect(endpoints.updateAccount).toHaveBeenCalledWith({ contactAgain: false })
    expect(auth.updateUser).toHaveBeenCalledWith(updated)
    expect(text()).toContain('Uw keuze is opgeslagen.')
  })

  it('downloads the personal data file', async () => {
    const file = { blob: new Blob(['{}']), filename: 'personal-data-2026-09-30.json' }
    vi.mocked(endpoints.downloadPersonalData).mockResolvedValue(file)
    await renderAt('/account', account('participant'))
    await act(async () => button('Download my data').click())
    await settle()
    expect(downloadBlob).toHaveBeenCalledWith('personal-data-2026-09-30.json', file.blob)
  })

  it('asks a participant to choose, re-checks the password and confirms before deleting', async () => {
    vi.mocked(endpoints.deleteAccount).mockRejectedValueOnce(new ApiError(403, 'INVALID_PASSWORD', 'The password is incorrect'))
    vi.mocked(endpoints.deleteAccount).mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'Too many incorrect passwords'))
    vi.mocked(endpoints.deleteAccount).mockResolvedValue('deleted')
    await renderAt('/account?lang=fr', account('participant'))
    expect(text()).toContain('Vous avez participé à 2 études.')
    const password = container!.querySelector<HTMLInputElement>('input[type="password"]')!
    await act(async () => setInput(password, 'secret-pass'))
    await act(async () => button('Supprimer mon compte').click())
    expect(text()).toContain('Choisissez ce qu’il advient de vos réponses aux études.')
    expect(endpoints.deleteAccount).not.toHaveBeenCalled()

    const anonymize = container!.querySelector<HTMLInputElement>('input[type="radio"][value="anonymize"]')!
    await act(async () => anonymize.click())
    await act(async () => button('Supprimer mon compte').click())
    expect(container!.querySelector('[role="alertdialog"]')?.textContent).toContain('conservées sans lien avec votre compte')
    // A wrong password closes the dialog and says so; nothing is forgotten locally.
    await act(async () => button('Supprimer définitivement').click())
    await settle()
    expect(text()).toContain('Le mot de passe est incorrect.')
    expect(auth.forgetDeletedAccount).not.toHaveBeenCalled()
    // Too many wrong passwords in a row: the server waits before checking again.
    await act(async () => button('Supprimer mon compte').click())
    await act(async () => button('Supprimer définitivement').click())
    await settle()
    expect(text()).toContain('Trop de mots de passe incorrects.')
    expect(auth.forgetDeletedAccount).not.toHaveBeenCalled()

    await act(async () => button('Supprimer mon compte').click())
    await act(async () => button('Supprimer définitivement').click())
    await settle()
    expect(vi.mocked(endpoints.deleteAccount).mock.calls.at(-1)).toEqual([{ password: 'secret-pass', choice: 'anonymize' }])
    expect(auth.forgetDeletedAccount).toHaveBeenCalledTimes(1)
    expect(text()).toContain('Deleted page /account/deleted?lang=fr')
  })

  it('lands on the "deleted" page although the session ends under the signed-in page (data router, sign-in gate)', async () => {
    vi.mocked(endpoints.deleteAccount).mockResolvedValue('deleted')
    // Like the real app: /account sits behind a sign-in gate, and forgetting the deleted account signs out.
    function StatefulAuth({ children }: { children: ReactNode }) {
      const [current, setCurrent] = useState<User | null>(account('participant'))
      const value = useMemo<AuthContextValue>(() => ({
        ...authValue(current),
        forgetDeletedAccount: async () => {
          auth.forgetDeletedAccount()
          setCurrent(null)
        },
      }), [current])
      return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
    }
    function Gate({ children }: { children: ReactNode }) {
      const { user } = useAuthForTest()
      return user ? children : <Navigate to="/login" replace />
    }
    // Lazy like in App.tsx: the navigation to it is a transition that suspends.
    const LazyDeleted = lazy(() => import('./AccountDeletedPage'))
    const router = createMemoryRouter([
      { path: '/account', element: <Gate><AccountSettingsPage /></Gate> },
      { path: '/account/deleted', element: <Suspense fallback={null}><LocationProbe label="Deleted page" /><LazyDeleted /></Suspense> },
      { path: '/login', element: <LocationProbe label="Login page" /> },
    ], { initialEntries: ['/account'] })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root!.render(<StatefulAuth><RouterProvider router={router} /></StatefulAuth>))
    await settle()
    await act(async () => container!.querySelector<HTMLInputElement>('input[type="radio"][value="withdraw"]')!.click())
    await act(async () => setInput(container!.querySelector<HTMLInputElement>('input[type="password"]')!, 'secret-pass'))
    await act(async () => button('Delete my account').click())
    await act(async () => button('Delete permanently').click())
    await settle()
    expect(auth.forgetDeletedAccount).toHaveBeenCalledTimes(1)
    expect(text()).toContain('Deleted page /account/deleted')
    expect(text()).not.toContain('Login page')
  })

  it('shows a researcher what goes with the account and deletes without a choice', async () => {
    vi.mocked(endpoints.getAccountDeletionPreview).mockResolvedValue(preview({
      accountType: 'researcher',
      participation: { studies: 0, interactions: 0, questionnaireResponses: 0 },
      platform: { comments: 0, commentLikes: 0, reactions: 0, subscriptions: 0, watchHistory: 0, videos: 3, videoBytes: 3 * 1024 * 1024 },
      research: {
        studies: 4, publishedStudies: 2, sharedDatasets: 1, participants: 57, interactions: 1200, questionnaireResponses: 90,
        activeSyntheticRuns: 1, environments: 2, publishedAlgorithms: 1,
      },
    }))
    vi.mocked(endpoints.deleteAccount).mockResolvedValue('pending')
    await renderAt('/account', account('researcher', { contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null }))
    expect(container!.querySelector('.account-check')).toBeNull()
    expect(text()).toContain('4 studies (2 published, 1 shared as datasets) with all their data: 57 participants, 1200 interactions, 90 questionnaire answers')
    expect(text()).toContain('1 synthetic run in progress (stopped first)')
    expect(text()).toContain('3 uploaded videos (3.0 MB)')
    expect(container!.querySelector('input[type="radio"]')).toBeNull()
    await act(async () => setInput(container!.querySelector<HTMLInputElement>('input[type="password"]')!, 'secret-pass'))
    await act(async () => button('Delete my account').click())
    await act(async () => button('Delete permanently').click())
    await settle()
    expect(endpoints.deleteAccount).toHaveBeenCalledWith({ password: 'secret-pass' })
    expect(text()).toContain('Deleted page /account/deleted?pending=1')
    expect(text()).toContain('Your account is closed. The rest of your data is removed within the next few minutes.')
  })
})
