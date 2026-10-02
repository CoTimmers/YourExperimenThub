// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import type { User } from '../api/types'
import { AuthContext, type AuthContextValue } from '../context/auth-context'
import type { ExperimentDraft } from '../lib/experiments'
import { logoutGuardReasons } from '../lib/logoutGuards'
import { resetPlatformCapabilitiesForTests } from '../lib/usePlatformCapabilities'
import { EmailVerificationProvider } from '../components/EmailVerificationDialog'
import CreateExperimentPage from './CreateExperimentPage'
import { TERMS_VERSION } from '../lib/terms.ts'

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getFeed: vi.fn(),
  getMine: vi.fn(),
  getPlatformCapabilities: vi.fn(),
  getPublishedAlgorithms: vi.fn(),
  getResearchCapabilities: vi.fn(),
  getResearchExperimentDatabase: vi.fn(),
  getSharedResearchDatasets: vi.fn(),
  listAllPublishedAlgorithms: vi.fn(),
  listAllSharedResearchDatasets: vi.fn(),
  patchResearchExperiment: vi.fn(),
  saveResearchExperimentDatabase: vi.fn(),
  search: vi.fn(),
  sendResearchExperimentInvitations: vi.fn(),
  startResearchSyntheticRuns: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const YT1 = 'dQw4w9WgXcQ'
const YT2 = 'M7lc1UVf-VE'
const CUSTOM_CHOICE_PROMPT = 'My own choice prompt, written by the researcher.'

const researcher: User = {
  id: 'researcher-1', email: 'r@example.com', handle: 'r', displayName: 'R', description: '', avatarColor: '#000', accountType: 'researcher', createdAt: 'x', contactAgain: false, contactAgainUpdatedAt: null, emailVerified: true, termsVersion: TERMS_VERSION, termsAcceptedAt: null,
}

function auth(user: User = researcher): AuthContextValue {
  return {
    user,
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
    id: 'exp-1',
    researcherId: researcher.id,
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
    openRouterModel: 'openai/gpt-4.1-mini',
    syntheticPersonas: [],
    syntheticSystemPrompt: '',
    syntheticChoicePrompt: CUSTOM_CHOICE_PROMPT,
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
    syncVersion: 5,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  }
}

function summaryPayload(overrides: Partial<ExperimentDraft> = {}): endpoints.ResearchStudySummaryPayload {
  const draft = experiment(overrides)
  return {
    experiment: draft,
    database: {
      experiment: { id: draft.id, code: draft.code, name: draft.name, status: draft.status, datasetMode: draft.datasetMode, videoFormat: draft.videoFormat, preFilterMethods: [], postFilterMethods: [], customPreFilterName: '', customPostFilterName: '', createdAt: 'x', updatedAt: 'x' },
      videos: [],
      algorithms: [],
      feedbackQuestions: [],
    },
    counts: { videos: 2, users: 0, interactions: 0, questionnaireResponses: 0, syntheticLlmCalls: 0, rankingEvents: 0 }, unavailableVideos: [],
  } as unknown as endpoints.ResearchStudySummaryPayload
}

let root: Root | null = null
let container: HTMLDivElement | null = null
let router: ReturnType<typeof createMemoryRouter> | null = null

async function settle() {
  for (let index = 0; index < 10; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function renderEditor(url = '/researcher/experiments/exp-1/edit', options: { user?: User; emailGate?: boolean } = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  router = createMemoryRouter([
    { path: '/researcher/experiments/new', element: <CreateExperimentPage /> },
    { path: '/researcher/experiments/:id/edit', element: <CreateExperimentPage /> },
    { path: '/researcher', element: <div>Dashboard page</div> },
  ], { initialEntries: [url] })
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={auth(options.user)}>
        {options.emailGate
          ? <EmailVerificationProvider><RouterProvider router={router!} /></EmailVerificationProvider>
          : <RouterProvider router={router!} />}
      </AuthContext.Provider>,
    )
  })
  await settle()
}

function text(): string {
  return container?.textContent ?? ''
}

