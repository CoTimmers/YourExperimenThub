// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_EVENTS, endSession, startSession } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import { enqueueOutbox, resetParticipantOutbox } from '../lib/experiments/outbox'
import { activeAccountStorageScope, setActiveAccountScope } from '../lib/experiments/storage'
import { AuthProvider } from './AuthContext'
import type { AuthContextValue } from './auth-context'
import { useAuth } from './useAuth'
import { registerLogoutGuard } from '../lib/logoutGuards'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/endpoints', () => ({
  appendResearchExperimentInteraction: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  me: vi.fn(),
  register: vi.fn(),
  submitResearchExperimentQuestionnaire: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

function account(id: string): User {
  return { id, email: `${id}@example.com`, handle: id, displayName: id, description: '', avatarColor: '#000', accountType: 'participant', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null }
}

let root: Root | null = null
let container: HTMLDivElement | null = null
let auth: AuthContextValue | null = null

function Probe() {
  auth = useAuth()
  return null
}

async function mount() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root!.render(<AuthProvider><Probe /></AuthProvider>))
}

/** A queued interaction of `scope` exactly as the outbox stores it. */
function seedOutboxItem(scope: string, interactionId: string) {
  localStorage.setItem(`yeh.research.outbox.${scope}::interaction%3Aexp-1%3A${interactionId}`, JSON.stringify({
    v: 1, key: `interaction:exp-1:${interactionId}`, kind: 'interaction', experimentId: 'exp-1', participantId: 'p-1',
    body: { user: { experimentId: 'exp-1', userId: 'p-1' }, interaction: { interactionId } },
    bytes: 100, attempts: 0, nextAttemptAt: 0, notBefore: 0, queuedAt: 1,
  }))
}

function seedResearchData(scope: string) {
  seedOutboxItem(scope, 'i-1')
  localStorage.setItem('yeh.activeExperimentCode', 'RECO-1')
  localStorage.setItem(`yeh.accountProfile.${scope}`, '{"contactAgain":true}')
  localStorage.setItem('yeh.preview.arm.exp-1', 'popularity')
  localStorage.setItem(`yeh.researcher.experiments.v2.user.${scope}`, '[]')
  sessionStorage.setItem(`yeh.study.externalId.${scope}.RECO-1`, 'PRO-42')
  sessionStorage.setItem(`yeh.study.slates.${scope}`, '[]')
  sessionStorage.setItem('yeh.study.exp-1.p-1.videos-complete', 'true')
  sessionStorage.setItem('yeh.invitation.pendingToken', 'x'.repeat(43))
  // Something an older build left behind.
  localStorage.setItem('yeh.experiment.database.v2.old', '{}')
}

function researchKeys(): string[] {
  const kept = ['yeh.session', 'yeh.authPing', 'yeh.activeAccountId', 'yeh.invitation.pendingToken']
  return [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((key) => key.startsWith('yeh.') && !kept.includes(key))
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  resetParticipantOutbox()
  setActiveAccountScope(null)
  vi.mocked(endpoints.logout).mockResolvedValue(undefined)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  container = null
  root = null
  auth = null
})

function button(label: string): HTMLButtonElement {
  const match = Array.from(container?.querySelectorAll('button') ?? []).find((candidate) => candidate.textContent === label)
  if (!match) throw new Error(`No button "${label}"`)
  return match
}

function outboxKeys(): string[] {
  return Object.keys(localStorage).filter((key) => key.startsWith('yeh.research.outbox.'))
}

