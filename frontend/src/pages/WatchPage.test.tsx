// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadParticipantStrings } from '../lib/i18n/participant'
import * as endpoints from '../api/endpoints'
import type { User, VideoFull } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import type { ExperimentDraft, ExperimentVideoSummaryRow } from '../lib/experiments'
import { resetParticipantOutbox } from '../lib/experiments/outbox'
import { resetStudyJoins } from '../lib/studySession'
import { rememberStudySlate, resetStudySlates } from '../lib/studySlates'
import WatchPage from './WatchPage'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/endpoints', () => ({
  appendResearchExperimentInteraction: vi.fn(),
  assignResearchExperimentParticipant: vi.fn(),
  getComments: vi.fn(),
  getRelated: vi.fn(),
  getResearchExperimentByCode: vi.fn(),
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

const PARTICIPANT_ID = 'p-0123456789abcdef0123'
const participant: User = { id: 'participant-1', email: 'p@example.com', handle: 'participant_x', displayName: 'Participant', description: '', avatarColor: '#000', accountType: 'participant', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null }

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

function row(videoId: string, title: string, position: number): ExperimentVideoSummaryRow {
  return {
    experimentId: 'exp-1', videoId, source: 'platform', sourceId: videoId, title, url: '', providerUrl: '', thumbnailUrl: '',
    description: '', channelTitle: 'Study channel', publishedAt: '2026-01-01T00:00:00.000Z', durationSeconds: 30, viewCount: '1200', likeCount: '', commentCount: '', tags: '',
    enrichmentStatus: 'complete', enrichedAt: '', enrichmentError: '', datasetName: 'set', position, playable: true,
  }
}

function payload(overrides: Partial<ExperimentDraft> = {}) {
  const experiment = {
    id: 'exp-1', code: 'RECO-1', name: 'Platform study', status: 'published', experimentPurpose: 'recommender', trainingVideoSelection: 'random',
    trainingVideoIds: '', participantInstructions: '', consentText: '', consentTextHash: '', completionUrl: '', datasetMode: 'existing', datasetName: 'set', videoIds: '', interactions: '', metadata: '',
    videoFormat: 'long', userIds: '', participantMode: 'openCode', participantEmails: [], openRouterModel: '', syntheticPersonas: [],
    syntheticSystemPrompt: '', syntheticChoicePrompt: '', syntheticDecisionPrompt: '', syntheticQuestionnairePrompt: '', algorithms: ['popularity'],
    publishedAlgorithms: [], algorithmAssignmentMode: 'roundRobin', customAlgorithmName: '', customAlgorithmCode: '', customAlgorithmMode: 'function',
    customProjectFiles: {}, customProjectEnvironmentId: '', participantLanguage: 'en', preFilterMethods: [], postFilterMethods: [],
    customPreFilterName: '', customPreFilterCode: '', customPostFilterName: '', customPostFilterCode: '', shareAlgorithm: false,
    trainBeforeStart: false, warmupInteractions: 0, warmupVideoIds: '', warmupMinWatchSeconds: 5, feedbackTypes: ['rating'], interactionDepth: 2,
    recommendationLimit: 5, endFormEnabled: false, questions: [], shareData: false, shareDataOnPublish: false, participantCount: 0, syncVersion: 1,
    createdAt: 'x', updatedAt: 'x', ...overrides,
  } as ExperimentDraft
  return {
    experiment,
    database: {
      experiment: { id: 'exp-1', code: 'RECO-1', name: experiment.name, status: 'published' as const, datasetMode: 'existing' as const, videoFormat: 'long' as const, preFilterMethods: [], postFilterMethods: [], customPreFilterName: '', customPostFilterName: '', createdAt: 'x', updatedAt: 'x' },
      videos: [row('vid-1', 'Platform one', 0), row('vid-2', 'Platform two', 1), row('vid-3', 'Platform three', 2)],
      algorithms: [],
      feedbackQuestions: [],
    },
  }
}

function fullVideo(id: string): VideoFull {
  return {
    id, title: `Live ${id}`, description: 'A description', tags: ['tag'], likeCount: 999, dislikeCount: 5, commentCount: 12, visibility: 'public',
    streamUrl: `/media/${id}.mp4`, myReaction: 'none', thumbnailUrl: null, durationSec: 30, viewCount: 777_777, publishedAt: '2026-01-01T00:00:00.000Z',
    channel: { id: 'c-1', handle: 'someone', displayName: 'Someone', avatarColor: '#123', subscriberCount: 42, isSubscribed: false },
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

async function renderWatch(entry: { pathname: string; search: string; state?: unknown }) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={auth(participant)}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/watch/:id" element={<WatchPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    )
  })
  await settle()
}

function text(): string {
  return container?.textContent ?? ''
}