function button(label: string, scope: ParentNode = container!): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((candidate) => candidate.textContent?.trim() === label)
  if (!found) throw new Error(`No button "${label}" in: ${text().slice(0, 400)}`)
  return found
}

function link(label: string): HTMLAnchorElement {
  const found = Array.from(container!.querySelectorAll<HTMLAnchorElement>('a')).find((candidate) => candidate.textContent?.trim() === label)
  if (!found) throw new Error(`No link "${label}"`)
  return found
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  })
  await settle()
}

async function type(selector: string, value: string) {
  const input = container!.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  if (!input) throw new Error(`No field ${selector}`)
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
}

function flowStep(): HTMLButtonElement {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>('.builder-step')).find((step) => step.textContent?.includes('Participant flow'))!
}

function checkbox(title: string): HTMLInputElement {
  const option = Array.from(container!.querySelectorAll<HTMLLabelElement>('label.builder-option')).find((label) => label.querySelector('strong')?.textContent === title)
  if (!option) throw new Error(`No option "${title}"`)
  return option.querySelector('input')!
}

function savedBodies() {
  return vi.mocked(endpoints.saveResearchExperimentDatabase).mock.calls.map((call) => call[1])
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  resetPlatformCapabilitiesForTests()
  vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({ videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
  vi.mocked(endpoints.getFeed).mockResolvedValue({ items: [], nextCursor: null })
  vi.mocked(endpoints.getMine).mockResolvedValue({ items: [], nextCursor: null })
  vi.mocked(endpoints.search).mockResolvedValue({ items: [], nextCursor: null })
  vi.mocked(endpoints.getSharedResearchDatasets).mockResolvedValue({ items: [], nextCursor: null })
  vi.mocked(endpoints.getPublishedAlgorithms).mockResolvedValue({ items: [], nextCursor: null })
  vi.mocked(endpoints.listAllSharedResearchDatasets).mockResolvedValue([])
  vi.mocked(endpoints.listAllPublishedAlgorithms).mockResolvedValue([])
  vi.mocked(endpoints.getResearchCapabilities).mockResolvedValue({
    emailDelivery: true,
    pythonProjects: false,
    environments: { maxEnvironments: 3, maxTotalBytes: 1, maxEnvironmentBytes: 1, dailyComputeSeconds: 1 },
  } as Awaited<ReturnType<typeof endpoints.getResearchCapabilities>>)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
  router = null
})

describe('saving keeps the status (no silent unpublish)', () => {
  it('saves a published study as published: one PUT, no PATCH, and the researcher-written prompt survives the load', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload())
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'published', createdAt: 'x', updatedAt: 'x', warnings: [] })
    await renderEditor()

    expect(text()).toContain('Published: saving keeps it published')
    expect(text()).not.toContain('Save draft')
    await type('#experiment-name', 'Renamed study')
    await click(button('Save changes'))

    const [body] = savedBodies()
    expect(body!.experiment).toMatchObject({ name: 'Renamed study', syncVersion: 5, syntheticChoicePrompt: CUSTOM_CHOICE_PROMPT })
    // A save of an existing study carries no status (PATCH only) and, for a name change, no import.
    expect(body!.experiment).not.toHaveProperty('status')
    expect(body!.experiment).not.toHaveProperty('videoIds')
    expect(body!.database).toEqual({})
    expect(endpoints.patchResearchExperiment).not.toHaveBeenCalled()
    expect(router!.state.location.pathname).toBe('/researcher')
  })

  it('publishes a draft explicitly with a PATCH (an unchanged draft is not saved again)', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ status: 'draft' }))
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    vi.mocked(endpoints.patchResearchExperiment).mockResolvedValue({ experiment: experiment({ status: 'published', syncVersion: 7 }) })
    await renderEditor()

    expect(text()).toContain('Save draft')
    await click(button('Publish study'))
    const dialog = container!.querySelector<HTMLElement>('.builder-publish-dialog')!
    await click(button('Publish study', dialog))

    // Nothing was edited: publishing needs no save, only the PATCH.
    expect(savedBodies()).toEqual([])
    // The sharing choice is the stored draft's: the server applies it on publishing.
    expect(endpoints.patchResearchExperiment).toHaveBeenCalledWith('exp-1', { status: 'published', shareData: undefined, shareAlgorithm: undefined })
    expect(router!.state.location.pathname).toBe('/researcher')
  })

  it('saves "Share data after completion" with the draft and publishes with a bare status PATCH (the server applies it)', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ status: 'draft' }))
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    vi.mocked(endpoints.patchResearchExperiment).mockResolvedValue({ experiment: experiment({ status: 'published', shareData: true, shareDataOnPublish: true, syncVersion: 7 }) })
    await renderEditor()
    await click(flowStep())
    expect(text()).toContain('Saved with the draft and applied when the study is published, here or from the dashboard')
    await click(checkbox('Share data after completion'))
    await click(button('Publish study'))
    await click(button('Publish study', container!.querySelector<HTMLElement>('.builder-publish-dialog')!))
    expect(savedBodies()[0]!.experiment).not.toHaveProperty('shareData')
    expect(savedBodies()[0]!.experiment).toMatchObject({ shareDataOnPublish: true })
    expect(endpoints.patchResearchExperiment).toHaveBeenCalledWith('exp-1', { status: 'published', shareData: undefined, shareAlgorithm: undefined })
  })

  it('shows the sharing choice saved with a draft, whichever browser saved it', async () => {
    localStorage.clear()
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ status: 'draft', shareDataOnPublish: true }))
    await renderEditor()
    await click(flowStep())
    expect(checkbox('Share data after completion').checked).toBe(true)
  })

  it('shares a published study with a PATCH after the save (only when the choice changed)', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload())
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'published', createdAt: 'x', updatedAt: 'x', warnings: [] })
    vi.mocked(endpoints.patchResearchExperiment).mockResolvedValue({ experiment: experiment({ shareData: true, syncVersion: 7 }) })
    await renderEditor()
    await click(flowStep())
    expect(text()).toContain('Applied when you save your changes.')
    await click(checkbox('Share data after completion'))
    await click(button('Save changes'))
    expect(endpoints.patchResearchExperiment).toHaveBeenCalledWith('exp-1', { status: undefined, shareData: true, shareAlgorithm: undefined })
    expect(router!.state.location.pathname).toBe('/researcher')
  })

  it('rebaselines once the save succeeded even when publishing fails, and publishing again does not re-save (REVIEW-3 C8)', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ status: 'draft' }))
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    vi.mocked(endpoints.patchResearchExperiment)
      .mockRejectedValueOnce(new ApiError(409, 'CONFLICT', 'Nope'))
      .mockResolvedValue({ experiment: experiment({ status: 'published', syncVersion: 7 }) })
    await renderEditor()
    await type('#experiment-name', 'Renamed then published')
    await click(button('Publish study'))
    await click(button('Publish study', container!.querySelector<HTMLElement>('.builder-publish-dialog')!))
    expect(text()).toContain('Your changes were saved, but the study could not be published')
    // Saved: no "unsaved changes", leaving asks nothing.
    expect(text()).not.toContain('You have unsaved changes.')
    await click(button('Publish study'))
    await click(button('Publish study', container!.querySelector<HTMLElement>('.builder-publish-dialog')!))
    expect(endpoints.saveResearchExperimentDatabase).toHaveBeenCalledTimes(1)
    expect(endpoints.patchResearchExperiment).toHaveBeenCalledTimes(2)
    expect(router!.state.location.pathname).toBe('/researcher')
  })

  it('shows the save warnings (guessable participant ids) and stays until the researcher continues', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload())
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({
      syncVersion: 6, status: 'published', createdAt: 'x', updatedAt: 'x',
      warnings: [{ code: 'GUESSABLE_PARTICIPANT_IDS', message: 'The imported participant ids are easy to guess.' }],
    })
    await renderEditor()
    await type('#experiment-name', 'Renamed')
    await click(button('Save changes'))
    expect(text()).toContain('The imported participant ids are easy to guess.')
    expect(router!.state.location.pathname).toBe('/researcher/experiments/exp-1/edit')
    await click(button('Continue to the dashboard'))
    expect(router!.state.location.pathname).toBe('/researcher')
  })

  it('asks before signing out with unsaved edits (REVIEW-3 C9)', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload())
    await renderEditor()
    expect(logoutGuardReasons()).toEqual([])
    await type('#experiment-name', 'Edited')
    expect(logoutGuardReasons()).toEqual([expect.stringContaining('not saved yet')])
  })

  it('locks the completion rule and the questionnaire structure once data collection started, keeping the wording editable', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue({ ...summaryPayload({ participantCount: 3 }) })
    await renderEditor()
    expect(text()).toContain('completion rule')
    await click(flowStep())
    expect(checkbox('Show final questionnaire').disabled).toBe(true)
    expect(container!.querySelector<HTMLInputElement>('#depth')!.closest('fieldset')!.disabled).toBe(true)
    expect(container!.querySelector<HTMLSelectElement>('select[aria-label="Question type"]')!.disabled).toBe(true)
    expect(container!.querySelector<HTMLInputElement>('input[aria-label="Question text"]')!.disabled).toBe(false)
    expect(button('Add question').disabled).toBe(true)
  })

  it('saves the informed consent text with the draft (never its server-derived hash) and locks it once participants joined', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ consentText: 'Old text', consentTextHash: 'c'.repeat(64) }))
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'published', createdAt: 'x', updatedAt: 'x', warnings: [] })
    await renderEditor()
    expect(container!.querySelector<HTMLTextAreaElement>('#consent-text')!.value).toBe('Old text')
    await type('#consent-text', 'Who we are, what you do, what we keep, how to withdraw.')
    await click(button('Save changes'))
    const [body] = savedBodies()
    expect(body!.experiment).toMatchObject({ consentText: 'Who we are, what you do, what we keep, how to withdraw.' })
    expect(body!.experiment).not.toHaveProperty('consentTextHash')
    await act(async () => root?.unmount())
    container?.remove()

    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ participantCount: 3, consentText: 'Agreed text' }))
    await renderEditor()
    expect(container!.querySelector<HTMLTextAreaElement>('#consent-text')!.disabled).toBe(true)
    expect(text()).toContain('informed consent text')
  })

  it('saves the completion URL (not locked), previews it with sample values and refuses an invalid one', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ participantCount: 3 }))
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'published', createdAt: 'x', updatedAt: 'x', warnings: [] })
    await renderEditor()
    await click(flowStep())
    const input = container!.querySelector<HTMLInputElement>('#completion-url')!
    expect(input.disabled).toBe(false)
    expect(input.closest('fieldset')).toBeNull()
    expect(text()).toContain('https://app.prolific.com/submissions/complete?cc=YOURCODE')

    await type('#completion-url', 'http://app.prolific.com/submissions/complete?cc=X')
    expect(text()).toContain('The completion URL must start with https://.')
    await click(button('Save changes'))
    expect(savedBodies()).toHaveLength(0)
    expect(text()).toContain('The completion URL must start with https://.')

    await type('#completion-url', 'https://example.org/done?pid={PROLIFIC_PID}')
    expect(text()).toContain('unknown placeholder {PROLIFIC_PID}')

    await type('#completion-url', ' https://app.prolific.com/submissions/complete?cc=C0DE&pid={externalId} ')
    expect(text()).toContain('Preview: https://app.prolific.com/submissions/complete?cc=C0DE&pid=5f2a9c1e7b')
    await click(button('Save changes'))
    expect(savedBodies()[0]!.experiment.completionUrl).toBe('https://app.prolific.com/submissions/complete?cc=C0DE&pid={externalId}')
  })

  it('invites only the addresses added to a published email study', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ participantMode: 'emailInvites', participantEmails: ['a@example.com'] }))
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'published', createdAt: 'x', updatedAt: 'x', warnings: [] })
    vi.mocked(endpoints.sendResearchExperimentInvitations).mockResolvedValue({ deliveryConfigured: true, invitations: [{ email: 'b@example.com', status: 'queued' }] })
    await renderEditor()
    const participantsStep = Array.from(container!.querySelectorAll<HTMLButtonElement>('.builder-step')).find((step) => step.textContent?.includes('Participants'))!
    await click(participantsStep)
    await type('#participant-emails', 'a@example.com\nb@example.com')
    await click(button('Save changes'))

    expect(savedBodies()[0]!.experiment.participantEmails).toEqual(['a@example.com', 'b@example.com'])
    expect(endpoints.sendResearchExperimentInvitations).toHaveBeenCalledWith('exp-1')
    expect(router!.state.location.pathname).toBe('/researcher')
  })
})

