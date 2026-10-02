// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { loadParticipantStrings } from '../lib/i18n/participant'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import type { ExperimentDraft, ExperimentVideoSummaryRow } from '../lib/experiments'
import { resetParticipantOutbox } from '../lib/experiments/outbox'
import { resetStudyJoins } from '../lib/studySession'
import { PROGRESS_DRAIN_TIMEOUT_MS } from '../lib/experimentParticipant'
import { completionNavigation } from '../lib/completionUrl'
import { experimentQuestionnaireSessionKey, experimentVideoPhaseSessionKey, writeSessionFlag } from '../lib/experiments'
import ExperimentPage from './ExperimentPage'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/endpoints', () => ({
  appendResearchExperimentInteraction: vi.fn(),
  assignResearchExperimentParticipant: vi.fn(),
  getFeed: vi.fn(),
  getResearchExperimentByCode: vi.fn(),
  getResearchExperimentDatabase: vi.fn(),
  getResearchExperimentProgress: vi.fn(),
  getVideo: vi.fn(),
  listAllMyResearchExperiments: vi.fn(),
  postView: vi.fn(),
  rankResearchExperiment: vi.fn(),
  setReaction: vi.fn(),
  submitResearchExperimentQuestionnaire: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const YT1 = 'dQw4w9WgXcQ'
const YT2 = 'M7lc1UVf-VE'
const PARTICIPANT_ID = 'p-0123456789abcdef0123'

function user(accountType: 'participant' | 'researcher'): User {
  return { id: `${accountType}-1`, email: `${accountType}@example.com`, handle: 'h', displayName: 'D', description: '', avatarColor: '#000', accountType, createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null }
}

function auth(current: User | null): AuthContextValue {
  return {
    user: current,
    accountProfile: current ? { accountType: current.accountType } : null,
    ready: true,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    refreshUser: vi.fn(),
    updateUser: vi.fn(),
    forgetDeletedAccount: vi.fn(),
  }
}

function experiment(overrides: Partial<ExperimentDraft> = {}): ExperimentDraft {
  return {
    id: 'exp-1',
    code: 'RECO-1',
    name: 'Recommendation study',
    status: 'published',
    experimentPurpose: 'recommender',
    trainingVideoSelection: 'random',
    trainingVideoIds: '',
    participantInstructions: '', consentText: '', consentTextHash: '', completionUrl: '',
    datasetMode: 'videoIds',
    datasetName: 'set',
    videoIds: `${YT1} | First video\n${YT2} | Second video`,
    interactions: '',
    metadata: '',
    videoFormat: 'long',
    userIds: '',
    participantMode: 'openCode',
    participantEmails: [],
    openRouterModel: '',
    syntheticPersonas: [],
    syntheticSystemPrompt: '',
    syntheticChoicePrompt: '',
    syntheticDecisionPrompt: '',
    syntheticQuestionnairePrompt: '',
    algorithms: ['popularity', 'content-tags'],
    publishedAlgorithms: [],
    algorithmAssignmentMode: 'roundRobin',
    customAlgorithmName: '',
    customAlgorithmCode: '',
    customAlgorithmMode: 'function',
    customProjectFiles: {},
    customProjectEnvironmentId: '',
    participantLanguage: 'en',
    preFilterMethods: [],
    postFilterMethods: [],
    customPreFilterName: '',
    customPreFilterCode: '',
    customPostFilterName: '',
    customPostFilterCode: '',
    shareAlgorithm: false,
    trainBeforeStart: false,
    warmupInteractions: 0,
    warmupVideoIds: '',
    warmupMinWatchSeconds: 5,
    feedbackTypes: ['rating'],
    interactionDepth: 2,
    recommendationLimit: 5,
    endFormEnabled: true,
    questions: [{ id: 'q1', text: 'The recommendations matched my interests.', type: 'agreement' }],
    shareData: false,
    shareDataOnPublish: false,
    participantCount: 0,
    syncVersion: 3,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  }
}

function video(youtubeId: string, title: string, position: number): ExperimentVideoSummaryRow {
  return {
    experimentId: 'exp-1', videoId: youtubeId, source: 'youtube', sourceId: youtubeId, title, url: '', providerUrl: '', thumbnailUrl: '',
    description: '', channelTitle: '', publishedAt: '', durationSeconds: 0, viewCount: '', likeCount: '', commentCount: '', tags: '',
    enrichmentStatus: 'complete', enrichedAt: '', enrichmentError: '', datasetName: 'set', position, playable: true,
  }
}

function payload(overrides: Partial<ExperimentDraft> = {}) {
  const draft = experiment(overrides)
  return {
    experiment: draft,
    database: {
      experiment: { id: draft.id, code: draft.code, name: draft.name, status: draft.status, datasetMode: draft.datasetMode, videoFormat: draft.videoFormat, preFilterMethods: [], postFilterMethods: [], customPreFilterName: '', customPostFilterName: '', createdAt: 'x', updatedAt: 'x' },
      videos: [video(YT1, 'First video', 1), video(YT2, 'Second video', 2)],
      algorithms: [],
      feedbackQuestions: [],
    },
  }
}

