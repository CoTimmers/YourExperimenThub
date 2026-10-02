// @vitest-environment jsdom
import { act, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadParticipantStrings } from '../lib/i18n/participant'
import * as endpoints from '../api/endpoints'
import type { RegisterInput } from '../api/endpoints'
import type { User } from '../api/types'
import { AuthContext, type AccountProfile, type AuthContextValue } from '../context/auth-context'
import type { ExperimentDraft } from '../lib/experiments'
import { resetParticipantOutbox } from '../lib/experiments/outbox'
import { resetStudyJoins } from '../lib/studySession'
import ExperimentPage from './ExperimentPage'
import LoginPage from './LoginPage'
import RegisterPage from './RegisterPage'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/endpoints', () => ({
  appendResearchExperimentInteraction: vi.fn(),
  assignResearchExperimentParticipant: vi.fn(),
  getRegistrationOptions: vi.fn(),
  getResearchExperimentByCode: vi.fn(),
  getResearchExperimentProgress: vi.fn(),
  rankResearchExperiment: vi.fn(),
  submitResearchExperimentQuestionnaire: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const YT = 'dQw4w9WgXcQ'
const registered = vi.fn<(input: RegisterInput) => void>()

/** A minimal auth provider: registration signs the new participant in, as the real one does. */
function FakeAuth({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [profile, setProfile] = useState<AccountProfile | null>(null)
  const value = useMemo<AuthContextValue>(() => ({
    user,
    accountProfile: profile,
    ready: true,
    login: vi.fn(),
    register: async (input: RegisterInput) => {
      registered(input)
      const created: User = { id: 'participant-new', email: input.email, handle: 'participant_abc', displayName: 'Participant', description: '', avatarColor: '#000', accountType: 'participant', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null }
      localStorage.setItem('yeh.activeAccountId', created.id)
      setProfile({ accountType: 'participant' })
      setUser(created)
      return created
    },
    logout: vi.fn(),
    refreshUser: vi.fn(),
    updateUser: vi.fn(),
    forgetDeletedAccount: vi.fn(),
  }), [profile, user])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

function study(): { experiment: ExperimentDraft; database: unknown } {
  const experiment = {
    id: 'exp-1', code: 'RECO-1', name: 'Étude', status: 'published', experimentPurpose: 'recommender', trainingVideoSelection: 'random',
    trainingVideoIds: '', participantInstructions: '', consentText: '', consentTextHash: '', completionUrl: '', datasetMode: 'videoIds', datasetName: 'set', videoIds: `${YT} | Vidéo`, interactions: '', metadata: '',
    videoFormat: 'long', userIds: '', participantMode: 'openCode', participantEmails: [], openRouterModel: '', syntheticPersonas: [],
    syntheticSystemPrompt: '', syntheticChoicePrompt: '', syntheticDecisionPrompt: '', syntheticQuestionnairePrompt: '', algorithms: ['popularity'],
    publishedAlgorithms: [], algorithmAssignmentMode: 'roundRobin', customAlgorithmName: '', customAlgorithmCode: '', customAlgorithmMode: 'function',
    customProjectFiles: {}, customProjectEnvironmentId: '', participantLanguage: 'fr', preFilterMethods: [], postFilterMethods: [],
    customPreFilterName: '', customPreFilterCode: '', customPostFilterName: '', customPostFilterCode: '', shareAlgorithm: false,
    trainBeforeStart: false, warmupInteractions: 0, warmupVideoIds: '', warmupMinWatchSeconds: 5, feedbackTypes: ['rating'], interactionDepth: 1,
    recommendationLimit: 5, endFormEnabled: false, questions: [], shareData: false, shareDataOnPublish: false, participantCount: 0, syncVersion: 1, createdAt: 'x', updatedAt: 'x',
  } as ExperimentDraft
  return {
    experiment,
    database: {
      experiment: { id: 'exp-1', code: 'RECO-1', name: 'Étude', status: 'published', datasetMode: 'videoIds', videoFormat: 'long', preFilterMethods: [], postFilterMethods: [], customPreFilterName: '', customPostFilterName: '', createdAt: 'x', updatedAt: 'x' },
      videos: [{
        experimentId: 'exp-1', videoId: YT, source: 'youtube', sourceId: YT, title: 'Vidéo', url: '', providerUrl: '', thumbnailUrl: '', description: '',
        channelTitle: '', publishedAt: '', durationSeconds: 0, viewCount: '', likeCount: '', commentCount: '', tags: '', enrichmentStatus: 'complete',
        enrichedAt: '', enrichmentError: '', datasetName: 'set', position: 0, playable: true,
      }],
      algorithms: [],
      feedbackQuestions: [],
    },
  }
}

let root: Root | null = null
let container: HTMLDivElement | null = null

async function settle() {
  for (let index = 0; index < 10; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

// fr/nl/de are lazy chunks: load them up front so a slow first import (a cold
// CI runner) cannot race the assertions. The lazy path itself is covered in
// lib/i18n/participant.test.tsx.
beforeAll(async () => {
  await Promise.all((['fr', 'nl', 'de'] as const).map((language) => loadParticipantStrings(language)))
})

beforeEach(() => {
  vi.resetAllMocks()
  resetStudyJoins()
  resetParticipantOutbox()
  localStorage.clear()
  sessionStorage.clear()
  vi.mocked(endpoints.getRegistrationOptions).mockResolvedValue({ researcherSignup: 'open' })
  vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(study() as never)
  vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue({
    participantId: 'p-0123456789abcdef0123', externalId: 'PRO-7', algorithmId: 'popularity', assignmentSource: 'single',
    progress: { completedVideoIds: [], completedVideoCount: 0, skippedVideoIds: [], videoPhaseComplete: false, questionnaireSubmitted: false, completed: false },
    completionUrl: '',
    ownerParticipant: false,
  })
  vi.mocked(endpoints.rankResearchExperiment).mockResolvedValue({ slateId: 's-1', algorithmId: 'popularity', items: [{ videoId: YT }], fallback: false, warnings: [] })
  vi.mocked(endpoints.appendResearchExperimentInteraction).mockResolvedValue({ saved: true, interactionId: 'i', createdAt: 'now', completedVideoCount: 0, skippedVideoCount: 0, videoPhaseComplete: false })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('a recruitment link opened by someone without an account', () => {
  it('keeps the PROLIFIC_PID and the study language through sign-in → registration → join', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        <FakeAuth>
          <MemoryRouter initialEntries={['/experiment/RECO-1?PROLIFIC_PID=PRO-7']}>
            <Routes>
              <Route path="/experiment/:code" element={<ExperimentPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
            </Routes>
          </MemoryRouter>
        </FakeAuth>,
      )
    })
    await settle()

    // The sign-in page of a French study speaks French.
    expect(container.querySelector('h1')?.textContent).toBe('Connexion')
    expect(document.documentElement.lang).toBe('fr')
    const toRegister = Array.from(container.querySelectorAll('a')).find((link) => link.textContent === 'Créer un compte')!
    const registerUrl = new URL(toRegister.getAttribute('href')!, 'https://x')
    expect(registerUrl.searchParams.get('from')).toBe('/experiment/RECO-1?PROLIFIC_PID=PRO-7')
    expect(registerUrl.searchParams.get('lang')).toBe('fr')
    await act(async () => toRegister.click())
    await settle()

    expect(container.querySelector('h1')?.textContent).toBe('Créer votre compte')
    expect(container.textContent).toContain('J’accepte d’être recontacté(e) pour des études similaires')
    // The privacy notice link keeps the study language.
    const privacyLink = Array.from(container.querySelectorAll('a')).find((link) => link.textContent === 'politique de confidentialité')!
    expect(privacyLink.getAttribute('href')).toBe('/privacy?lang=fr')
    await act(async () => setInput(container!.querySelector<HTMLInputElement>('#reg-email')!, 'new@example.com'))
    await act(async () => setInput(container!.querySelector<HTMLInputElement>('#reg-password')!, 'correct horse'))
    // The privacy box is required: nothing is sent without it.
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    await settle()
    expect(registered).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Veuillez confirmer que vous avez lu la politique de confidentialité.')
    const boxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
    await act(async () => boxes.forEach((box) => box.click()))
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    await settle()

    // The contact consent goes to the server with the account (never to browser storage),
    // and the study language, for the email confirmation.
    expect(registered.mock.calls[0]![0]).toEqual({
      accountType: 'participant', email: 'new@example.com', password: 'correct horse', privacyNoticeAcknowledged: true, termsVersion: TERMS_VERSION, contactAgain: true, language: 'fr',
    })
    // Back on the study link: the join carries the recruitment id from the URL.
    expect(vi.mocked(endpoints.assignResearchExperimentParticipant).mock.calls[0]).toEqual(['exp-1', { externalId: 'PRO-7' }])
    expect(container.textContent).toContain('Vidéo 1 sur 1')
  })
})
