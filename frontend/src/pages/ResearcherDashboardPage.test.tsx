// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import type { ExperimentDraft } from '../lib/experiments'
import ResearcherDashboardPage from './ResearcherDashboardPage'
import RankingOutcomePanel from './dashboard/RankingOutcomePanel'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getResearchCapabilities: vi.fn(),
  getResearchEnvironments: vi.fn(),
  getResearchRankingSummary: vi.fn(),
  getSharedResearchDatasets: vi.fn(),
  listAllMyResearchExperiments: vi.fn(),
  patchResearchExperiment: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const researcher: User = {
  id: 'researcher-1', email: 'r@example.com', handle: 'r', displayName: 'R', description: '', avatarColor: '#000', accountType: 'researcher', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null,
}

function auth(): AuthContextValue {
  return {
    user: researcher,
    accountProfile: { accountType: 'researcher' },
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
    id: 'exp-1', researcherId: researcher.id, code: 'RECO-1', name: 'Recommendation study', status: 'published',
    experimentPurpose: 'recommender', trainingVideoSelection: 'random', trainingVideoIds: '', participantInstructions: '', consentText: '', consentTextHash: '', completionUrl: '',
    datasetMode: 'videoIds', datasetName: 'set', videoIds: '', interactions: '', metadata: '', videoFormat: 'long', userIds: '',
    participantMode: 'openCode', participantEmails: [], openRouterModel: '', syntheticPersonas: [], syntheticSystemPrompt: '',
    syntheticChoicePrompt: '', syntheticDecisionPrompt: '', syntheticQuestionnairePrompt: '', algorithms: ['popularity'],
    publishedAlgorithms: [], algorithmAssignmentMode: 'roundRobin', customAlgorithmName: '', customAlgorithmCode: '',
    customAlgorithmMode: 'function', customProjectFiles: {}, customProjectEnvironmentId: '', participantLanguage: 'en',
    preFilterMethods: [], postFilterMethods: [], customPreFilterName: '', customPreFilterCode: '', customPostFilterName: '',
    customPostFilterCode: '', shareAlgorithm: false, trainBeforeStart: false, warmupInteractions: 0, warmupVideoIds: '',
    warmupMinWatchSeconds: 5, feedbackTypes: ['rating'], interactionDepth: 2, recommendationLimit: 5, endFormEnabled: false,
    questions: [], shareData: true, shareDataOnPublish: true, participantCount: 3, syncVersion: 4,
    createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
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

async function render(node: ReactNode) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={auth()}>
        <MemoryRouter initialEntries={['/researcher']}>{node}</MemoryRouter>
      </AuthContext.Provider>,
    )
  })
  await settle()
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(container!.querySelectorAll<HTMLButtonElement>('button')).find((candidate) => candidate.textContent?.trim() === label)
  if (!found) throw new Error(`No button "${label}" in: ${(container?.textContent ?? '').slice(0, 300)}`)
  return found
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  })
  await settle()
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  vi.mocked(endpoints.getSharedResearchDatasets).mockResolvedValue({ items: [], nextCursor: null })
  vi.mocked(endpoints.getResearchEnvironments).mockResolvedValue({ items: [], usage: { environments: 0, totalBytes: 0, computeSecondsToday: 0 } } as unknown as Awaited<ReturnType<typeof endpoints.getResearchEnvironments>>)
  vi.mocked(endpoints.getResearchCapabilities).mockResolvedValue({
    emailDelivery: false,
    pythonProjects: false,
    environments: { maxEnvironments: 3, maxTotalBytes: 1, maxEnvironmentBytes: 1, dailyComputeSeconds: 1 },
  } as Awaited<ReturnType<typeof endpoints.getResearchCapabilities>>)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
  vi.restoreAllMocks()
})