function joined(progress: Partial<endpoints.ResearchParticipantProgress> = {}, overrides: Partial<endpoints.ResearchParticipantAssignment> = {}) {
  return {
    participantId: PARTICIPANT_ID,
    externalId: '',
    algorithmId: 'popularity',
    assignmentSource: 'roundRobin' as const,
    progress: { completedVideoIds: [], completedVideoCount: 0, skippedVideoIds: [], videoPhaseComplete: false, questionnaireSubmitted: false, completed: false, ...progress },
    completionUrl: '',
    ownerParticipant: false,
    ...overrides,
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

function LocationProbe({ label }: { label: string }) {
  const location = useLocation()
  return <div data-testid="location">{label} {location.pathname}{location.search}</div>
}

async function renderAt(url: string, current: User | null) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={auth(current)}>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/experiment/:code" element={<ExperimentPage />} />
            <Route path="/login" element={<LocationProbe label="Login page" />} />
            <Route path="/participant" element={<LocationProbe label="Participant start" />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    )
  })
  await settle()
  return container
}

function text(): string {
  return container?.textContent ?? ''
}

function setInputValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}

let online = true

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
  localStorage.setItem('yeh.activeAccountId', 'participant-1')
  online = true
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
  vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload())
  vi.mocked(endpoints.rankResearchExperiment).mockResolvedValue({
    slateId: 'slate-1', algorithmId: 'popularity', items: [{ videoId: YT2 }, { videoId: YT1 }], fallback: false, warnings: [],
  })
  vi.mocked(endpoints.appendResearchExperimentInteraction).mockResolvedValue({ saved: true, interactionId: 'i', createdAt: 'now', completedVideoCount: 0, skippedVideoCount: 0, videoPhaseComplete: false })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('ExperimentPage — participant join and resume (contract C12)', () => {
  it('sends an anonymous visitor to the sign-in page with the study link (recruitment id kept) and the study language', async () => {
    localStorage.removeItem('yeh.activeAccountId')
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ participantLanguage: 'fr' }))
    await renderAt('/experiment/RECO-1?PROLIFIC_PID=PRO-42', null)
    expect(text()).toContain('Login page /login')
    const search = new URLSearchParams(text().split('/login')[1])
    // The recruitment id travels in the link through sign-in (nothing is stored for an anonymous visitor).
    expect(search.get('from')).toBe('/experiment/RECO-1?PROLIFIC_PID=PRO-42')
    expect(search.get('role')).toBe('participant')
    expect(search.get('lang')).toBe('fr')
    expect(Object.keys(sessionStorage).filter((key) => key.startsWith('yeh.study.externalId.'))).toEqual([])
    expect(endpoints.assignResearchExperimentParticipant).not.toHaveBeenCalled()
  })

  it('joins with the PROLIFIC_PID of the link and ranks with server-chosen candidates', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined({}, { externalId: 'PRO-42' }))
    await renderAt('/experiment/RECO-1?PROLIFIC_PID=PRO-42', user('participant'))
    expect(vi.mocked(endpoints.assignResearchExperimentParticipant).mock.calls[0]).toEqual(['exp-1', { externalId: 'PRO-42' }])
    expect(vi.mocked(endpoints.rankResearchExperiment).mock.calls[0]![1]).toEqual({ participantId: PARTICIPANT_ID, limit: 2 })
    // The server slate orders the list; the impression carries its slateId.
    const titles = Array.from(container!.querySelectorAll('.external-row strong')).map((node) => node.textContent)
    expect(titles).toEqual(['Second video', 'First video'])
    const impression = vi.mocked(endpoints.appendResearchExperimentInteraction).mock.calls[0]![1]
    expect(impression.interaction).toMatchObject({ eventType: 'impression', recommendationSetId: 'slate-1', userId: PARTICIPANT_ID, recommendedVideoIds: `${YT2}|${YT1}` })
    // Only the participant reference: row fields (profile, consent) belong to the assignment.
    expect(impression.user).toEqual({ experimentId: 'exp-1', userId: PARTICIPANT_ID })
  })

  it('shows a study on platform videos (dataset mode `platform`) in the platform feed, in the server slate order', async () => {
    const platformRow = (videoId: string, title: string, position: number): ExperimentVideoSummaryRow => ({
      ...video(videoId, title, position), source: 'platform', sourceId: videoId, url: `/watch/${videoId}`,
      thumbnailUrl: `/media/videos/${videoId}/thumb`, durationSeconds: 65, channelTitle: 'Lab channel',
    })
    const study = payload({ datasetMode: 'platform', videoIds: 'p-1\np-2' })
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue({
      ...study,
      database: { ...study.database, videos: [platformRow('p-1', 'Platform one', 1), platformRow('p-2', 'Platform two', 2)] },
    })
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined())
    vi.mocked(endpoints.rankResearchExperiment).mockResolvedValue({
      slateId: 'slate-p', algorithmId: 'popularity', items: [{ videoId: 'p-2' }, { videoId: 'p-1' }], fallback: false, warnings: [],
    })
    // The feed grid's infinite-scroll sentinel (jsdom has no IntersectionObserver).
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    await renderAt('/experiment/RECO-1', user('participant'))
    // Not the external sequence: the feed of the study's platform videos.
    expect(container!.querySelector('.external-row')).toBeNull()
    const links = Array.from(container!.querySelectorAll<HTMLAnchorElement>('a[href^="/watch/"]')).map((link) => link.getAttribute('href'))
    expect(links.filter((href, index, all) => all.indexOf(href) === index)).toEqual(['/watch/p-2?experiment=RECO-1', '/watch/p-1?experiment=RECO-1'])
    expect(Array.from(container!.querySelectorAll('img')).map((img) => img.getAttribute('src'))).toContain('/media/videos/p-2/thumb')
    expect(text()).toContain('Platform two')
    expect(text()).toContain('1:05')
  })

  it('skips the videos completed on an earlier visit', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined({ completedVideoIds: [YT1], completedVideoCount: 1 }))
    vi.mocked(endpoints.rankResearchExperiment).mockResolvedValue({ slateId: 'slate-2', algorithmId: 'popularity', items: [{ videoId: YT2 }], fallback: false, warnings: [] })
    await renderAt('/experiment/RECO-1', user('participant'))
    const titles = Array.from(container!.querySelectorAll('.external-row strong')).map((node) => node.textContent)
    expect(titles).toEqual(['Second video'])
    expect(text()).toContain('Video 2')
  })

  it('shows the completion screen for a finished study', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined({ videoPhaseComplete: true, questionnaireSubmitted: true, completed: true, completedVideoCount: 2 }))
    await renderAt('/experiment/RECO-1', user('participant'))
    expect(text()).toContain('Study complete')
    expect(endpoints.rankResearchExperiment).not.toHaveBeenCalled()
  })

  it('resumes at the questionnaire and treats 409 QUESTIONNAIRE_ALREADY_SUBMITTED as completion', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined({ videoPhaseComplete: true, completedVideoCount: 2 }))
    vi.mocked(endpoints.submitResearchExperimentQuestionnaire).mockRejectedValue(
      new ApiError(409, 'QUESTIONNAIRE_ALREADY_SUBMITTED', 'This questionnaire has already been submitted for this participant.'),
    )
    await renderAt('/experiment/RECO-1', user('participant'))
    expect(text()).toContain('A few final questions')
    const radio = container!.querySelector<HTMLInputElement>('input[type="radio"][value="4"]')!
    await act(async () => radio.click())
    const submit = Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Submit'))!
    await act(async () => submit.click())
    await settle()
    const call = vi.mocked(endpoints.submitResearchExperimentQuestionnaire).mock.calls[0]!
    expect(call[1].submissionId).toMatch(/^questionnaire-/)
    expect(call[1].user).toEqual({ experimentId: 'exp-1', userId: PARTICIPANT_ID })
    expect(text()).toContain('Study complete')
  })

  it('asks for the participant identifier in manual-assignment studies and explains an unknown one', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ algorithmAssignmentMode: 'manual' }))
    const assign = vi.mocked(endpoints.assignResearchExperimentParticipant)
    assign.mockRejectedValueOnce(new ApiError(400, 'VALIDATION', 'Enter the participant identifier the research team gave you'))
    await renderAt('/experiment/RECO-1', user('participant'))
    expect(assign.mock.calls[0]).toEqual(['exp-1', {}])
    expect(text()).toContain('Participant ID')

    assign.mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', 'Unknown participant identifier'))
    const input = container!.querySelector<HTMLInputElement>('input')!
    await act(async () => setInputValue(input, 'P-9'))
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    await settle()
    expect(assign.mock.calls[1]).toEqual(['exp-1', { externalId: 'P-9' }])
    expect(text()).toContain('not part of the study')

    assign.mockResolvedValueOnce(joined({}, { participantId: 'P-1', externalId: 'P-1', assignmentSource: 'manual' }))
    await act(async () => setInputValue(container!.querySelector<HTMLInputElement>('input')!, 'P-1'))
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    await settle()
    expect(assign.mock.calls[2]).toEqual(['exp-1', { externalId: 'P-1' }])
    expect(vi.mocked(endpoints.rankResearchExperiment).mock.calls[0]![1]).toEqual({ participantId: 'P-1', limit: 2 })
  })
})

