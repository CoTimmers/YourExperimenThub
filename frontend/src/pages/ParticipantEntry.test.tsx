// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import * as experiments from '../lib/experiments'
import type { ExperimentDraft } from '../lib/experiments'
import { loadParticipantStrings, participantStrings, rememberedStudyLanguage } from '../lib/i18n/participant'
import { readPendingInvitationToken, storePendingInvitationToken } from '../lib/invitations'
import ParticipantInvitationPage from './ParticipantInvitationPage'
import ParticipantStartPage from './ParticipantStartPage'

vi.mock('../api/endpoints', () => ({
  acceptResearchExperimentInvitation: vi.fn(),
}))

vi.mock('../lib/experiments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/experiments')>()),
  loadPublishedStudyByCode: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const TOKEN = 'tok_abcdefghijklmnopqrstuvwxyz0123456789'

let root: Root | null = null
let container: HTMLDivElement
let currentLocation = ''

function LocationProbe() {
  const location = useLocation()
  currentLocation = `${location.pathname}${location.search}`
  return null
}

async function mount(entry: string) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <Routes>
          <Route path="/participant" element={<ParticipantStartPage />} />
          <Route path="/participant/invite" element={<ParticipantInvitationPage />} />
          <Route path="/experiment/:code" element={<div>study page</div>} />
        </Routes>
      </MemoryRouter>,
    )
  })
  await settle()
}

async function settle() {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function text(): string {
  return container.textContent ?? ''
}

function setInput(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}

async function submitCode(code: string) {
  await act(async () => setInput(container.querySelector<HTMLInputElement>('#participant-code')!, code))
  await act(async () => {
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  await settle()
}

function publishedStudy(code: string, participantLanguage: ExperimentDraft['participantLanguage']) {
  return { experiment: { code, participantLanguage } as ExperimentDraft, database: {} } as unknown as Awaited<ReturnType<typeof experiments.loadPublishedStudyByCode>>
}

// The pages wait for fr/nl/de (loaded on demand, lib/i18n/participant.test.tsx); here they are ready.
beforeAll(async () => {
  await Promise.all((['fr', 'nl', 'de'] as const).map((language) => loadParticipantStrings(language)))
})

beforeEach(() => {
  vi.mocked(endpoints.acceptResearchExperimentInvitation).mockReset()
  vi.mocked(experiments.loadPublishedStudyByCode).mockReset()
  sessionStorage.clear()
  localStorage.clear()
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  container?.remove()
  vi.restoreAllMocks()
})

describe('ParticipantStartPage (code entry, no study known yet)', () => {
  it('speaks the ?lang= language and switches language on demand', async () => {
    await mount('/participant?lang=fr')
    expect(document.documentElement.lang).toBe('fr')
    expect(container.querySelector('h1')!.textContent).toBe(participantStrings('fr').start.title)
    expect(text()).toContain(participantStrings('fr').start.helpTitle)
    const select = container.querySelector<HTMLSelectElement>('.participant-language select')!
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['English', 'Français', 'Nederlands', 'Deutsch'])
    await act(async () => setInput(select, 'de'))
    expect(currentLocation).toBe('/participant?lang=de')
    expect(document.documentElement.lang).toBe('de')
    expect(container.querySelector('h1')!.textContent).toBe(participantStrings('de').start.title)
  })

  it('falls back to the browser language a study can use, else English', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['es-ES', 'nl-BE', 'en'])
    await mount('/participant')
    expect(container.querySelector('h1')!.textContent).toBe(participantStrings('nl').start.title)
    await act(async () => root!.unmount())
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ja'])
    await mount('/participant')
    expect(container.querySelector('h1')!.textContent).toBe(participantStrings('en').start.title)
  })

  it('validates the code in the page language and opens the study in the study language', async () => {
    await mount('/participant?lang=fr')
    await submitCode('bad code!')
    expect(text()).toContain(participantStrings('fr').start.invalidCode)
    expect(experiments.loadPublishedStudyByCode).not.toHaveBeenCalled()

    vi.mocked(experiments.loadPublishedStudyByCode).mockResolvedValue(publishedStudy('RECO-1', 'de'))
    await submitCode('reco-1')
    expect(experiments.loadPublishedStudyByCode).toHaveBeenCalledWith('RECO-1')
    expect(currentLocation).toBe('/experiment/RECO-1?lang=de')
    expect(rememberedStudyLanguage('RECO-1')).toBe('de')
  })

  it('reports an unknown code and a failed check in the page language', async () => {
    await mount('/participant?lang=nl')
    vi.mocked(experiments.loadPublishedStudyByCode).mockResolvedValue(null)
    await submitCode('NOPE-1')
    expect(text()).toContain(participantStrings('nl').start.notFound)
    vi.mocked(experiments.loadPublishedStudyByCode).mockRejectedValue(new ApiError(0, 'NETWORK', 'offline'))
    await submitCode('NOPE-2')
    expect(text()).toContain(participantStrings('nl').start.error)
    expect(container.querySelector('#participant-code')!.getAttribute('aria-invalid')).toBe('true')
  })
})