describe('a new experiment', () => {
  it('starts clean (generated defaults are not edits) and is created as a draft by "Save draft"', async () => {
    await renderEditor('/researcher/experiments/new')
    expect(text()).toContain('Not saved yet.')
    expect(text()).not.toContain('You have unsaved changes.')

    await type('#experiment-name', 'Fresh study')
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 1, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    await click(button('Save draft'))
    expect(savedBodies()[0]!.experiment).toMatchObject({ name: 'Fresh study', status: 'draft', syncVersion: 0 })
    expect(endpoints.patchResearchExperiment).not.toHaveBeenCalled()
    expect(router!.state.location.pathname).toBe('/researcher')
  })

  it('lets the researcher leave an untouched new experiment without a prompt', async () => {
    await renderEditor('/researcher/experiments/new')
    await click(link('Back to dashboard'))
    expect(router!.state.location.pathname).toBe('/researcher')
  })
})

describe('an email address that is not confirmed', () => {
  const unconfirmed: User = { ...researcher, emailVerified: false }

  function emailDialog(): HTMLElement | null {
    return document.querySelector('.email-gate [role="dialog"]')
  }

  it('says so before creating a new study: nothing is sent and the edits stay', async () => {
    await renderEditor('/researcher/experiments/new', { user: unconfirmed, emailGate: true })
    await type('#experiment-name', 'Fresh study')
    await click(button('Save draft'))
    expect(savedBodies()).toEqual([])
    const dialog = emailDialog()!
    expect(dialog.textContent).toContain('Confirm your email address first')
    expect(dialog.textContent).toContain('r@example.com')
    expect(dialog.textContent).toContain('Your edits stay on this page')
    await click(button('Close', dialog))
    expect(emailDialog()).toBeNull()
    expect(container!.querySelector<HTMLInputElement>('#experiment-name')!.value).toBe('Fresh study')
    expect(container!.querySelector('.form-error')).toBeNull()
  })

  it('says so before the publish confirmation of a draft, but lets the draft itself be saved', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ status: 'draft' }))
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    await renderEditor(undefined, { user: unconfirmed, emailGate: true })
    await click(button('Publish study'))
    expect(container!.querySelector('.builder-publish-dialog')).toBeNull()
    expect(emailDialog()?.textContent).toContain('Confirm your email address first')
    await click(button('Close', emailDialog()!))

    // Editing a saved draft needs no confirmed address.
    await type('#experiment-name', 'Renamed study')
    await click(button('Save draft'))
    expect(savedBodies()).toHaveLength(1)
    expect(emailDialog()).toBeNull()
  })

  it('opens on the server’s 403 when publishing, and publishes from the dialog once confirmed', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload({ status: 'draft' }))
    vi.mocked(endpoints.patchResearchExperiment)
      .mockRejectedValueOnce(new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Confirm your email address first: open the link we sent you.'))
      .mockResolvedValueOnce({ experiment: experiment({ status: 'published', syncVersion: 7 }) })
    // The page thinks the address is confirmed (another tab confirmed it meanwhile, say).
    await renderEditor(undefined, { emailGate: true })
    await click(button('Publish study'))
    await click(button('Publish study', container!.querySelector<HTMLElement>('.builder-publish-dialog')!))
    expect(endpoints.patchResearchExperiment).toHaveBeenCalledTimes(1)
    expect(container!.querySelector('.form-error')).toBeNull()
    const dialog = emailDialog()!
    expect(dialog).not.toBeNull()
    // The reloaded account is confirmed: the dialog offers the action again.
    await click(button('Publish study', dialog))
    expect(endpoints.patchResearchExperiment).toHaveBeenCalledTimes(2)
    expect(router!.state.location.pathname).toBe('/researcher')
  })
})