describe('ExperimentPage — owner preview (contract C13)', () => {
  beforeEach(() => {
    const owned = { ...payload({ status: 'draft' }), counts: { videos: 2, users: 0, interactions: 0, questionnaireResponses: 0, syntheticLlmCalls: 0, rankingEvents: 0 }, unavailableVideos: [] }
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([owned.experiment])
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(owned)
  })

  it('ranks in preview mode with the picked arm and records nothing', async () => {
    await renderAt('/experiment/RECO-1', user('researcher'))
    expect(text()).toContain('Owner preview')
    expect(text()).toContain('Nothing is recorded')
    expect(endpoints.assignResearchExperimentParticipant).not.toHaveBeenCalled()
    expect(endpoints.getResearchExperimentByCode).not.toHaveBeenCalled()
    expect(vi.mocked(endpoints.rankResearchExperiment).mock.calls[0]).toEqual(['RECO-1', { limit: 2, algorithmId: 'popularity', preview: true }, expect.anything()])

    const select = container!.querySelector<HTMLSelectElement>('.study-preview-bar select')!
    expect(Array.from(select.options).map((option) => option.value)).toEqual(['popularity', 'content-tags'])
    await act(async () => setInputValue(select, 'content-tags'))
    await settle()
    expect(vi.mocked(endpoints.rankResearchExperiment).mock.calls.at(-1)![1]).toEqual({ limit: 2, algorithmId: 'content-tags', preview: true })
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const ACK = { saved: true, interactionId: 'i', createdAt: 'now', completedVideoCount: 0, skippedVideoCount: 0, videoPhaseComplete: false }

function button(label: string): HTMLButtonElement {
  const found = Array.from(container!.querySelectorAll('button')).find((candidate) => candidate.textContent?.trim() === label)
  if (!found) throw new Error(`no button "${label}" in: ${text()}`)
  return found
}

describe('ExperimentPage — participant language (contract C20)', () => {
  it('renders the whole participant flow of a French study in French, with <html lang="fr">', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ participantLanguage: 'fr' }))
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined())
    await renderAt('/experiment/RECO-1', user('participant'))
    expect(document.documentElement.lang).toBe('fr')
    expect(text()).toContain('Vidéo 1 sur 2')
    expect(text()).toContain('Votre avis')
    expect(text()).toContain('Votre note')
    expect(text()).toContain('Vidéos de l’étude')
    expect(button('Précédent')).toBeTruthy()
    expect(button('Suivant')).toBeTruthy()
    // Rating options announce "3 sur 5"; nothing English is left in the flow.
    expect(container!.querySelector('input[type="radio"][aria-label="3 sur 5"]')).not.toBeNull()
    expect(text()).not.toMatch(/Your feedback|Previous|Video 1 of|Study videos/)
    await act(async () => root?.unmount())
    root = null
    expect(document.documentElement.lang).toBe('en')
  })

  it('asks for the participant ID and explains refusals in the study language', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ participantLanguage: 'de', algorithmAssignmentMode: 'manual' }))
    const assign = vi.mocked(endpoints.assignResearchExperimentParticipant)
    assign.mockRejectedValueOnce(new ApiError(400, 'VALIDATION', 'Enter the participant identifier the research team gave you'))
    await renderAt('/experiment/RECO-1', user('participant'))
    expect(text()).toContain('Teilnehmer-ID')
    assign.mockRejectedValueOnce(new ApiError(409, 'CONFLICT', 'That participant identifier is already bound to another account'))
    await act(async () => setInputValue(container!.querySelector<HTMLInputElement>('input')!, 'P-9'))
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    await settle()
    expect(text()).toContain('Diese Teilnehmer-ID wird bereits von einem anderen Konto verwendet')
  })
})

