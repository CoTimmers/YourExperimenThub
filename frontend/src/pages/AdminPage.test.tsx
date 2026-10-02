// @vitest-environment jsdom
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as admin from '../api/admin'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import AdminGate from '../components/AdminGate'
import Navbar from '../components/Navbar'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import { resetPlatformCapabilitiesForTests } from '../lib/usePlatformCapabilities'
import AdminPage from './AdminPage'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/admin', () => ({
  listAdminUsers: vi.fn(),
  listAdminVideos: vi.fn(),
  listAdminStudies: vi.fn(),
  suspendAdminUser: vi.fn(),
  unsuspendAdminUser: vi.fn(),
  confirmAdminUserEmail: vi.fn(),
  sendAdminPasswordReset: vi.fn(),
  deleteAdminUser: vi.fn(),
  removeAdminVideo: vi.fn(),
  archiveAdminStudy: vi.fn(),
}))
vi.mock('../api/endpoints', () => ({ getPlatformCapabilities: vi.fn() }))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

function account(overrides: Partial<User> = {}): User {
  return {
    id: 'admin-1', email: 'admin@example.org', handle: 'operator', displayName: 'Operator', description: '', avatarColor: '#000',
    accountType: 'researcher', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null, isAdmin: true, ...overrides,
  }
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

function adminUser(overrides: Partial<admin.AdminUser> = {}): admin.AdminUser {
  return {
    id: 'user-2', email: 'person@example.org', handle: 'person', displayName: 'Person', accountType: 'participant', isAdmin: false,
    emailVerified: false, suspendedAt: null, createdAt: '2026-09-30T10:00:00.000Z', studies: 0, videos: 0, ...overrides,
  }
}

let root: Root | null = null
let container: HTMLDivElement

async function settle() {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function mount(element: ReactNode, user: User | null, entry = '/admin') {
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
  await settle()
}

const text = () => document.body.textContent ?? ''

function button(label: string, scope: ParentNode = document.body): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((candidate) => candidate.textContent?.trim() === label)
  if (!found) throw new Error(`no button "${label}" in: ${text()}`)
  return found
}

function row(content: string): HTMLTableRowElement {
  const found = Array.from(container.querySelectorAll('tbody tr')).find((candidate) => candidate.textContent?.includes(content))
  if (!found) throw new Error(`no row with "${content}"`)
  return found as HTMLTableRowElement
}

async function click(element: HTMLElement) {
  await act(async () => element.click())
  await settle()
}

beforeEach(() => {
  vi.resetAllMocks()
  resetPlatformCapabilitiesForTests()
  vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(undefined as never)
  vi.mocked(admin.listAdminUsers).mockResolvedValue({
    items: [adminUser({ id: 'admin-1', email: 'admin@example.org', handle: 'operator', isAdmin: true, emailVerified: true }), adminUser()],
    nextCursor: 'cursor-2',
  })
  vi.mocked(admin.listAdminVideos).mockResolvedValue({ items: [], nextCursor: null })
  vi.mocked(admin.listAdminStudies).mockResolvedValue({ items: [], nextCursor: null })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container.remove()
  root = null
})

describe('who sees the administration', () => {
  it('shows the pages to administrators only; everyone else gets the not-found page', async () => {
    const page = <AdminGate fallback={<p>Page not found</p>}><p>Admin pages</p></AdminGate>
    await mount(page, account())
    expect(text()).toContain('Admin pages')
    await act(async () => root?.unmount())
    container.remove()
    for (const user of [null, account({ isAdmin: false }), account({ isAdmin: undefined, accountType: 'participant' })]) {
      await mount(page, user)
      expect(text()).toContain('Page not found')
      expect(text()).not.toContain('Admin pages')
      await act(async () => root?.unmount())
      container.remove()
    }
    await mount(<p />, null)
  })

  it('lists "Administration" in the account menu of administrators only', async () => {
    for (const [user, shown] of [[account(), true], [account({ isAdmin: false }), false], [account({ accountType: 'participant' }), true]] as const) {
      await mount(<Navbar />, user, '/browse')
      await click(container.querySelector<HTMLButtonElement>('button[aria-expanded]')!)
      const entry = Array.from(container.querySelectorAll('a')).find((link) => link.textContent?.includes('Administration'))
      expect(Boolean(entry), `${user.accountType} admin=${String(user.isAdmin)}`).toBe(shown)
      if (entry) expect(entry.getAttribute('href')).toBe('/admin')
      await act(async () => root?.unmount())
      container.remove()
    }
    await mount(<p />, null)
  })
})

describe('AdminPage', () => {
  it('lists accounts, searches, pages, and never offers to suspend or delete the own account', async () => {
    await mount(<AdminPage />, account())
    expect(admin.listAdminUsers).toHaveBeenCalledWith({ q: '', cursor: null, limit: 25 })
    expect(text()).toContain('person@example.org')
    expect(button('Suspend', row('admin@example.org')).disabled).toBe(true)
    expect(button('Delete', row('admin@example.org')).disabled).toBe(true)
    expect(button('Suspend', row('person@example.org')).disabled).toBe(false)

    vi.mocked(admin.listAdminUsers).mockResolvedValueOnce({ items: [adminUser({ id: 'user-3', email: 'third@example.org' })], nextCursor: null })
    await click(button('Load more'))
    expect(admin.listAdminUsers).toHaveBeenLastCalledWith({ q: '', cursor: 'cursor-2', limit: 25 })
    expect(text()).toContain('third@example.org')
    expect(() => button('Load more')).toThrow()

    vi.mocked(admin.listAdminUsers).mockResolvedValueOnce({ items: [], nextCursor: null })
    const input = container.querySelector<HTMLInputElement>('#admin-search')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  nobody ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => container.querySelector<HTMLFormElement>('form[role="search"]')!.requestSubmit())
    await settle()
    expect(admin.listAdminUsers).toHaveBeenLastCalledWith({ q: 'nobody', cursor: null, limit: 25 })
    expect(text()).toContain('No account matches this search.')
  })

  it('asks before suspending or deleting, and shows the outcome', async () => {
    vi.mocked(admin.suspendAdminUser).mockResolvedValue(adminUser({ suspendedAt: '2026-10-01T08:00:00.000Z' }))
    vi.mocked(admin.deleteAdminUser).mockResolvedValue('pending')
    await mount(<AdminPage />, account())

    await click(button('Suspend', row('person@example.org')))
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain('Suspend this account?')
    await click(button('Cancel'))
    expect(admin.suspendAdminUser).not.toHaveBeenCalled()
    await click(button('Suspend', row('person@example.org')))
    await click(button('Suspend', container.querySelector('[role="alertdialog"]')!))
    expect(admin.suspendAdminUser).toHaveBeenCalledWith('user-2')
    expect(text()).toContain('person@example.org is suspended.')
    expect(row('person@example.org').textContent).toContain('Suspended')
    expect(button('Unsuspend', row('person@example.org'))).toBeTruthy()

    await click(button('Delete', row('person@example.org')))
    await click(button('Delete account'))
    expect(admin.deleteAdminUser).toHaveBeenCalledWith('user-2')
    expect(text()).toContain('its data is being removed in the background')
    expect(() => row('person@example.org')).toThrow()
  })

  it('keeps the dialog open with the server\'s refusal', async () => {
    vi.mocked(admin.suspendAdminUser).mockRejectedValue(new ApiError(409, 'CONFLICT', 'The platform would have no administrator left'))
    await mount(<AdminPage />, account())
    await click(button('Suspend', row('person@example.org')))
    await click(button('Suspend', container.querySelector('[role="alertdialog"]')!))
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain('The platform would have no administrator left')
  })

  it('confirms an address and sends a reset link without asking (nothing is destroyed)', async () => {
    vi.mocked(admin.confirmAdminUserEmail).mockResolvedValue(adminUser({ emailVerified: true }))
    vi.mocked(admin.sendAdminPasswordReset).mockRejectedValue(new ApiError(503, 'EMAIL_DELIVERY_UNAVAILABLE', 'This server cannot send email.'))
    await mount(<AdminPage />, account())
    await click(button('Confirm email', row('person@example.org')))
    expect(admin.confirmAdminUserEmail).toHaveBeenCalledWith('user-2')
    expect(row('person@example.org').textContent).toContain('Confirmed')
    await click(button('Send reset link', row('person@example.org')))
    expect(text()).toContain('This server cannot send email.')
  })

  it('removes a video and archives a study after confirmation', async () => {
    vi.mocked(admin.listAdminVideos).mockResolvedValue({
      items: [{ id: 'video-1', title: 'Offending clip', visibility: 'public', durationSec: 4, fileSize: 2_000_000, viewCount: 3, createdAt: '2026-09-30T10:00:00.000Z', owner: { id: 'u', handle: 'lab' } }],
      nextCursor: null,
    })
    vi.mocked(admin.listAdminStudies).mockResolvedValue({
      items: [{ id: 'exp-1', code: 'RECO-1', name: 'Spam study', status: 'published', participantMode: 'openCode', participantCount: 2, shareData: true, createdAt: 'x', updatedAt: 'x', owner: { id: 'u', handle: 'lab' } }],
      nextCursor: null,
    })
    vi.mocked(admin.removeAdminVideo).mockResolvedValue()
    vi.mocked(admin.archiveAdminStudy).mockResolvedValue({
      id: 'exp-1', code: 'RECO-1', name: 'Spam study', status: 'archived', participantMode: 'openCode', participantCount: 2, shareData: false, createdAt: 'x', updatedAt: 'x', owner: { id: 'u', handle: 'lab' },
    })
    await mount(<AdminPage />, account(), '/admin?tab=videos')
    expect(button('Videos').getAttribute('aria-selected')).toBe('true')
    await click(button('Remove', row('Offending clip')))
    await click(button('Remove video'))
    expect(admin.removeAdminVideo).toHaveBeenCalledWith('video-1')
    expect(text()).toContain('“Offending clip” was removed.')
    expect(text()).toContain('No videos.')

    await click(button('Studies'))
    expect(row('Spam study').textContent).toContain('published · shared dataset')
    await click(button('Archive', row('Spam study')))
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain('no longer a shared dataset')
    await click(button('Archive study'))
    expect(admin.archiveAdminStudy).toHaveBeenCalledWith('exp-1')
    expect(row('Spam study').textContent).toContain('archived')
    expect(button('Archived', row('Spam study')).disabled).toBe(true)
  })
})