function impressions() {
  return vi.mocked(endpoints.appendResearchExperimentInteraction).mock.calls
    .map((call) => call[1].interaction)
    .filter((interaction) => interaction.eventType === 'impression')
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
  resetStudySlates()
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('yeh.activeAccountId', participant.id)
  vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload())
  vi.mocked(endpoints.assignResearchExperimentParticipant).mockResolvedValue({
    participantId: PARTICIPANT_ID, externalId: '', algorithmId: 'popularity', assignmentSource: 'single',
    progress: { completedVideoIds: [], completedVideoCount: 0, skippedVideoIds: [], videoPhaseComplete: false, questionnaireSubmitted: false, completed: false },
    completionUrl: '',
    ownerParticipant: false,
  })
  vi.mocked(endpoints.getVideo).mockImplementation(async (id: string) => fullVideo(id))
  vi.mocked(endpoints.rankResearchExperiment).mockResolvedValue({ slateId: 'related-slate', algorithmId: 'popularity', items: [{ videoId: 'vid-3' }, { videoId: 'vid-2' }], fallback: false, warnings: [] })
  vi.mocked(endpoints.appendResearchExperimentInteraction).mockResolvedValue({ saved: true, interactionId: 'i', createdAt: 'now', completedVideoCount: 0, skippedVideoCount: 0, videoPhaseComplete: false })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('WatchPage in a study (study-mode shell)', () => {
  it('hides the platform chrome, shows only the study slate and records the verified slate position', async () => {
    rememberStudySlate('RECO-1', 'home-slate', ['vid-2', 'vid-1'])
    await renderWatch({ pathname: '/watch/vid-1', search: '?experiment=RECO-1', state: { studySlate: { slateId: 'home-slate', rank: 2 } } })
    // No comments, reactions, subscriptions, sharing, channel or tag links, no live counters.
    expect(container!.querySelector('a[href^="/channel/"]')).toBeNull()
    expect(container!.querySelector('a[href^="/search"]')).toBeNull()
    expect(container!.querySelector('[aria-label="Like this video"]')).toBeNull()
    expect(text()).not.toMatch(/Subscribe|Share|Comments|42 subscribers|777/)
    expect(text()).toContain('1.2K views')
    // The study's own snapshot of the channel, not the live platform channel.
    expect(text()).toContain('Study channel')
    expect(text()).not.toContain('Someone')
    expect(endpoints.getRelated).not.toHaveBeenCalled()
    expect(endpoints.postView).not.toHaveBeenCalled()
    // The related list is the server slate of study videos, carrying its own slate context.
    const related = Array.from(container!.querySelectorAll('.watch-sidebar .video-card__title')).map((node) => node.textContent)
    expect(related).toEqual(['Platform three', 'Platform two'])
    expect(vi.mocked(endpoints.rankResearchExperiment).mock.calls[0]![1]).toMatchObject({ participantId: PARTICIPANT_ID, sourceVideoId: 'vid-1' })
    // Two impression sets, never mixed (REVIEW-3 C5): the watched video in the slate it was picked
    // from (its id, position and videos), and the related list under its own slate id.
    const watched = impressions().find((row) => JSON.parse(row.metadata).role === 'watched')
    const relatedList = impressions().find((row) => JSON.parse(row.metadata).role === 'related_list')
    expect(watched).toMatchObject({ videoId: 'vid-1', rank: '2', recommendationSetId: 'home-slate', recommendedVideoIds: 'vid-2|vid-1' })
    expect(relatedList).toMatchObject({ videoId: 'vid-1', rank: '', recommendationSetId: 'related-slate', recommendedVideoIds: 'vid-3|vid-2' })
    expect(JSON.parse(relatedList!.metadata)).toMatchObject({ sourceVideoId: 'vid-1' })
    expect(impressions()).toHaveLength(2)
  })

  it('ignores ?rank= and any slate context this tab never received', async () => {
    rememberStudySlate('RECO-1', 'home-slate', ['vid-1', 'vid-2'])
    await renderWatch({ pathname: '/watch/vid-1', search: '?experiment=RECO-1&rank=7', state: { studySlate: { slateId: 'forged', rank: 1 } } })
    // No verified origin: no "watched" row (it would claim a position from a slate this account never got).
    expect(impressions().map((row) => JSON.parse(row.metadata).role)).toEqual(['related_list'])
    expect(impressions()[0]).toMatchObject({ videoId: 'vid-1', rank: '', recommendationSetId: 'related-slate' })
  })

  it('does not let a participant open a study video none of their slates offered', async () => {
    await renderWatch({ pathname: '/watch/vid-3', search: '?experiment=RECO-1' })
    expect(text()).toContain('This video is not part of your study')
    expect(endpoints.rankResearchExperiment).not.toHaveBeenCalled()
    expect(endpoints.appendResearchExperimentInteraction).not.toHaveBeenCalled()
    // A watch link never joins the study by itself (no assignment, no round-robin slot; REVIEW-3 risk 10).
    expect(endpoints.assignResearchExperimentParticipant).not.toHaveBeenCalled()
    expect(container!.querySelector('a[href="/experiment/RECO-1"]')).not.toBeNull()
  })

  it('opens a study video offered in another tab of the same account (slates are shared, REVIEW-3 risk 8)', async () => {
    rememberStudySlate('RECO-1', 'home-slate', ['vid-2', 'vid-1'])
    // A new tab: nothing in memory or in sessionStorage, the navigation state is lost.
    resetStudySlates()
    sessionStorage.clear()
    await renderWatch({ pathname: '/watch/vid-1', search: '?experiment=RECO-1' })
    expect(text()).not.toContain('This video is not part of your study')
    expect(endpoints.rankResearchExperiment).toHaveBeenCalled()
  })

  it('speaks the study language', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ participantLanguage: 'nl' }))
    rememberStudySlate('RECO-1', 'home-slate', ['vid-1'])
    await renderWatch({ pathname: '/watch/vid-1', search: '?experiment=RECO-1', state: { studySlate: { slateId: 'home-slate', rank: 1 } } })
    expect(document.documentElement.lang).toBe('nl')
    expect(text()).toContain('Voortgang van het onderzoek')
    expect(text()).toContain('0 van 2 video’s voltooid')
    expect(text()).toContain('Uw beoordeling')
  })
})