describe('ExperimentPage — study mode ignores query overrides and never invents an order', () => {
  it('ignores ?video=: the participant starts at the head of the server slate', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined())
    await renderAt(`/experiment/RECO-1?video=${YT1}`, user('participant'))
    expect(container!.querySelector('.external-title')?.textContent).toBe('Second video')
    const impression = vi.mocked(endpoints.appendResearchExperimentInteraction).mock.calls[0]![1].interaction
    expect(impression).toMatchObject({ videoId: YT2, rank: '1' })
  })

  it('shows a retry state (no local order, nothing recorded) when the participant ranking fails, and recovers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined())
      const rank = vi.mocked(endpoints.rankResearchExperiment)
      rank.mockRejectedValue(new ApiError(503, 'UNKNOWN', 'Service unavailable'))
      await renderAt('/experiment/RECO-1', user('participant'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      await settle()
      expect(text()).toContain('Your videos could not be loaded')
      expect(container!.querySelector('.external-row')).toBeNull()
      expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
      rank.mockResolvedValue({ slateId: 'slate-9', algorithmId: 'popularity', items: [{ videoId: YT1 }, { videoId: YT2 }], fallback: false, warnings: [] })
      await act(async () => button('Try again').click())
      await settle()
      expect(container!.querySelector('.external-title')?.textContent).toBe('First video')
    } finally {
      vi.useRealTimers()
    }
  })

  it('records one impression per (slate, video, position), even when the participant comes back to a video', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined())
    // "Select this video" completes a video, so the participant may move back and forth.
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ feedbackTypes: ['clicks'] }))
    await renderAt('/experiment/RECO-1', user('participant'))
    const select = async () => {
      await act(async () => button('Select this video').click())
      await settle()
    }
    await select()
    await act(async () => button('Next').click())
    await settle()
    await select()
    await act(async () => button('Previous').click())
    await settle()
    await act(async () => button('Next').click())
    await settle()
    const impressions = vi.mocked(endpoints.appendResearchExperimentInteraction).mock.calls
      .map((call) => call[1].interaction)
      .filter((interaction) => interaction.eventType === 'impression')
    expect(impressions.map((interaction) => [interaction.videoId, interaction.rank])).toEqual([[YT2, '1'], [YT1, '2']])
    expect(new Set(impressions.map((interaction) => interaction.interactionId)).size).toBe(2)
    expect(impressions.every((interaction) => /^impression-[0-9a-f]{32}$/.test(interaction.interactionId))).toBe(true)
  })

  it('asks for the watch requirement before moving on when the study configures no feedback (the server completion rule)', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined())
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ feedbackTypes: [] }))
    await renderAt('/experiment/RECO-1', user('participant'))
    const first = container!.querySelector('.external-title')?.textContent
    expect(text()).toContain('Keep watching to continue.')
    await act(async () => button('Next').click())
    await settle()
    expect(text()).toContain('Please watch the video for a moment before continuing.')
    expect(container!.querySelector('.external-title')?.textContent).toBe(first)
  })
})

