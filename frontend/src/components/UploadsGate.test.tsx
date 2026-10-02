// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import { normalizePlatformCapabilities, UPLOADS_DISABLED_CODE } from '../lib/platformCapabilities'
import { uploadErrorMessage } from '../lib/uploadErrors'
import { loadPlatformCapabilities, resetPlatformCapabilitiesForTests } from '../lib/usePlatformCapabilities'
import StudioPage from '../pages/StudioPage'
import Navbar from './Navbar'
import UploadsGate from './UploadsGate'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/endpoints', () => ({
  getPlatformCapabilities: vi.fn(),
  getMine: vi.fn(),
  getVideo: vi.fn(),
  updateVideo: vi.fn(),
  deleteVideo: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const capabilities = vi.mocked(endpoints.getPlatformCapabilities)
const NO_TERMS = { version: '', governingLaw: '', jurisdiction: '' }
const NO_OPERATOR = { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: null, logRetentionDays: null }

const researcher: User = {
  id: 'r1', email: 'r@example.com', handle: 'lab', displayName: 'Lab', description: '', avatarColor: '#000', accountType: 'researcher', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null,
}

function auth(user: User | null): AuthContextValue {
  return {
    user,
    accountProfile: user ? { accountType: user.accountType } : null,
    ready: true,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    refreshUser: vi.fn(),
    updateUser: vi.fn(),
    forgetDeletedAccount: vi.fn(),
  }
}

let root: Root | null = null
let container: HTMLDivElement

async function mount(element: React.ReactNode, user: User | null = null, entry = '/upload') {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={auth(user)}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="*" element={element} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    )
  })
  // The capability request settles.
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  resetPlatformCapabilitiesForTests()
  capabilities.mockReset()
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  container?.remove()
})