describe('research data on a shared computer (logout / account switch)', () => {
  it('delivers queued study events one last time, then removes every research key on logout', async () => {
    const order: string[] = []
    vi.mocked(endpoints.appendResearchExperimentInteraction).mockImplementation(async () => {
      order.push('flush')
      return { saved: true, interactionId: 'i-1', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false }
    })
    vi.mocked(endpoints.logout).mockImplementation(async () => {
      order.push('logout')
    })
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    seedResearchData('participant-1')
    await act(async () => {
      await auth!.logout()
    })
    expect(order).toEqual(['flush', 'logout'])
    expect(researchKeys()).toEqual([])
    expect(localStorage.getItem('yeh.activeAccountId')).toBeNull()
    // The invitation token must survive "sign in with the invited address".
    expect(sessionStorage.getItem('yeh.invitation.pendingToken')).not.toBeNull()
    expect(auth!.user).toBeNull()
  })

  it('forgets everything of a deleted account on this device, undelivered answers included, without asking', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    seedResearchData('participant-1')
    expect(outboxKeys()).not.toEqual([])
    await act(async () => {
      await auth!.forgetDeletedAccount()
    })
    // The account's study data was withdrawn or anonymized on the server: nothing of it is kept here.
    expect(researchKeys()).toEqual([])
    expect(outboxKeys()).toEqual([])
    expect(localStorage.getItem('yeh.activeAccountId')).toBeNull()
    expect(endpoints.logout).toHaveBeenCalledTimes(1)
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
    expect(container!.querySelector('[role="alertdialog"]')).toBeNull()
    expect(auth!.user).toBeNull()
  })

  it('adopts the account shape a request returned (PATCH /account), for the signed-in account only', async () => {
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    await act(async () => auth!.updateUser({ ...account('participant-1'), contactAgain: true }))
    expect(auth!.user?.contactAgain).toBe(true)
    await act(async () => auth!.updateUser({ ...account('someone-else'), contactAgain: false }))
    expect(auth!.user).toMatchObject({ id: 'participant-1', contactAgain: true })
  })

  it('asks before signing out with answers not delivered; "Sign out anyway" keeps them for this account only (REVIEW-3 C4)', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    seedResearchData('participant-1')
    let signedOut: Promise<boolean> | null = null
    await act(async () => {
      signedOut = auth!.logout()
    })
    // Offline: the bounded last delivery answers at once and the dialog asks.
    await vi.waitFor(() => expect(container?.textContent).toContain('not reached the server yet'))
    expect(endpoints.logout).not.toHaveBeenCalled()
    await act(async () => {
      button('Sign out anyway').click()
      await signedOut
    })
    await expect(signedOut!).resolves.toBe(true)
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
    expect(endpoints.logout).toHaveBeenCalledTimes(1)
    // Everything else is gone; the answers stay, owned by this account.
    expect(researchKeys()).toEqual(outboxKeys())
    expect(outboxKeys()).toHaveLength(1)
    expect(localStorage.getItem('yeh.activeAccountId')).toBe('participant-1')
    expect(auth!.user).toBeNull()
  })

  it('"Stay signed in" keeps the session and everything else', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    seedResearchData('participant-1')
    const before = researchKeys().sort()
    let signedOut: Promise<boolean> | null = null
    await act(async () => {
      signedOut = auth!.logout()
    })
    await vi.waitFor(() => expect(container?.textContent).toContain('Stay signed in'))
    await act(async () => {
      button('Stay signed in').click()
      await signedOut
    })
    await expect(signedOut!).resolves.toBe(false)
    expect(endpoints.logout).not.toHaveBeenCalled()
    expect(researchKeys().sort()).toEqual(before)
    expect(auth!.user?.id).toBe('participant-1')
  })

  it('asks before signing out from a page with unsaved edits (REVIEW-3 C9)', async () => {
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    const confirmed = vi.fn()
    const unregister = registerLogoutGuard({ reason: () => 'This experiment has unsaved changes.', onConfirmed: confirmed })
    try {
      let signedOut: Promise<boolean> | null = null
      await act(async () => {
        signedOut = auth!.logout()
      })
      await vi.waitFor(() => expect(container?.textContent).toContain('This experiment has unsaved changes.'))
      expect(confirmed).not.toHaveBeenCalled()
      await act(async () => {
        button('Sign out anyway').click()
        await signedOut
      })
      expect(confirmed).toHaveBeenCalledTimes(1)
      expect(endpoints.logout).toHaveBeenCalledTimes(1)
    } finally {
      unregister()
    }
  })

  it('purges the previous account’s leftovers when another account signs in', async () => {
    localStorage.setItem('yeh.activeAccountId', 'participant-old')
    seedResearchData('participant-old')
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-new'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('new@example.com', 'password')
    })
    expect(researchKeys()).toEqual([])
    expect(localStorage.getItem('yeh.activeAccountId')).toBe('participant-new')
    // The previous account's queued events are never sent under the new session.
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
  })

  it('keeps the account’s undelivered answers when the session ends without a logout, and resumes them at its next sign-in (REVIEW-3 C1)', async () => {
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    seedResearchData('participant-1')
    await act(async () => {
      window.dispatchEvent(new Event(AUTH_EVENTS.logout))
    })
    expect(auth!.user).toBeNull()
    // Study state goes; the answers not delivered yet stay, owned by this account.
    expect(researchKeys()).toEqual(outboxKeys())
    expect(outboxKeys()).toHaveLength(1)
    expect(localStorage.getItem('yeh.activeAccountId')).toBe('participant-1')
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()

    vi.mocked(endpoints.appendResearchExperimentInteraction).mockResolvedValue({ saved: true, interactionId: 'i-1', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false })
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    await vi.waitFor(() => expect(endpoints.appendResearchExperimentInteraction).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(outboxKeys()).toHaveLength(0))
  })

  it('stops delivering while another tab’s sign-in is checked, and purges when it is another account (REVIEW-3 risk 3)', async () => {
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    seedResearchData('participant-1')
    let answerMe: (user: User) => void = () => undefined
    vi.mocked(endpoints.me).mockImplementation(() => new Promise<User>((resolve) => {
      answerMe = resolve
    }))
    vi.mocked(endpoints.appendResearchExperimentInteraction).mockResolvedValue({ saved: true, interactionId: 'i-1', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false })
    await act(async () => {
      window.dispatchEvent(new Event(AUTH_EVENTS.session))
    })
    // While /auth/me is pending nothing of participant-1 goes out (it could go under participant-2's token).
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
    await act(async () => {
      answerMe(account('participant-2'))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(auth!.user?.id).toBe('participant-2')
    expect(outboxKeys()).toEqual([])
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
  })

  it('delivers the events of a participant who registers in the tab another one signed out of (REVIEW-3B N1)', async () => {
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    vi.mocked(endpoints.register).mockResolvedValue({ user: account('participant-2'), accessToken: 'token' })
    const append = vi.mocked(endpoints.appendResearchExperimentInteraction).mockResolvedValue({ saved: true, interactionId: 'i-1', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    await act(async () => {
      await auth!.logout()
    })
    // Same tab, next participant registers.
    await act(async () => {
      await auth!.register({ accountType: 'participant', email: 'participant-2@example.com', password: 'password', privacyNoticeAcknowledged: true, termsVersion: TERMS_VERSION })
    })
    let outcome: unknown
    await act(async () => {
      outcome = await enqueueOutbox({ kind: 'interaction', experimentId: 'exp-1', participantId: 'p-2', id: 'i-1', body: { user: { experimentId: 'exp-1', userId: 'p-2' }, interaction: { interactionId: 'i-1' } } as never })
    })
    expect(outcome).toMatchObject({ status: 'sent' })
    expect(append).toHaveBeenCalledTimes(1)
  })

  it('resumes delivery when the account re-check fails for a transient reason and the token is still this account’s (REVIEW-3B R3)', async () => {
    const token = `x.${btoa(JSON.stringify({ sub: 'participant-1' }))}.y`
    vi.mocked(endpoints.login).mockImplementation(async () => {
      startSession(token)
      return { user: account('participant-1'), accessToken: token }
    })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    vi.mocked(endpoints.me).mockRejectedValue(new Error('network down'))
    const append = vi.mocked(endpoints.appendResearchExperimentInteraction).mockResolvedValue({ saved: true, interactionId: 'i-9', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false })
    await act(async () => {
      window.dispatchEvent(new Event(AUTH_EVENTS.session))
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    let outcome: unknown
    await act(async () => {
      outcome = await enqueueOutbox({ kind: 'interaction', experimentId: 'exp-1', participantId: 'p-1', id: 'i-9', body: { user: { experimentId: 'exp-1', userId: 'p-1' }, interaction: { interactionId: 'i-9' } } as never })
    })
    expect(outcome).toMatchObject({ status: 'sent' })
    expect(append).toHaveBeenCalledTimes(1)
    // Leave no session in the API client for the next tests.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
    await act(async () => {
      await endSession()
    })
    vi.unstubAllGlobals()
  })

  it('asks before signing out when questionnaire answers wait for review (REVIEW-3B R6)', async () => {
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    localStorage.setItem('yeh.research.review.participant-1::exp-1::p-1', JSON.stringify({ submissionId: 's-1', responses: [] }))
    let signedOut: Promise<boolean> | null = null
    await act(async () => {
      signedOut = auth!.logout()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(container!.textContent).toContain('1 of your study answers has not reached the server yet')
    expect(container!.textContent).toContain('it stays on this device')
    await act(async () => {
      button('Sign out anyway').click()
      await signedOut
    })
    // The answers to review stay for this account.
    expect(localStorage.getItem('yeh.research.review.participant-1::exp-1::p-1')).not.toBeNull()
  })

  it('closes the sign-out question when the session expires meanwhile (REVIEW-3B nit)', async () => {
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    const unregister = registerLogoutGuard({ reason: () => 'unsaved edits', onConfirmed: vi.fn() })
    let signedOut: Promise<boolean> | null = null
    await act(async () => {
      signedOut = auth!.logout()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(container!.querySelector('[role="dialog"], [role="alertdialog"]')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new Event(AUTH_EVENTS.logout))
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(container!.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
    await expect(signedOut).resolves.toBe(false)
    unregister()
  })

  it('files events under this tab’s account even when storage is unavailable (REVIEW-3B R2)', async () => {
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })
    const append = vi.mocked(endpoints.appendResearchExperimentInteraction).mockResolvedValue({ saved: true, interactionId: 'i-5', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false })
    let outcome: unknown
    try {
      await act(async () => {
        outcome = await enqueueOutbox({ kind: 'interaction', experimentId: 'exp-1', participantId: 'p-1', id: 'i-5', body: { user: { experimentId: 'exp-1', userId: 'p-1' }, interaction: { interactionId: 'i-5' } } as never })
      })
    } finally {
      getItem.mockRestore()
      setItem.mockRestore()
    }
    expect(outcome).toMatchObject({ status: 'sent' })
    expect(append).toHaveBeenCalledTimes(1)
  })

  it('keeps filing events under this tab’s account when another tab writes another active account (REVIEW-3B R7)', async () => {
    vi.mocked(endpoints.login).mockResolvedValue({ user: account('participant-1'), accessToken: 'token' })
    await mount()
    await act(async () => {
      await auth!.login('participant-1@example.com', 'password')
    })
    // Tab B signed in as participant-2 and wrote the shared key; this tab has not re-checked yet.
    localStorage.setItem('yeh.activeAccountId', 'participant-2')
    expect(activeAccountStorageScope()).toBe('participant-1')
  })
})