describe('ExperimentPage — the end of the video list defers to the server progress (FINAL live check)', () => {
  async function finishList() {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined())
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ feedbackTypes: ['clicks'], endFormEnabled: false, questions: [] }))
    await renderAt('/experiment/RECO-1', user('participant'))
    await act(async () => button('Select this video').click())
    await settle()
    await act(async () => button('Next').click())
    await settle()
    await act(async () => button('Select this video').click())
    await settle()
    const last = Array.from(container!.querySelectorAll('button')).find((candidate) => /^(Finish|Continue)$/.test(candidate.textContent?.trim() ?? ''))
    if (!last) throw new Error(`no Finish/Continue button in: ${text()}`)
    await act(async () => last.click())
    await settle()
  }

  it('says "No more videos can be played" (never "Study complete") when the server phase is not complete', async () => {
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue({
      participantId: PARTICIPANT_ID, preview: false,
      progress: { completedVideoIds: [], completedVideoCount: 0, skippedVideoIds: [YT1, YT2], videoPhaseComplete: false, questionnaireSubmitted: false, completed: false },
    } as never)
    await finishList()
    await vi.waitFor(() => expect(text()).toContain('No more videos can be played'), { timeout: 3_000, interval: 20 })
    expect(text()).toContain('RECO-1')
    expect(text()).not.toContain('Study complete')
    expect(endpoints.getResearchExperimentProgress).toHaveBeenCalledWith('exp-1')
  })

  it('on a return visit with every video skipped, says so instead of "No videos available right now"', async () => {
    const notComplete = { completedVideoIds: [], completedVideoCount: 0, skippedVideoIds: [YT1, YT2], videoPhaseComplete: false, questionnaireSubmitted: false, completed: false }
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined(notComplete))
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue({ participantId: PARTICIPANT_ID, preview: false, progress: notComplete } as never)
    await renderAt('/experiment/RECO-1', user('participant'))
    await vi.waitFor(() => expect(text()).toContain('No more videos can be played'), { timeout: 3_000, interval: 20 })
    expect(text()).not.toContain('No videos available right now')
    expect(text()).toContain('0 videos watched, 2 videos could not be played.')
  })

  it('completes at once when the server agrees the video phase is complete', async () => {
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue({
      participantId: PARTICIPANT_ID, preview: false,
      progress: { completedVideoIds: [YT1, YT2], completedVideoCount: 2, skippedVideoIds: [], videoPhaseComplete: true, questionnaireSubmitted: false, completed: true },
    } as never)
    await finishList()
    await vi.waitFor(() => expect(text()).toContain('Study complete'), { timeout: 3_000, interval: 20 })
    expect(text()).not.toContain('No more videos can be played')
    expect(text()).not.toContain('All videos watched')
  })
})

/** Joining waits at most PROGRESS_DRAIN_TIMEOUT_MS for events still queued before it reads the progress. */
async function waitForJoinDrain() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, PROGRESS_DRAIN_TIMEOUT_MS + 100))
  })
  await settle()
}