describe('unsaved-changes guard', () => {
  it('lets the researcher leave freely without edits', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload())
    await renderEditor()
    await click(link('Back to dashboard'))
    expect(router!.state.location.pathname).toBe('/researcher')
  })

  it('asks before leaving with edits: stay keeps the edits, leave discards them', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload())
    await renderEditor()
    await type('#experiment-name', 'Edited but not saved')
    expect(text()).toContain('You have unsaved changes.')

    const beforeUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeUnload)
    expect(beforeUnload.defaultPrevented).toBe(true)

    await click(link('Back to dashboard'))
    expect(text()).toContain('Leave without saving?')
    expect(router!.state.location.pathname).toBe('/researcher/experiments/exp-1/edit')

    await click(button('Stay on this page'))
    expect(text()).not.toContain('Leave without saving?')
    expect(container!.querySelector<HTMLInputElement>('#experiment-name')!.value).toBe('Edited but not saved')

    await click(link('Back to dashboard'))
    await click(button('Leave without saving'))
    expect(router!.state.location.pathname).toBe('/researcher')
    expect(endpoints.saveResearchExperimentDatabase).not.toHaveBeenCalled()
  })

  it('does not count a reverted edit, and does not block the navigation that follows a save', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(summaryPayload())
    await renderEditor()
    await type('#experiment-name', 'Temporary')
    await type('#experiment-name', 'Recommendation study')
    expect(text()).not.toContain('You have unsaved changes.')
    const beforeUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeUnload)
    expect(beforeUnload.defaultPrevented).toBe(false)
  })
})