describe('video uploads switch (GET /capabilities)', () => {
  it('reads only an explicit true as "uploads enabled"', () => {
    expect(normalizePlatformCapabilities({ videoUploads: true })).toEqual({ videoUploads: true, accountEmails: false, emailVerificationRequired: true, privacy: NO_OPERATOR, recaptchaSiteKey: '', gaMeasurementId: '', terms: NO_TERMS })
    expect(normalizePlatformCapabilities({ videoUploads: 'true' })).toEqual({ videoUploads: false, accountEmails: false, emailVerificationRequired: true, privacy: NO_OPERATOR, recaptchaSiteKey: '', gaMeasurementId: '', terms: NO_TERMS })
    expect(normalizePlatformCapabilities(null)).toEqual({ videoUploads: false, accountEmails: false, emailVerificationRequired: true, privacy: NO_OPERATOR, recaptchaSiteKey: '', gaMeasurementId: '', terms: NO_TERMS })
  })

  it('reads the optional Google services only in the shapes the server validates (anything else: off)', () => {
    const site = 'test-recaptcha-site-key-000000000000'
    expect(normalizePlatformCapabilities({ recaptchaSiteKey: site, gaMeasurementId: 'G-AB12CD34EF' })).toMatchObject({ recaptchaSiteKey: site, gaMeasurementId: 'G-AB12CD34EF' })
    for (const [recaptchaSiteKey, gaMeasurementId] of [['short', 'UA-1234-1'], ['"><script>', 'G-x'], [42, true]]) {
      expect(normalizePlatformCapabilities({ recaptchaSiteKey, gaMeasurementId })).toMatchObject({ recaptchaSiteKey: '', gaMeasurementId: '' })
    }
  })

  it('reads the account email switches: only an exact true sends links, only an exact false lifts the requirement', () => {
    expect(normalizePlatformCapabilities({ accountEmails: true, emailVerificationRequired: false })).toMatchObject({ accountEmails: true, emailVerificationRequired: false })
    expect(normalizePlatformCapabilities({ accountEmails: 'true', emailVerificationRequired: 'false' })).toMatchObject({ accountEmails: false, emailVerificationRequired: true })
  })

  it('reads the privacy notice operator field by field, linking only a web page', () => {
    const operator = { operatorName: 'Example University', contactEmail: 'privacy@example.org', policyUrl: 'https://example.org/privacy', backupRetentionDays: 35, logRetentionDays: 14 }
    expect(normalizePlatformCapabilities({ videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: operator })).toEqual({ videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: operator, recaptchaSiteKey: '', gaMeasurementId: '', terms: NO_TERMS })
    // The Terms of Use settings: text fields, anything else reads as unset.
    expect(normalizePlatformCapabilities({ recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: '2026-10-01', governingLaw: 'Belgium', jurisdiction: 42 } }).terms)
      .toEqual({ version: '2026-10-01', governingLaw: 'Belgium', jurisdiction: '' })
    expect(normalizePlatformCapabilities({ privacy: { ...operator, policyUrl: 'javascript:alert(1)' } }).privacy.policyUrl).toBe('')
    expect(normalizePlatformCapabilities({ privacy: { operatorName: 42 } }).privacy).toEqual(NO_OPERATOR)
    // The backup retention is a whole number of days in the server's range, else unknown.
    // So is the log retention (null: the operator states none).
    for (const days of ['30', 0, 2.5, 3651, null]) {
      expect(normalizePlatformCapabilities({ privacy: { ...operator, backupRetentionDays: days } }).privacy.backupRetentionDays, String(days)).toBeNull()
      expect(normalizePlatformCapabilities({ privacy: { ...operator, logRetentionDays: days } }).privacy.logRetentionDays, String(days)).toBeNull()
    }
  })

  it('asks the server once per page load and retries after a failure', async () => {
    capabilities.mockRejectedValueOnce(new ApiError(0, 'NETWORK', 'offline')).mockResolvedValue({ videoUploads: true, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
    await expect(loadPlatformCapabilities()).rejects.toThrow('offline')
    expect(await loadPlatformCapabilities()).toEqual({ videoUploads: true, accountEmails: true, emailVerificationRequired: true, privacy: { ...NO_OPERATOR, backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
    expect(await loadPlatformCapabilities()).toEqual({ videoUploads: true, accountEmails: true, emailVerificationRequired: true, privacy: { ...NO_OPERATOR, backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
    expect(capabilities).toHaveBeenCalledTimes(2)
  })

  it('shows a clear page instead of the upload form on a server without uploads, before any sign-in', async () => {
    capabilities.mockResolvedValue({ videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
    await mount(<UploadsGate><div>UPLOAD-FORM</div></UploadsGate>)
    expect(container.textContent).toContain('Uploads are disabled on this server')
    expect(container.textContent).toContain('Videos already on the platform can still be watched')
    expect(container.textContent).not.toContain('UPLOAD-FORM')
  })

  it('opens the page where uploads are enabled, and lets the server decide when the switch cannot be read', async () => {
    capabilities.mockResolvedValue({ videoUploads: true, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
    await mount(<UploadsGate><div>UPLOAD-FORM</div></UploadsGate>)
    expect(container.textContent).toContain('UPLOAD-FORM')
    await act(async () => root!.unmount())
    container.remove()

    resetPlatformCapabilitiesForTests()
    capabilities.mockRejectedValue(new ApiError(0, 'NETWORK', 'offline'))
    await mount(<UploadsGate><div>UPLOAD-FORM</div></UploadsGate>)
    expect(container.textContent).toContain('UPLOAD-FORM')
    // The server's refusal then reads plainly.
    expect(uploadErrorMessage(new ApiError(403, UPLOADS_DISABLED_CODE, 'Video uploads are disabled on this server')))
      .toContain('Video uploads are disabled on this server')
    expect(uploadErrorMessage(new ApiError(403, 'FORBIDDEN', 'Only researcher accounts can upload videos')))
      .toBe('Only researcher accounts can upload videos.')
  })

  it('lists Upload video in the researcher menu only when uploads are enabled; Your videos always', async () => {
    const menuItems = async () => {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]')!.click()
      })
      return Array.from(container.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim())
    }
    capabilities.mockResolvedValue({ videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
    await mount(<Navbar />, researcher, '/researcher')
    // Stored videos stay manageable (edit, make private, delete) with uploads off.
    expect(await menuItems()).toEqual(['Your channel', 'Your videos', 'Researcher dashboard', 'Join experiment', 'Account and privacy', 'Sign out'])
    expect(container.querySelector('a[href="/upload"]')).toBeNull()
    expect(container.querySelector('a[href="/studio"]')).not.toBeNull()
    await act(async () => root!.unmount())
    container.remove()

    resetPlatformCapabilitiesForTests()
    capabilities.mockResolvedValue({ videoUploads: true, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
    await mount(<Navbar />, researcher, '/researcher')
    const items = await menuItems()
    expect(items).toEqual(['Your channel', 'Upload video', 'Your videos', 'Researcher dashboard', 'Join experiment', 'Account and privacy', 'Sign out'])
    expect(container.querySelector('a[href="/upload"]')).not.toBeNull()
    expect(container.querySelector('a[href="/studio"]')).not.toBeNull()
  })

  it('keeps Your videos usable where uploads are disabled: edit and delete, no Upload button', async () => {
    capabilities.mockResolvedValue({ videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
    vi.mocked(endpoints.getMine).mockResolvedValue({
      items: [{
        id: 'v1', title: 'Holiday', thumbnailUrl: null, durationSec: 60, viewCount: 3, publishedAt: '2026-01-01T00:00:00.000Z',
        visibility: 'public', likeCount: 1, dislikeCount: 0, commentCount: 0,
      }],
      nextCursor: null,
    })
    await mount(<StudioPage />, researcher, '/studio')
    await act(async () => {
      await Promise.resolve()
    })
    expect(container.textContent).toContain('Holiday')
    expect(container.querySelector('button[aria-label="Edit Holiday"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Delete Holiday"]')).not.toBeNull()
    expect(container.querySelector('a[href="/upload"]')).toBeNull()
  })
})