describe('ExperimentPage — nothing is "complete" while data is still on this device', () => {
  it('waits for the outbox to drain before showing "Study complete"', async () => {
    // An event a previous page load could not deliver.
    const pending = deferred<typeof ACK>()
    vi.mocked(endpoints.appendResearchExperimentInteraction).mockReturnValue(pending.promise)
    localStorage.setItem('yeh.research.outbox.participant-1::interaction%3Aexp-1%3Aleft-over', JSON.stringify({
      v: 1, key: 'interaction:exp-1:left-over', kind: 'interaction', experimentId: 'exp-1', participantId: PARTICIPANT_ID,
      body: { user: { experimentId: 'exp-1', userId: PARTICIPANT_ID }, interaction: { interactionId: 'left-over' } },
      bytes: 100, attempts: 1, nextAttemptAt: 0, notBefore: 0, queuedAt: 1,
    }))
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined({ videoPhaseComplete: true, questionnaireSubmitted: true, completed: true, completedVideoCount: 2 }))
    await renderAt('/experiment/RECO-1', user('participant'))
    // Joining first waits (bounded) for the left-over event, so the progress it reads counts it (REVIEW-3 risk 7).
    expect(text()).toContain('Preparing your study…')
    await waitForJoinDrain()
    expect(text()).toContain('Saving your answers…')
    expect(text()).not.toContain('Study complete')
    await act(async () => pending.resolve(ACK))
    await settle()
    expect(text()).toContain('Study complete')
  })

  it('offline: says the answers are not saved yet (with a retry) and completes by itself once back online', async () => {
    vi.mocked(endpoints.appendResearchExperimentInteraction).mockResolvedValue(ACK)
    localStorage.setItem('yeh.research.outbox.participant-1::interaction%3Aexp-1%3Aoffline-rating', JSON.stringify({
      v: 1, key: 'interaction:exp-1:offline-rating', kind: 'interaction', experimentId: 'exp-1', participantId: PARTICIPANT_ID,
      body: { user: { experimentId: 'exp-1', userId: PARTICIPANT_ID }, interaction: { interactionId: 'offline-rating' } },
      bytes: 100, attempts: 1, nextAttemptAt: 0, notBefore: 0, queuedAt: 1,
    }))
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined({ videoPhaseComplete: true, questionnaireSubmitted: true, completed: true, completedVideoCount: 2 }))
    online = false
    await renderAt('/experiment/RECO-1', user('participant'))
    expect(text()).toContain('Your answers are not saved yet')
    expect(text()).toContain('You are offline. Your answers are saved on this device')
    expect(button('Try again')).toBeTruthy()
    expect(text()).not.toContain('Study complete')
    online = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    await settle()
    expect(text()).toContain('Study complete')
    expect(endpoints.appendResearchExperimentInteraction).toHaveBeenCalledTimes(1)
  })

  it('sends the questionnaire only after the earlier events reached the server', async () => {
    const rating = deferred<typeof ACK>()
    vi.mocked(endpoints.appendResearchExperimentInteraction).mockReturnValue(rating.promise)
    localStorage.setItem('yeh.research.outbox.participant-1::interaction%3Aexp-1%3Alast-rating', JSON.stringify({
      v: 1, key: 'interaction:exp-1:last-rating', kind: 'interaction', experimentId: 'exp-1', participantId: PARTICIPANT_ID,
      body: { user: { experimentId: 'exp-1', userId: PARTICIPANT_ID }, interaction: { interactionId: 'last-rating' } },
      bytes: 100, attempts: 1, nextAttemptAt: 0, notBefore: 0, queuedAt: 1,
    }))
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined({ videoPhaseComplete: true, completedVideoCount: 2 }))
    vi.mocked(endpoints.submitResearchExperimentQuestionnaire).mockResolvedValue({ responses: [] })
    await renderAt('/experiment/RECO-1', user('participant'))
    await waitForJoinDrain()
    await act(async () => container!.querySelector<HTMLInputElement>('input[type="radio"][value="4"]')!.click())
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    await settle()
    expect(text()).toContain('Saving your earlier answers…')
    expect(endpoints.submitResearchExperimentQuestionnaire).not.toHaveBeenCalled()
    await act(async () => rating.resolve(ACK))
    await settle()
    expect(endpoints.submitResearchExperimentQuestionnaire).toHaveBeenCalledTimes(1)
    expect(text()).toContain('Study complete')
  })

  it('keeps offline questionnaire answers on the device and completes once they are delivered', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined({ videoPhaseComplete: true, completedVideoCount: 2 }))
    vi.mocked(endpoints.submitResearchExperimentQuestionnaire).mockResolvedValue({ responses: [] })
    await renderAt('/experiment/RECO-1', user('participant'))
    online = false
    await act(async () => container!.querySelector<HTMLInputElement>('input[type="radio"][value="2"]')!.click())
    await act(async () => container!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    // Offline: the participant is told at once that the answers are kept on this device.
    await vi.waitFor(() => expect(text()).toContain('Your answers could not be sent yet'), { timeout: 2_000, interval: 20 })
    expect(endpoints.submitResearchExperimentQuestionnaire).not.toHaveBeenCalled()
    expect(Object.keys(localStorage).some((key) => key.includes('questionnaire'))).toBe(true)
    online = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    await vi.waitFor(() => expect(text()).toContain('Study complete'), { timeout: 5_000, interval: 20 })
    expect(vi.mocked(endpoints.submitResearchExperimentQuestionnaire).mock.calls[0]![1].responses).toEqual([{ questionId: 'q1', answerText: '', answerValue: 2 }])
  })
})

describe('ExperimentPage — owner preview keeps a clearly labelled fallback', () => {
  beforeEach(() => {
    const owned = { ...payload({ status: 'draft' }), counts: { videos: 2, users: 0, interactions: 0, questionnaireResponses: 0, syntheticLlmCalls: 0, rankingEvents: 0 }, unavailableVideos: [] }
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([owned.experiment])
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(owned)
  })

  it('shows the dataset order with a preview diagnostic when the preview ranking fails', async () => {
    vi.mocked(endpoints.rankResearchExperiment).mockRejectedValue(new ApiError(400, 'VALIDATION', 'bad arm'))
    await renderAt('/experiment/RECO-1', user('researcher'))
    expect(text()).toContain('Preview diagnostics')
    expect(text()).toContain('preview only')
    expect(container!.querySelector('.external-title')?.textContent).toBe('First video')
    // A single preview banner (the study's preview bar), no second layout banner.
    expect(container!.querySelectorAll('.study-preview-bar')).toHaveLength(1)
  })
})