describe('save conflicts (409 syncVersion)', () => {
  it('keeps the edits and overwrites on top of the fresh server version', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase)
      .mockResolvedValueOnce(summaryPayload())
      .mockResolvedValueOnce(summaryPayload({ name: 'Renamed in another tab', syncVersion: 7 }))
    vi.mocked(endpoints.saveResearchExperimentDatabase)
      .mockRejectedValueOnce(new ApiError(409, 'CONFLICT', 'This experiment changed on the server. Refresh before saving again.'))
      .mockResolvedValueOnce({ syncVersion: 8, status: 'published', createdAt: 'x', updatedAt: 'x', warnings: [] })
    await renderEditor()
    await type('#experiment-name', 'My edit')
    await click(button('Save changes'))

    expect(text()).toContain('This experiment changed on the server since you opened it')
    expect(router!.state.location.pathname).toBe('/researcher/experiments/exp-1/edit')
    expect(container!.querySelector<HTMLInputElement>('#experiment-name')!.value).toBe('My edit')

    await click(button('Keep my edits and overwrite'))
    const bodies = savedBodies()
    expect(bodies).toHaveLength(2)
    expect(bodies[1]!.experiment).toMatchObject({ name: 'My edit', syncVersion: 7 })
    expect(router!.state.location.pathname).toBe('/researcher')
  })

  it('reloads the server version on request (the edits are discarded)', async () => {
    vi.mocked(endpoints.getResearchExperimentDatabase)
      .mockResolvedValueOnce(summaryPayload())
      .mockResolvedValueOnce(summaryPayload({ name: 'Renamed in another tab', syncVersion: 7 }))
    vi.mocked(endpoints.saveResearchExperimentDatabase)
      .mockRejectedValueOnce(new ApiError(409, 'CONFLICT', 'This experiment changed on the server. Refresh before saving again.'))
    await renderEditor()
    await type('#experiment-name', 'My edit')
    await click(button('Save changes'))
    await click(button('Reload server version'))

    expect(container!.querySelector<HTMLInputElement>('#experiment-name')!.value).toBe('Renamed in another tab')
    expect(text()).not.toContain('You have unsaved changes.')
  })
})