describe('explicit status actions on the dashboard', () => {
  it('unpublishes after confirmation, withdrawing the shared dataset in the same PATCH', async () => {
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([experiment()])
    vi.mocked(endpoints.patchResearchExperiment).mockResolvedValue({ experiment: experiment({ status: 'draft', shareData: false, syncVersion: 5 }) })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    await render(<ResearcherDashboardPage />)

    await click(button('Unpublish'))
    expect(confirm.mock.calls[0]![0]).toContain('Its shared dataset is removed from the library.')
    expect(endpoints.patchResearchExperiment).toHaveBeenCalledWith('exp-1', { status: 'draft', shareData: false, shareAlgorithm: undefined })
    expect(button('Archive')).toBeTruthy()
    expect(() => button('Unpublish')).toThrow()
  })

  it('does nothing when the researcher cancels, and restores an archived study as a draft', async () => {
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([experiment({ status: 'archived', shareData: false })])
    vi.mocked(endpoints.patchResearchExperiment).mockResolvedValue({ experiment: experiment({ status: 'draft', shareData: false }) })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await render(<ResearcherDashboardPage />)

    await click(button('Restore as draft'))
    expect(endpoints.patchResearchExperiment).not.toHaveBeenCalled()
    await click(button('Restore as draft'))
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(endpoints.patchResearchExperiment).toHaveBeenCalledWith('exp-1', { status: 'draft', shareData: undefined, shareAlgorithm: undefined })
  })
})

describe('dataset sharing on the dashboard', () => {
  it('offers "Share data" on published studies only (a draft cannot share; the server refuses it)', async () => {
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([experiment({ status: 'draft', shareData: false })])
    await render(<ResearcherDashboardPage />)
    expect(() => button('Share data')).toThrow()
    expect(endpoints.patchResearchExperiment).not.toHaveBeenCalled()
  })

  it('shows the sharing choice saved with a draft (applied by the server when it is published)', async () => {
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([experiment({ status: 'draft', shareData: false, shareDataOnPublish: true })])
    await render(<ResearcherDashboardPage />)
    expect(document.body.textContent).toContain('Shared when published')
    expect(document.body.textContent).not.toContain('Shared in library')
  })

  it('keeps "Share data" on a published study', async () => {
    vi.mocked(endpoints.listAllMyResearchExperiments).mockResolvedValue([experiment({ status: 'published', shareData: false })])
    await render(<ResearcherDashboardPage />)
    expect(button('Share data')).toBeTruthy()
  })
})

describe('RankingOutcomePanel', () => {
  it('shows the server aggregate of every ranking event (no 5 000-row sample)', async () => {
    vi.mocked(endpoints.getResearchRankingSummary).mockResolvedValue({
      total: 12_345,
      firstAt: '2026-09-01T10:00:00.000Z',
      lastAt: '2026-09-02T10:00:00.000Z',
      groups: [
        { algorithmId: 'popularity', source: 'participant', outcome: 'python', reason: '', count: 12_000, withWarnings: 10, latencyMsTotal: 1_200_000 },
        { algorithmId: 'popularity', source: 'participant', outcome: 'fallback', reason: 'no_candidates', count: 300, withWarnings: 300, latencyMsTotal: 0 },
        { algorithmId: 'my-project', source: 'synthetic', outcome: 'fallback', reason: 'project_error', count: 45, withWarnings: 45, latencyMsTotal: 4_500 },
      ],
      topWarnings: [{ message: 'No eligible videos remain for this participant.', count: 300 }],
    })
    await render(<RankingOutcomePanel experimentId="exp-1" total={12_345} />)

    expect(endpoints.getResearchRankingSummary).toHaveBeenCalledWith('exp-1', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    const text = container!.textContent ?? ''
    expect(text).toContain('Attempts12,345')
    expect(text).toContain('Fallbacks345')
    expect(text).toContain('No eligible video300')
    expect(text).toContain('Project errors45')
    expect(text).toContain('With warnings355')
    expect(text).toContain('participants: 12,300, synthetic: 45')
    expect(text).toContain('No eligible videos remain for this participant. (×300)')
    expect(text).not.toContain('newest')
  })

  it('reports a failed summary request', async () => {
    vi.mocked(endpoints.getResearchRankingSummary).mockRejectedValue(new Error('Server unavailable'))
    await render(<RankingOutcomePanel experimentId="exp-1" total={3} />)
    expect(container!.querySelector('[role="alert"]')?.textContent).toBe('Server unavailable')
  })
})