describe('ExperimentPage — informed consent before the first join', () => {
  const CONSENT = 'Étude menée par le laboratoire Exemple.\nVos réponses servent uniquement à la recherche.'
  const HASH = 'a'.repeat(64)
  const consentStudy = (overrides: Partial<ExperimentDraft> = {}) =>
    payload({ participantLanguage: 'fr', consentText: CONSENT, consentTextHash: HASH, ...overrides })

  function checkbox(): HTMLInputElement {
    return container!.querySelector<HTMLInputElement>('.study-consent__agree input')!
  }
  function button(label: string): HTMLButtonElement {
    return Array.from(container!.querySelectorAll('button')).find((node) => node.textContent === label)!
  }

  it('shows the researcher\'s text in the study language and joins only after "I agree"', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(consentStudy())
    const assign = vi.mocked(endpoints.assignResearchExperimentParticipant)
    assign.mockRejectedValueOnce(new ApiError(409, 'CONSENT_REQUIRED', 'This study asks for your consent before you take part.'))
    assign.mockResolvedValue(joined())
    await renderAt('/experiment/RECO-1', user('participant'))

    expect(text()).toContain('Informations sur l’étude et consentement')
    expect(container!.querySelector('.study-consent__text')?.textContent).toBe(CONSENT)
    expect(container!.querySelector('a[href="/privacy?lang=fr"]')?.textContent).toBe('politique de confidentialité')
    // Nothing is recorded or ranked before the agreement.
    expect(endpoints.rankResearchExperiment).not.toHaveBeenCalled()
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
    const agree = button('Accepter et continuer')
    expect(agree.disabled).toBe(true)
    await act(async () => checkbox().click())
    expect(agree.disabled).toBe(false)
    await act(async () => agree.click())
    await settle()

    expect(assign.mock.calls).toEqual([['exp-1', {}], ['exp-1', { consentTextHash: HASH }]])
    expect(endpoints.rankResearchExperiment).toHaveBeenCalled()
    expect(text()).not.toContain('Informations sur l’étude et consentement')
  })

  it('leaves without storing anything when the participant declines, and lets them read again', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(consentStudy())
    const assign = vi.mocked(endpoints.assignResearchExperimentParticipant)
    assign.mockRejectedValue(new ApiError(409, 'CONSENT_REQUIRED', 'consent'))
    await renderAt('/experiment/RECO-1', user('participant'))
    await act(async () => button('Je ne souhaite pas participer').click())
    await settle()

    expect(text()).toContain('Vous avez choisi de ne pas participer')
    expect(text()).toContain('Rien vous concernant n’a été enregistré pour cette étude.')
    expect(assign).toHaveBeenCalledTimes(1)
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
    expect(Object.keys(localStorage).filter((key) => key.startsWith('yeh.research.'))).toEqual([])
    await act(async () => button('Relire les informations').click())
    expect(text()).toContain('Informations sur l’étude et consentement')
  })

  it('reloads the study and asks again when the text changed meanwhile', async () => {
    const study = vi.mocked(endpoints.getResearchExperimentByCode)
    study.mockResolvedValueOnce(consentStudy())
    study.mockResolvedValue(consentStudy({ consentText: `${CONSENT}\nVersion 2`, consentTextHash: 'b'.repeat(64) }))
    const assign = vi.mocked(endpoints.assignResearchExperimentParticipant)
    // The server's view: version 1 was replaced by version 2 before the participant agreed.
    assign.mockImplementation(async (_id, body) => {
      if (body?.consentTextHash === 'b'.repeat(64)) return joined()
      if (body?.consentTextHash === HASH) throw new ApiError(409, 'CONSENT_CHANGED', 'changed')
      throw new ApiError(409, 'CONSENT_REQUIRED', 'consent')
    })
    await renderAt('/experiment/RECO-1', user('participant'))
    await act(async () => checkbox().click())
    await act(async () => button('Accepter et continuer').click())
    await settle()

    expect(study.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(text()).toContain('Les informations sur l’étude ont été mises à jour.')
    expect(container!.querySelector('.study-consent__text')?.textContent).toContain('Version 2')
    // The earlier agreement is not reused for the new text.
    expect(checkbox().checked).toBe(false)
    await act(async () => checkbox().click())
    await act(async () => button('Accepter et continuer').click())
    await settle()
    expect(assign.mock.calls.at(-1)).toEqual(['exp-1', { consentTextHash: 'b'.repeat(64) }])
    // The agreement to the old text was sent once, never again.
    expect(assign.mock.calls.filter(([, body]) => body?.consentTextHash === HASH)).toHaveLength(1)
    expect(endpoints.rankResearchExperiment).toHaveBeenCalled()
  })
})