describe('Videos on this platform (dataset mode `platform`)', () => {
  const card = (id: string, title: string) => ({
    id, title, thumbnailUrl: `/media/videos/${id}/thumb`, durationSec: 65, viewCount: 3, publishedAt: '2026-09-01T00:00:00.000Z',
    channel: { id: 'c1', handle: 'lab', displayName: 'Lab channel', avatarColor: '#000' },
  })
  const studio = (id: string, title: string, visibility: 'public' | 'unlisted' | 'private') => ({
    id, title, thumbnailUrl: null, durationSec: 30, viewCount: 0, publishedAt: '2026-09-01T00:00:00.000Z', visibility,
    likeCount: 0, dislikeCount: 0, commentCount: 0,
  })
  const capabilities = (platformVideos: boolean) => ({
    emailDelivery: true,
    pythonProjects: false,
    environments: { maxEnvironments: 3, maxTotalBytes: 1, maxEnvironmentBytes: 1, dailyComputeSeconds: 1 },
    platformVideos,
  })
  const dataStep = () => Array.from(container!.querySelectorAll<HTMLButtonElement>('.builder-step')).find((step) => step.textContent?.includes('Data'))!
  const pickerRow = (title: string) => Array.from(container!.querySelectorAll<HTMLLIElement>('.builder-platform__browse li'))
    .find((row) => row.querySelector('strong')?.textContent === title)!

  it('is not offered without uploads and without a platform video to pick', async () => {
    vi.mocked(endpoints.getResearchCapabilities).mockResolvedValue(capabilities(false))
    await renderEditor('/researcher/experiments/new')
    await click(dataStep())
    expect(text()).toContain('Choose existing dataset')
    expect(text()).not.toContain('Videos on this platform')
  })

  it('is offered where uploads are enabled even before any video exists, with a link to the upload page', async () => {
    vi.mocked(endpoints.getResearchCapabilities).mockResolvedValue(capabilities(false))
    vi.mocked(endpoints.getPlatformCapabilities).mockResolvedValue({ videoUploads: true, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } })
    await renderEditor('/researcher/experiments/new')
    await click(dataStep())
    await click(checkbox('Videos on this platform'))
    expect(text()).toContain('No public video yet.')
    expect(container!.querySelector('a[href="/upload"]')?.getAttribute('target')).toBe('_blank')
  })

  it('picks, orders and saves platform videos as the study\'s video table (like the API-only rows)', async () => {
    vi.mocked(endpoints.getResearchCapabilities).mockResolvedValue(capabilities(true))
    vi.mocked(endpoints.getFeed).mockResolvedValue({ items: [card('p-1', 'First public'), card('p-2', 'Second public')], nextCursor: 'more' })
    vi.mocked(endpoints.getMine).mockResolvedValue({
      items: [studio('m-1', 'My unlisted stimulus', 'unlisted'), studio('m-2', 'My private draft', 'private')],
      nextCursor: null,
    })
    vi.mocked(endpoints.search).mockResolvedValue({ items: [card('p-9', 'Cats on a boat')], nextCursor: null })
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 1, status: 'published', createdAt: 'x', updatedAt: 'x', warnings: [] })
    await renderEditor('/researcher/experiments/new')
    await click(dataStep())
    await click(checkbox('Videos on this platform'))
    expect(endpoints.getFeed).toHaveBeenCalledWith({ sort: 'latest', cursor: undefined, limit: 24 }, expect.anything())

    // Publishing without a video is refused on the Data step.
    await click(button('Publish study'))
    await click(button('Publish study', container!.querySelector<HTMLElement>('.builder-publish-dialog')!))
    expect(text()).toContain('Pick at least one video from this platform.')
    expect(endpoints.saveResearchExperimentDatabase).not.toHaveBeenCalled()

    await click(pickerRow('First public').querySelector('button')!)
    await click(pickerRow('Second public').querySelector('button')!)
    expect(pickerRow('First public').querySelector('button')!.getAttribute('aria-pressed')).toBe('true')
    // Second first: the study order is the list order.
    await click(container!.querySelector<HTMLButtonElement>('button[aria-label="Move \\"Second public\\" up"]')!)
    // More pages of public videos.
    vi.mocked(endpoints.getFeed).mockResolvedValueOnce({ items: [card('p-3', 'Third public')], nextCursor: null })
    await click(button('Load more'))
    expect(endpoints.getFeed).toHaveBeenLastCalledWith({ sort: 'latest', cursor: 'more', limit: 24 }, expect.anything())
    expect(pickerRow('Third public')).toBeDefined()
    // Searching public videos (debounced).
    await type('#platform-video-search', 'cats')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350))
    })
    await settle()
    expect(endpoints.search).toHaveBeenCalledWith({ q: 'cats', sort: 'relevance', cursor: undefined, limit: 24 }, expect.anything())
    expect(pickerRow('Cats on a boat')).toBeDefined()
    // Own uploads: unlisted can be used, private cannot.
    await click(button('My uploads'))
    expect(pickerRow('My private draft').querySelector('button')!.disabled).toBe(true)
    await click(pickerRow('My unlisted stimulus').querySelector('button')!)
    expect(text()).toContain('Study videos (3)')

    await click(button('Publish study'))
    await click(button('Publish study', container!.querySelector<HTMLElement>('.builder-publish-dialog')!))
    const [body] = savedBodies()
    expect(body!.experiment).toMatchObject({
      datasetMode: 'platform',
      datasetName: 'Platform videos',
      status: 'published',
      // Ids only: the study rows copy each video's details from the catalog.
      videoIds: 'p-2\np-1\nm-1',
      interactions: '',
    })
    expect(body!.database.videos!.map((video) => [video.videoId, video.source, video.sourceId, video.url, video.position, video.inDataset])).toEqual([
      ['p-2', 'platform', 'p-2', '/watch/p-2', 1, true],
      ['p-1', 'platform', 'p-1', '/watch/p-1', 2, true],
      ['m-1', 'platform', 'm-1', '/watch/m-1', 3, true],
    ])
    expect(body!.database.interactions).toEqual([])
    expect(router!.state.location.pathname).toBe('/researcher')
  })

  it('reopens a platform study with its picked videos, even when the platform has no other video', async () => {
    vi.mocked(endpoints.getResearchCapabilities).mockResolvedValue(capabilities(false))
    const saved = summaryPayload({ status: 'draft', datasetMode: 'platform', datasetName: 'Stimuli', videoIds: 'p-1\np-2\np-3' })
    // Labels: the rows' catalog titles (blank while a video is deleted or private).
    ;(saved.database as { videos: unknown[] }).videos = [
      { videoId: 'p-1', title: 'First public' },
      { videoId: 'p-2', title: 'Second public' },
      { videoId: 'p-3', title: '' },
    ]
    vi.mocked(endpoints.getResearchExperimentDatabase).mockResolvedValue(saved)
    vi.mocked(endpoints.saveResearchExperimentDatabase).mockResolvedValue({ syncVersion: 6, status: 'draft', createdAt: 'x', updatedAt: 'x', warnings: [] })
    await renderEditor()
    await click(dataStep())
    expect(checkbox('Videos on this platform').checked).toBe(true)
    expect(text()).toContain('Study videos (3)')
    expect(text()).toContain('Second public')
    expect(text()).toContain('Unavailable video (deleted or private)')
    expect(container!.querySelector('#video-ids')).toBeNull()
    await click(container!.querySelector<HTMLButtonElement>('button[aria-label="Remove \\"First public\\""]')!)
    await click(button('Save draft'))
    const [body] = savedBodies()
    expect(body!.experiment).toMatchObject({ videoIds: 'p-2\np-3' })
    expect(body!.database.videos!.map((video) => video.videoId)).toEqual(['p-2', 'p-3'])
  })
})