/** Plays the page's <video> for `ms` of attentive time (fake interval + performance clock). */
async function playFor(ms: number) {
  const video = container!.querySelector('video')!
  await act(async () => {
    video.dispatchEvent(new Event('playing'))
  })
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
}

describe('WatchPage view count (outside studies)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.mocked(endpoints.getVideo).mockImplementation(async (id: string) => ({ ...fullVideo(id), viewCount: 41 }))
    vi.mocked(endpoints.getRelated).mockResolvedValue([])
    vi.mocked(endpoints.getComments).mockResolvedValue({ items: [], nextCursor: null })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shows the new view at once, keeps it when the server counted it, and never refetches the video for it', async () => {
    vi.mocked(endpoints.postView).mockResolvedValue({ counted: true })
    await renderWatch({ pathname: '/watch/vid-9', search: '' })
    expect(text()).toContain('41 views')
    await playFor(2_100)
    expect(text()).toContain('42 views')
    await settle()
    expect(endpoints.postView).toHaveBeenCalledTimes(1)
    expect(endpoints.postView).toHaveBeenCalledWith('vid-9')
    expect(text()).toContain('42 views')
    expect(endpoints.getVideo).toHaveBeenCalledTimes(1)
    // Pausing and playing again does not post (or count) a second view.
    await act(async () => container!.querySelector('video')!.dispatchEvent(new Event('pause')))
    await playFor(5_000)
    await settle()
    expect(endpoints.postView).toHaveBeenCalledTimes(1)
    expect(text()).toContain('42 views')
  })

  it('reverts the optimistic view when the server did not count it (already counted in this window)', async () => {
    vi.mocked(endpoints.postView).mockResolvedValue({ counted: false })
    await renderWatch({ pathname: '/watch/vid-9', search: '' })
    await playFor(2_100)
    await settle()
    expect(text()).toContain('41 views')
  })

  it('reverts the optimistic view when the request failed', async () => {
    vi.mocked(endpoints.postView).mockRejectedValue(new Error('offline'))
    await renderWatch({ pathname: '/watch/vid-9', search: '' })
    await playFor(2_100)
    await settle()
    expect(endpoints.postView).toHaveBeenCalledTimes(1)
    expect(text()).toContain('41 views')
  })
})

describe('WatchPage study watch requirement (STUDY_COMPLETION)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    rememberStudySlate('RECO-1', 'home-slate', ['vid-1'])
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function watchEvents() {
    return vi.mocked(endpoints.appendResearchExperimentInteraction).mock.calls
      .map((call) => call[1].interaction)
      .filter((interaction) => interaction.eventType === 'watch_time')
  }

  it('requires the 1.5 s study threshold when the study configures no feedback, and records the duration it capped with', async () => {
    vi.mocked(endpoints.getResearchExperimentByCode).mockResolvedValue(payload({ feedbackTypes: [] }))
    await renderWatch({ pathname: '/watch/vid-1', search: '?experiment=RECO-1', state: { studySlate: { slateId: 'home-slate', rank: 1 } } })
    expect(text()).toContain('Keep watching to continue.')
    await playFor(1_600)
    // The study threshold (1.5 s), not the 2 s platform-view threshold.
    expect(text()).toContain('Watch requirement met.')
    expect(endpoints.postView).not.toHaveBeenCalled()
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'))
    })
    await settle()
    const [event] = watchEvents()
    expect(event).toBeDefined()
    expect(Number(event!.watchTimeMs)).toBeGreaterThanOrEqual(1_500)
    expect(JSON.parse(event!.metadata)).toMatchObject({ feedbackType: 'implicit', mediaDurationMs: 30_000 })
  })

  it('records no watch_time when the study only asks for a rating', async () => {
    await renderWatch({ pathname: '/watch/vid-1', search: '?experiment=RECO-1', state: { studySlate: { slateId: 'home-slate', rank: 1 } } })
    expect(text()).not.toContain('Keep watching to continue.')
    await playFor(3_000)
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'))
    })
    await settle()
    expect(watchEvents()).toEqual([])
  })
})