describe('ExperimentPage — completion URL (the recruitment platform\'s completion link)', () => {
  const COMPLETION_URL = 'https://app.prolific.com/submissions/complete?cc=ABC123&pid={externalId}&sid={participantId}'
  /** The participant's own link, as the server fills it in once the study is completed. */
  const filledIn = (externalId: string) => `https://app.prolific.com/submissions/complete?cc=ABC123&pid=${externalId}&sid=${PARTICIPANT_ID}`
  const COMPLETED = { videoPhaseComplete: true, questionnaireSubmitted: true, completed: true, completedVideoCount: 2 }
  const assign = vi.fn()
  const originalNavigation = { ...completionNavigation }

  beforeEach(() => {
    assign.mockReset()
    completionNavigation.assign = assign
    completionNavigation.delayMs = 60
    // The participant payload only says there is a completion URL (it usually holds the recruitment platform's code).
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ hasCompletionUrl: true }))
  })
  afterEach(() => {
    Object.assign(completionNavigation, originalNavigation)
  })

  const wait = (ms: number) => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
  const progressAnswer = (progress: Record<string, unknown>, completionUrl = '') => ({
    participantId: PARTICIPANT_ID,
    preview: false,
    completionUrl,
    progress: { completedVideoIds: [], completedVideoCount: 0, skippedVideoIds: [], skippedVideoCount: 0, videoPhaseComplete: false, questionnaireSubmitted: false, completed: false, ...progress },
  }) as never

  it('offers "Return to <host>" once the server confirms completion, then goes to the link the server gave by itself', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined(COMPLETED, { externalId: 'PRO 42/x' }))
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progressAnswer(COMPLETED, filledIn('PRO%2042%2Fx')))
    await renderAt('/experiment/RECO-1', user('participant'))
    expect(text()).toContain('Study complete')
    expect(button('Return to app.prolific.com')).toBeTruthy()
    expect(text()).toContain('You will be taken back to app.prolific.com in 5 seconds')
    await wait(120)
    expect(assign).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith(filledIn('PRO%2042%2Fx'))
  })

  it('stays when the participant asks to, and the button still works', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined(COMPLETED))
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progressAnswer(COMPLETED, filledIn('')))
    await renderAt('/experiment/RECO-1', user('participant'))
    await act(async () => button('Stay on this page').click())
    await wait(120)
    expect(assign).not.toHaveBeenCalled()
    expect(text()).toContain('You are staying on this page')
    await act(async () => button('Return to app.prolific.com').click())
    expect(assign).toHaveBeenCalledWith(filledIn(''))
  })

  it('never redirects while the server does not say the study is completed', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined(COMPLETED))
    // Even a link next to an incomplete progress is not followed.
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progressAnswer({ videoPhaseComplete: true, completedVideoCount: 2 }, filledIn('')))
    await renderAt('/experiment/RECO-1', user('participant'))
    await wait(120)
    expect(text()).toContain('Study complete')
    expect(text()).not.toContain('Return to')
    expect(assign).not.toHaveBeenCalled()

    // The progress cannot be read (offline): no redirect either, and a retry.
    await act(async () => root?.unmount())
    container?.remove()
    resetStudyJoins()
    vi.mocked(endpoints.getResearchExperimentProgress).mockRejectedValue(new Error('offline'))
    await renderAt('/experiment/RECO-1', user('participant'))
    await wait(120)
    expect(text()).toContain('We could not confirm the end of the study with the server.')
    expect(assign).not.toHaveBeenCalled()
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progressAnswer(COMPLETED, filledIn('')))
    await act(async () => button('Try again').click())
    await settle()
    expect(button('Return to app.prolific.com')).toBeTruthy()
  })

  it('stays without a link: completed but no URL any more, or a link that is not https', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined(COMPLETED))
    for (const link of ['', 'javascript:alert(1)', 'http://app.prolific.com/submissions/complete?cc=ABC123']) {
      vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progressAnswer(COMPLETED, link))
      await renderAt('/experiment/RECO-1', user('participant'))
      await wait(120)
      expect(text(), link).toContain('Study complete')
      expect(text(), link).not.toContain('Return to')
      expect(text(), link).toContain('Back to studies')
      await act(async () => root?.unmount())
      container?.remove()
      resetStudyJoins()
    }
    expect(assign).not.toHaveBeenCalled()
  })

  it('does not ask the server for a link when the study has no completion URL', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload())
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined(COMPLETED))
    vi.mocked(endpoints.getResearchExperimentProgress).mockClear()
    await renderAt('/experiment/RECO-1', user('participant'))
    await wait(120)
    expect(text()).toContain('Study complete')
    expect(text()).toContain('Back to studies')
    expect(endpoints.getResearchExperimentProgress).not.toHaveBeenCalled()
  })

  it('does not redirect before the end of the study', async () => {
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined())
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progressAnswer(COMPLETED))
    await renderAt('/experiment/RECO-1', user('participant'))
    await wait(120)
    expect(text()).toContain('Video 1 of 2')
    expect(text()).not.toContain('Return to')
    expect(assign).not.toHaveBeenCalled()
  })

  it('speaks the study language', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ hasCompletionUrl: true, participantLanguage: 'fr' }))
    vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue(joined(COMPLETED))
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progressAnswer(COMPLETED, filledIn('')))
    completionNavigation.delayMs = 60_000
    await renderAt('/experiment/RECO-1', user('participant'))
    expect(text()).toContain('Étude terminée')
    expect(button('Retourner sur app.prolific.com')).toBeTruthy()
    expect(button('Rester sur cette page')).toBeTruthy()
  })

  it('names the URL in the owner\'s preview but never leaves for it', async () => {
    const owned = { ...payload({ status: 'draft', completionUrl: COMPLETION_URL }), counts: { videos: 2, users: 0, interactions: 0, questionnaireResponses: 0, syntheticLlmCalls: 0, rankingEvents: 0 }, unavailableVideos: [] }
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([owned.experiment])
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(owned)
    writeSessionFlag(experimentVideoPhaseSessionKey('exp-1', 'preview'))
    writeSessionFlag(experimentQuestionnaireSessionKey('exp-1', 'preview'))
    await renderAt('/experiment/RECO-1?preview=1', user('researcher'))
    expect(text()).toContain('Preview complete')
    expect(text()).toContain(COMPLETION_URL)
    await wait(120)
    expect(assign).not.toHaveBeenCalled()
    expect(endpoints.getResearchExperimentProgress).not.toHaveBeenCalled()
  })
})
