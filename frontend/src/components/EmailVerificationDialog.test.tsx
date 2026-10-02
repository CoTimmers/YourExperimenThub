// @vitest-environment jsdom
import { act, useState } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import { useEmailVerificationGate } from '../lib/emailVerificationGate'
import { resetPlatformCapabilitiesForTests } from '../lib/usePlatformCapabilities'
import { TERMS_VERSION } from '../lib/terms'
import { EmailVerificationProvider } from './EmailVerificationDialog'

vi.mock('../api/endpoints', () => ({
  getPlatformCapabilities: vi.fn(),
  sendEmailVerification: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const RESEARCHER: User = {
  id: 'researcher-1', email: 'r@example.org', handle: 'r', displayName: 'R', description: '', avatarColor: '#000',
  accountType: 'researcher', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: false,
  termsVersion: TERMS_VERSION, termsAcceptedAt: null,
} as User

let root: Root | null = null
let container: HTMLDivElement
/** What the next `refreshUser` reads from the server. */
let serverUser: User
const refreshUser = vi.fn()
const actionRuns = vi.fn()

function AuthHarness({ initial, children }: { initial: User; children: ReactNode }) {
  const [user, setUser] = useState<User>(initial)
  refreshUser.mockImplementation(async () => {
    setUser(serverUser)
  })
  const value = { user, accountProfile: { accountType: user.accountType }, ready: true, refreshUser } as unknown as AuthContextValue
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

/** A page with one gated action ("Publish study") and one that reports the server's 403. */
function Page() {
  const gate = useEmailVerificationGate()
  return (
    <>
      <button
        type="button"
        id="publish"
        onClick={() => {
          if (gate.ensureVerified({ actionLabel: 'Publish study', retry: actionRuns, keptNote: 'Your edits stay on this page.' })) actionRuns()
        }}
      >
        Publish study
      </button>
      <button
        type="button"
        id="refused"
        onClick={() => {
          gate.handleError(new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Confirm your email address first'), { actionLabel: 'Upload', retry: actionRuns })
        }}
      >
        Upload
      </button>
    </>
  )
}

async function mount(user: User, capabilities = { emailVerificationRequired: true, accountEmails: true }) {
  vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue(capabilities as never)
  serverUser = user
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <AuthHarness initial={user}>
        <EmailVerificationProvider><Page /></EmailVerificationProvider>
      </AuthHarness>,
    )
  })
  await settle()
}

async function settle() {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function click(element: Element | null) {
  await act(async () => {
    (element as HTMLElement).click()
  })
  await settle()
}

function dialog(): HTMLElement | null {
  return document.querySelector('[role="dialog"]')
}

function button(name: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((item) => item.textContent === name)
}

beforeEach(() => {
  resetPlatformCapabilitiesForTests()
  vi.mocked(endpoints.sendEmailVerification).mockReset()
  refreshUser.mockReset()
  actionRuns.mockReset()
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
})

describe('the email-confirmation dialog', () => {
  it('opens before a gated action of an unconfirmed researcher, without running it', async () => {
    await mount(RESEARCHER)
    await click(document.querySelector('#publish'))
    expect(actionRuns).not.toHaveBeenCalled()
    const opened = dialog()!
    expect(opened.getAttribute('aria-modal')).toBe('true')
    expect(document.getElementById(opened.getAttribute('aria-labelledby')!)?.textContent).toBe('Confirm your email address first')
    const description = document.getElementById(opened.getAttribute('aria-describedby')!)!.textContent
    expect(description).toContain('r@example.org')
    expect(description).toContain('Your edits stay on this page.')
    expect(button('Close')).toBeDefined()

    // Close: nothing happened, the action can be tried again later.
    await click(button('Close')!)
    expect(dialog()).toBeNull()
    expect(actionRuns).not.toHaveBeenCalled()
  })

  it('lets a confirmed researcher, or a server without the requirement, go ahead at once', async () => {
    await mount({ ...RESEARCHER, emailVerified: true })
    await click(document.querySelector('#publish'))
    expect(actionRuns).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeNull()
    act(() => root?.unmount())
    container.remove()

    resetPlatformCapabilitiesForTests()
    await mount(RESEARCHER, { emailVerificationRequired: false, accountEmails: true })
    await click(document.querySelector('#publish'))
    expect(actionRuns).toHaveBeenCalledTimes(2)
    expect(dialog()).toBeNull()
  })

  it('opens on the server’s 403 EMAIL_NOT_VERIFIED, reloading an account this page thought confirmed', async () => {
    await mount({ ...RESEARCHER, emailVerified: true })
    serverUser = RESEARCHER
    await click(document.querySelector('#refused'))
    expect(refreshUser).toHaveBeenCalled()
    expect(document.getElementById(dialog()!.getAttribute('aria-labelledby')!)?.textContent).toBe('Confirm your email address first')
    expect(actionRuns).not.toHaveBeenCalled()
  })

  it('sends a new link, and says when it was sent, refused for now, or failed', async () => {
    await mount(RESEARCHER)
    await click(document.querySelector('#publish'))
    vi.mocked(endpoints.sendEmailVerification).mockResolvedValueOnce(undefined)
    await click(button('Send a new confirmation link')!)
    expect(endpoints.sendEmailVerification).toHaveBeenCalledTimes(1)
    expect(dialog()!.querySelector('[role="status"]')?.textContent).toContain('A new link is on its way to r@example.org')
    expect(button('Link sent')?.disabled).toBe(true)
    await click(button('Close')!)

    await click(document.querySelector('#publish'))
    vi.mocked(endpoints.sendEmailVerification).mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'Too many'))
    await click(button('Send a new confirmation link')!)
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toContain('Several links were sent recently')
    await click(button('Close')!)

    await click(document.querySelector('#publish'))
    vi.mocked(endpoints.sendEmailVerification).mockRejectedValueOnce(new ApiError(503, 'EMAIL_DELIVERY_UNAVAILABLE', 'No email'))
    await click(button('Send a new confirmation link')!)
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toContain('The link could not be sent')
  })

  it('asks the operator when the server cannot send emails', async () => {
    await mount(RESEARCHER, { emailVerificationRequired: true, accountEmails: false })
    await click(document.querySelector('#publish'))
    expect(dialog()!.textContent).toContain('This server cannot send emails: ask its operator to confirm r@example.org')
    expect(button('Send a new confirmation link')).toBeUndefined()
  })

  it('retries the action once the researcher confirmed the address, and says when it is not confirmed yet', async () => {
    await mount(RESEARCHER)
    await click(document.querySelector('#publish'))

    // Not confirmed yet: the dialog stays and says so.
    await click(button('I’ve confirmed it, try again')!)
    expect(refreshUser).toHaveBeenCalledTimes(1)
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toContain('not confirmed yet')
    expect(actionRuns).not.toHaveBeenCalled()

    // Confirmed in the other tab: the action runs again, the dialog is gone.
    serverUser = { ...RESEARCHER, emailVerified: true }
    await click(button('I’ve confirmed it, try again')!)
    expect(actionRuns).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeNull()
  })

  it('notices a confirmation made in another tab when this one is back, and offers the action', async () => {
    await mount(RESEARCHER)
    await click(document.querySelector('#publish'))
    serverUser = { ...RESEARCHER, emailVerified: true }
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await settle()
    expect(refreshUser).toHaveBeenCalled()
    expect(document.getElementById(dialog()!.getAttribute('aria-labelledby')!)?.textContent).toBe('Your email address is confirmed')
    await click(button('Publish study')!)
    expect(actionRuns).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeNull()
  })
})