describe('ParticipantInvitationPage', () => {
  it('speaks the language the invitation link carries, then opens the study in the study language', async () => {
    storePendingInvitationToken(TOKEN)
    let accept!: (value: Awaited<ReturnType<typeof endpoints.acceptResearchExperimentInvitation>>) => void
    vi.mocked(endpoints.acceptResearchExperimentInvitation).mockReturnValue(new Promise((resolve) => {
      accept = resolve
    }))
    await mount('/participant/invite?lang=nl')
    expect(document.documentElement.lang).toBe('nl')
    expect(text()).toContain(participantStrings('nl').invitation.checkingTitle)
    await act(async () => accept({ experimentId: 'exp-1', participantId: 'invite-p', code: 'INV-1', studyName: 'Study', participantLanguage: 'fr' }))
    await settle()
    expect(endpoints.acceptResearchExperimentInvitation).toHaveBeenCalledWith(TOKEN)
    expect(currentLocation).toBe('/experiment/INV-1?lang=fr')
    expect(rememberedStudyLanguage('INV-1')).toBe('fr')
    expect(readPendingInvitationToken()).toBeNull()
  })

  it('explains an expired invitation in the link language and forgets the token', async () => {
    storePendingInvitationToken(TOKEN)
    vi.mocked(endpoints.acceptResearchExperimentInvitation).mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'Invitation not found or no longer active'))
    await mount('/participant/invite?lang=de')
    expect(text()).toContain(participantStrings('de').invitation.unavailableTitle)
    expect(text()).toContain(participantStrings('de').invitation.expired)
    expect(readPendingInvitationToken()).toBeNull()
    expect(container.querySelector('button')).toBeNull()
    expect(container.querySelector('a')!.getAttribute('href')).toBe('/participant?lang=de')
  })

  it('asks to sign in with the invited address (no retry), and offers a retry after a network failure', async () => {
    storePendingInvitationToken(TOKEN)
    vi.mocked(endpoints.acceptResearchExperimentInvitation).mockRejectedValue(new ApiError(403, 'FORBIDDEN', 'Sign in with a@b.c to accept this invitation'))
    await mount('/participant/invite')
    expect(text()).toContain(participantStrings('en').invitation.wrongAccount)
    expect(container.querySelector('button')).toBeNull()
    expect(readPendingInvitationToken()).toBe(TOKEN)
    await act(async () => root!.unmount())

    vi.mocked(endpoints.acceptResearchExperimentInvitation).mockRejectedValueOnce(new ApiError(0, 'NETWORK', 'offline'))
    vi.mocked(endpoints.acceptResearchExperimentInvitation).mockResolvedValueOnce({ experimentId: 'exp-1', participantId: 'p', code: 'INV-2', studyName: 'S', participantLanguage: 'en' })
    await mount('/participant/invite?lang=fr')
    expect(text()).toContain(participantStrings('fr').invitation.failed)
    await act(async () => container.querySelector('button')!.click())
    await settle()
    expect(currentLocation).toBe('/experiment/INV-2')
  })

  it('explains an incomplete link', async () => {
    await mount('/participant/invite?lang=fr')
    expect(text()).toContain(participantStrings('fr').invitation.incomplete)
    expect(endpoints.acceptResearchExperimentInvitation).not.toHaveBeenCalled()
  })
})
