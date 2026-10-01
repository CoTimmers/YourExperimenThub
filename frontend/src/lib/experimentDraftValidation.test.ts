import { describe, expect, it } from 'vitest'
import { DEFAULT_ALGORITHM_PYTHON } from './algorithmConfiguration'
import { EXPERIMENT_LIMITS, SYNTHETIC_LIMITS } from './experimentContract'
import {
  MAX_PREDEFINED_TRAINING_VIDEOS,
  MAX_WARMUP_VIDEOS,
  parseParticipantEmails,
  validateExperimentDraft,
  type ExperimentDraftInput,
} from './experimentDraftValidation'
import { createProjectStarterFiles } from './pythonProjects'
import { OPENROUTER_KEY_REQUIRED_MESSAGE, PYTHON_PROJECTS_UNAVAILABLE_MESSAGE } from './researchCapabilities'
import { DEFAULT_SYNTHETIC_PROMPTS } from './syntheticPrompts'

function draft(overrides: Partial<ExperimentDraftInput> = {}): ExperimentDraftInput {
  return {
    name: 'Recommender Study',
    participantInstructions: '',
    consentText: '',
    completionUrl: '',
    datasetName: '',
    metadata: '',
    experimentPurpose: 'recommender',
    trainingVideoSelection: 'random',
    trainingVideoIds: '',
    datasetMode: 'videoIds',
    selectedExistingDatasetId: '',
    hasSelectedExistingDatabase: false,
    videoIds: 'dQw4w9WgXcQ\nhttps://youtu.be/9bZkp7q19f0',
    interactions: '',
    userIds: '',
    participantMode: 'openCode',
    participantEmailsText: '',
    openRouterModel: 'openai/gpt-4.1-mini',
    openRouterKey: '',
    syntheticPersonas: [],
    syntheticSystemPrompt: DEFAULT_SYNTHETIC_PROMPTS.system,
    syntheticChoicePrompt: DEFAULT_SYNTHETIC_PROMPTS.choice,
    syntheticDecisionPrompt: DEFAULT_SYNTHETIC_PROMPTS.feedback,
    syntheticQuestionnairePrompt: DEFAULT_SYNTHETIC_PROMPTS.questionnaire,
    algorithms: ['popularity'],
    publishedAlgorithms: [],
    algorithmAssignmentMode: 'roundRobin',
    customAlgorithmEnabled: false,
    customAlgorithmName: '',
    customAlgorithmCode: '',
    customAlgorithmMode: 'function',
    customProjectFiles: {},
    customProjectEnvironmentId: '',
    projectEnvironments: null,
    pythonProjectsAvailable: true,
    preFilteringEnabled: false,
    customPreFilterEnabled: false,
    customPreFilterName: '',
    customPreFilterCode: '',
    postFilteringEnabled: false,
    customPostFilterEnabled: false,
    customPostFilterName: '',
    customPostFilterCode: '',
    warmupEnabled: false,
    warmupVideoIds: '',
    warmupMinWatchSeconds: 5,
    feedbackTypes: ['likeDislike', 'implicit'],
    interactionDepth: 20,
    recommendationLimit: 20,
    endFormEnabled: false,
    questions: [],
    ...overrides,
  }
}

const publish = { publish: true }
const persona = { id: 'p1', name: 'Curious viewer', description: 'Likes science explainers.', runCount: 2 }

function synthetic(overrides: Partial<ExperimentDraftInput> = {}): ExperimentDraftInput {
  return draft({
    participantMode: 'synthetic',
    openRouterKey: 'sk-or-test',
    syntheticPersonas: [persona],
    ...overrides,
  })
}

describe('parseParticipantEmails', () => {
  it('splits on newlines, commas and semicolons, lower-cases and de-duplicates', () => {
    expect(parseParticipantEmails('A@x.io\n b@x.io, a@X.io;c@x.io\n\n')).toEqual(['a@x.io', 'b@x.io', 'c@x.io'])
  })
})

describe('validateExperimentDraft', () => {
  it('accepts a complete open-code recommender study', () => {
    expect(validateExperimentDraft(draft(), publish)).toBeNull()
  })

  it('requires a bounded name for drafts and publications alike', () => {
    expect(validateExperimentDraft(draft({ name: '  ' }), { publish: false })).toEqual({ message: 'Experiment name is required.', step: 0 })
    const long = 'x'.repeat(EXPERIMENT_LIMITS.nameMaxLength + 1)
    expect(validateExperimentDraft(draft({ name: long }), publish)?.step).toBe(0)
  })

  it('only applies the publication rules when publishing', () => {
    const noArms = draft({ algorithms: [], feedbackTypes: [] })
    expect(validateExperimentDraft(noArms, { publish: false })).toBeNull()
    expect(validateExperimentDraft(noArms, publish)).toEqual({ message: 'Choose at least one baseline or define a custom algorithm.', step: 2 })
  })

  it('checks the researcher-defined algorithm name and Python structure', () => {
    const base = { algorithms: [], customAlgorithmEnabled: true, customAlgorithmCode: DEFAULT_ALGORITHM_PYTHON }
    expect(validateExperimentDraft(draft({ ...base, customAlgorithmName: ' ' }), publish)?.message)
      .toBe('Give the researcher-defined algorithm a name and Python implementation, or disable it.')
    expect(validateExperimentDraft(draft({ ...base, customAlgorithmName: 'Popularity' }), publish)?.message)
      .toBe('Choose a researcher-defined algorithm name that does not match a built-in algorithm ID.')
    const badPython = validateExperimentDraft(draft({ ...base, customAlgorithmName: 'mine', customAlgorithmCode: 'print(1)' }), publish)
    expect(badPython?.message.startsWith('Researcher-defined algorithm: ')).toBe(true)
    expect(badPython?.step).toBe(2)
    expect(validateExperimentDraft(draft({ ...base, customAlgorithmName: 'mine' }), publish)).toBeNull()
  })

  it('validates custom pre- and post-filters only when their stage is enabled', () => {
    const missingPre = draft({ preFilteringEnabled: true, customPreFilterEnabled: true, customPreFilterName: '', customPreFilterCode: '' })
    expect(validateExperimentDraft(missingPre, publish)?.message).toBe('Give the custom pre-filter a name and implementation, or disable it.')
    const badPost = draft({ postFilteringEnabled: true, customPostFilterEnabled: true, customPostFilterName: 'x', customPostFilterCode: 'def nope(): pass' })
    expect(validateExperimentDraft(badPost, publish)?.message.startsWith('Custom post-filter: ')).toBe(true)
    const disabledStage = draft({ preFilteringEnabled: false, customPreFilterEnabled: true, customPreFilterName: '', customPreFilterCode: '' })
    expect(validateExperimentDraft(disabledStage, publish)).toBeNull()
  })

  it('requires manual assignments to reference configured arms', () => {
    const manual = { algorithms: ['popularity', 'recency'], algorithmAssignmentMode: 'manual' as const }
    expect(validateExperimentDraft(draft({ ...manual, userIds: 'participant_id,algorithm_id\nP1,unknown' }), publish)?.step).toBe(3)
    expect(validateExperimentDraft(draft({ ...manual, userIds: 'participant_id,algorithm_id\nP1,recency' }), publish)).toBeNull()
    expect(validateExperimentDraft(draft({ ...manual, userIds: '' }), publish)?.step).toBe(3)
    expect(validateExperimentDraft(draft({ ...manual, participantMode: 'emailInvites', participantEmailsText: 'a@b.co' }), publish)?.message)
      .toBe('Email and synthetic participants use automatic round-robin algorithm assignment.')
  })

  it('bounds the participant flow numbers by the contract', () => {
    expect(validateExperimentDraft(draft({ feedbackTypes: [] }), publish)).toEqual({ message: 'Choose at least one feedback signal.', step: 4 })
    expect(validateExperimentDraft(draft({ interactionDepth: 0 }), publish)?.step).toBe(4)
    expect(validateExperimentDraft(draft({ interactionDepth: EXPERIMENT_LIMITS.interactionDepth.max + 1 }), publish)?.step).toBe(4)
    expect(validateExperimentDraft(draft({ recommendationLimit: EXPERIMENT_LIMITS.recommendationLimit.max + 1 }), publish)?.step).toBe(4)
    expect(validateExperimentDraft(draft({ endFormEnabled: true, questions: [{ id: 'q', text: 'x'.repeat(EXPERIMENT_LIMITS.questionTextMaxLength + 1), type: 'text' }] }), publish)?.step).toBe(4)
  })

  it('validates email invitation recipients', () => {
    const invites = { participantMode: 'emailInvites' as const }
    expect(validateExperimentDraft(draft({ ...invites, participantEmailsText: '' }), publish)?.message).toBe('Add at least one participant email address.')
    expect(validateExperimentDraft(draft({ ...invites, participantEmailsText: 'not-an-email' }), publish)?.message).toBe('Every participant email address must be valid.')
    const tooMany = Array.from({ length: EXPERIMENT_LIMITS.participantEmailsMax + 1 }, (_, index) => `p${index}@example.org`).join('\n')
    expect(validateExperimentDraft(draft({ ...invites, participantEmailsText: tooMany }), publish)?.step).toBe(3)
    expect(validateExperimentDraft(draft({ ...invites, participantEmailsText: 'a@example.org, B@example.org' }), publish)).toBeNull()
  })

  it('validates synthetic studies, including the OpenRouter key requirement', () => {
    expect(validateExperimentDraft(synthetic(), publish)).toBeNull()
    expect(validateExperimentDraft(synthetic({ openRouterKey: '' }), publish)).toEqual({ message: OPENROUTER_KEY_REQUIRED_MESSAGE, step: 3 })
    expect(validateExperimentDraft(synthetic({ openRouterModel: ' ' }), publish)?.message).toBe('Choose a model for synthetic users.')
    expect(validateExperimentDraft(synthetic({ interactionDepth: SYNTHETIC_LIMITS.maxInteractionsPerParticipant + 1 }), publish)?.step).toBe(4)
    expect(validateExperimentDraft(synthetic({ syntheticPersonas: [{ ...persona, description: '' }] }), publish)?.message)
      .toBe('Give every synthetic persona a name and description.')
    expect(validateExperimentDraft(synthetic({ syntheticPersonas: [{ ...persona, runCount: 0 }] }), publish)?.step).toBe(3)
    expect(validateExperimentDraft(synthetic({ syntheticPersonas: [{ ...persona, runCount: 100 }, { ...persona, id: 'p2', runCount: 100 }, { ...persona, id: 'p3', runCount: 100 }, { ...persona, id: 'p4', runCount: 100 }, { ...persona, id: 'p5', runCount: 100 }, { ...persona, id: 'p6', runCount: 1 }] }), publish)?.message)
      .toBe(`Synthetic studies support at most ${SYNTHETIC_LIMITS.maxTotalPersonaRuns} total persona runs.`)
  })

  it('sends prompt problems to the prompt editor', () => {
    const tooLong = validateExperimentDraft(synthetic({ syntheticSystemPrompt: 'x'.repeat(EXPERIMENT_LIMITS.syntheticPromptMaxLength + 1) }), publish)
    expect(tooLong).toMatchObject({ step: 3, openPromptEditor: true })
    const broken = validateExperimentDraft(synthetic({ syntheticDecisionPrompt: 'Task:\nno structure' }), publish)
    expect(broken).toMatchObject({ step: 3, openPromptEditor: true })
    // The choice prompt is only used by recommender studies.
    const training = synthetic({ experimentPurpose: 'training', syntheticChoicePrompt: '{{{', trainingVideoSelection: 'random', datasetMode: 'existing', selectedExistingDatasetId: 'ds', hasSelectedExistingDatabase: true })
    expect(validateExperimentDraft(training, publish)).toBeNull()
  })

  it('checks the dataset step for every dataset mode', () => {
    expect(validateExperimentDraft(draft({ datasetMode: 'existing' }), publish)).toEqual({ message: 'Choose one of the available datasets.', step: 1 })
    expect(validateExperimentDraft(draft({ datasetMode: 'existing', selectedExistingDatasetId: 'ds' }), publish)?.step).toBe(1)
    expect(validateExperimentDraft(draft({ datasetMode: 'existing', selectedExistingDatasetId: 'ds', hasSelectedExistingDatabase: true }), publish)).toBeNull()
    expect(validateExperimentDraft(draft({ videoIds: '' }), publish)?.message).toBe('Provide at least one video ID or load a video CSV file.')
    expect(validateExperimentDraft(draft({ datasetMode: 'interactions', interactions: ' ' }), publish)?.message).toBe('Paste user-item feedback rows or load a feedback CSV file.')
    expect(validateExperimentDraft(draft({ datasetMode: 'interactions', interactions: 'user_id,video_id\nP1,v1' }), publish)?.step).toBe(1)
    expect(validateExperimentDraft(draft({ datasetMode: 'interactions', interactions: 'user_id,video_id,event_type\nP1,v1,rating' }), publish)).toBeNull()
  })

  it('validates predefined training videos', () => {
    const predefined = { experimentPurpose: 'training' as const, trainingVideoSelection: 'predefined' as const, algorithms: [] as string[], videoIds: '' }
    expect(validateExperimentDraft(draft({ ...predefined, trainingVideoIds: '' }), publish)?.message)
      .toBe('Add at least one predefined video ID or choose random video selection.')
    const tooMany = Array.from({ length: MAX_PREDEFINED_TRAINING_VIDEOS + 1 }, (_, index) => `video-${index}`).join('\n')
    expect(validateExperimentDraft(draft({ ...predefined, trainingVideoIds: tooMany }), publish)?.step).toBe(2)
    expect(validateExperimentDraft(draft({ ...predefined, trainingVideoIds: 'not a video' }), publish)?.message)
      .toBe('Every predefined entry must be a valid YouTube ID, YouTube URL, or direct video URL.')
    expect(validateExperimentDraft(draft({ ...predefined, trainingVideoIds: 'dQw4w9WgXcQ' }), publish)).toBeNull()
  })

  it('validates the warmup phase of recommender studies', () => {
    expect(validateExperimentDraft(draft({ warmupEnabled: true, warmupVideoIds: '' }), publish)?.message)
      .toBe('Add at least one warmup video ID or disable the warmup phase.')
    const tooMany = Array.from({ length: MAX_WARMUP_VIDEOS + 1 }, () => 'dQw4w9WgXcQ').join('\n')
    expect(validateExperimentDraft(draft({ warmupEnabled: true, warmupVideoIds: tooMany }), publish)?.step).toBe(4)
    expect(validateExperimentDraft(draft({ warmupEnabled: true, warmupVideoIds: 'dQw4w9WgXcQ', warmupMinWatchSeconds: 0 }), publish)?.step).toBe(4)
    expect(validateExperimentDraft(draft({ warmupEnabled: true, warmupVideoIds: 'nope' }), publish)?.message)
      .toBe('Every warmup entry must be a valid YouTube ID, YouTube URL, or direct video URL.')
    expect(validateExperimentDraft(draft({ warmupEnabled: true, warmupVideoIds: 'dQw4w9WgXcQ' }), publish)).toBeNull()
  })

  describe('Python project arms (contract P5)', () => {
    const project = (overrides: Partial<ExperimentDraftInput> = {}) => draft({
      algorithms: [],
      customAlgorithmEnabled: true,
      customAlgorithmName: 'my-project',
      customAlgorithmCode: '',
      customAlgorithmMode: 'project',
      customProjectFiles: createProjectStarterFiles(),
      ...overrides,
    })

    it('publishes the starter project on the base environment without a quick-function body', () => {
      expect(validateExperimentDraft(project(), publish)).toBeNull()
      expect(validateExperimentDraft(project({ customAlgorithmName: ' ' }), publish)?.message)
        .toBe('Give the researcher-defined algorithm a name, or disable it.')
    })

    it('needs recommender.py and valid paths/sizes even for drafts', () => {
      const noEntry = project({ customProjectFiles: { 'helpers.py': 'x = 1' } })
      expect(validateExperimentDraft(noEntry, { publish: false })).toEqual({ message: 'Python project: The project needs a recommender.py entry module.', step: 2 })
      const badPath = project({ customProjectFiles: { ...createProjectStarterFiles(), '../evil.py': '' } })
      expect(validateExperimentDraft(badPath, { publish: false })?.message).toMatch(/^Python project: \.\.\/evil\.py: /)
      // Function mode ignores project files entirely.
      const functionMode = project({ customAlgorithmMode: 'function', customAlgorithmCode: DEFAULT_ALGORITHM_PYTHON, customProjectFiles: {} })
      expect(validateExperimentDraft(functionMode, { publish: false })).toBeNull()
      expect(validateExperimentDraft(functionMode, publish)).toBeNull()
    })

    it('only requires class Recommender when publishing', () => {
      const noClass = project({ customProjectFiles: { 'recommender.py': 'def rank(request):\n    return {}' } })
      expect(validateExperimentDraft(noClass, { publish: false })).toBeNull()
      expect(validateExperimentDraft(noClass, publish)?.message).toContain('class Recommender')
    })

    it('refuses publishing when the server cannot run projects, but not while capabilities load', () => {
      expect(validateExperimentDraft(project({ pythonProjectsAvailable: false }), publish)).toEqual({ message: PYTHON_PROJECTS_UNAVAILABLE_MESSAGE, step: 2 })
      expect(validateExperimentDraft(project({ pythonProjectsAvailable: false }), { publish: false })).toBeNull()
      expect(validateExperimentDraft(project({ pythonProjectsAvailable: null }), publish)).toBeNull()
    })

    it('needs a ready environment or the base when publishing', () => {
      const environments = [{ id: 'env-ready', status: 'ready' as const }, { id: 'env-building', status: 'building' as const }, { id: 'env-failed', status: 'failed' as const }]
      expect(validateExperimentDraft(project({ customProjectEnvironmentId: 'env-ready', projectEnvironments: environments }), publish)).toBeNull()
      expect(validateExperimentDraft(project({ customProjectEnvironmentId: 'env-building', projectEnvironments: environments }), publish)?.message).toContain('still building')
      expect(validateExperimentDraft(project({ customProjectEnvironmentId: 'env-failed', projectEnvironments: environments }), publish)?.message).toContain('failed to build')
      expect(validateExperimentDraft(project({ customProjectEnvironmentId: 'gone', projectEnvironments: environments }), publish)?.message).toContain('no longer exists')
      // Unknown environment list (still loading or the endpoint failed): the server decides.
      expect(validateExperimentDraft(project({ customProjectEnvironmentId: 'env-building', projectEnvironments: null }), publish)).toBeNull()
      // Drafts save regardless of the environment state.
      expect(validateExperimentDraft(project({ customProjectEnvironmentId: 'env-failed', projectEnvironments: environments }), { publish: false })).toBeNull()
    })

    it('still refuses built-in names and counts the project as an arm', () => {
      expect(validateExperimentDraft(project({ customAlgorithmName: 'popularity' }), publish)?.message)
        .toBe('Choose a researcher-defined algorithm name that does not match a built-in algorithm ID.')
      expect(validateExperimentDraft(project({ customAlgorithmEnabled: false }), publish)?.message)
        .toBe('Choose at least one baseline or define a custom algorithm.')
    })
  })
})

describe('server string limits (every save, drafts included)', () => {
  const draftSave = { publish: false }

  it('points to the step of the first field longer than the server accepts', () => {
    const cases: Array<[Partial<ExperimentDraftInput>, number, string]> = [
      [{ participantInstructions: 'x'.repeat(EXPERIMENT_LIMITS.participantInstructionsMaxLength + 1) }, 0, 'participant instructions'],
      [{ datasetName: 'd'.repeat(EXPERIMENT_LIMITS.datasetNameMaxLength + 1) }, 1, 'dataset name'],
      [{ metadata: 'm'.repeat(EXPERIMENT_LIMITS.importedMetadataMaxLength + 1) }, 1, 'metadata'],
      [{ customAlgorithmEnabled: true, customAlgorithmName: 'n'.repeat(EXPERIMENT_LIMITS.customAlgorithmNameMaxLength + 1), customAlgorithmCode: DEFAULT_ALGORITHM_PYTHON }, 2, 'algorithm name'],
      [{ preFilteringEnabled: true, customPreFilterEnabled: true, customPreFilterName: 'f'.repeat(EXPERIMENT_LIMITS.customFilterNameMaxLength + 1) }, 2, 'pre-filter name'],
      [{ openRouterModel: 'o'.repeat(EXPERIMENT_LIMITS.openRouterModelMaxLength + 1) }, 3, 'model ID'],
      [{ warmupEnabled: true, warmupVideoIds: 'w'.repeat(EXPERIMENT_LIMITS.warmupVideoIdsMaxLength + 1) }, 4, 'warm-up'],
      [{ endFormEnabled: true, questions: [{ id: 'q1', text: 'q'.repeat(EXPERIMENT_LIMITS.questionTextMaxLength + 1), type: 'text' }] }, 4, 'questionnaire question'],
    ]
    for (const [overrides, step, label] of cases) {
      const issue = validateExperimentDraft(draft(overrides), draftSave)
      expect(issue?.step, label).toBe(step)
      expect(issue?.message, label).toContain(label)
      expect(issue?.message, label).toContain('at most')
    }
  })

  it('opens the prompt editor for an oversized prompt and ignores fields the save does not send', () => {
    const prompt = validateExperimentDraft(draft({ syntheticChoicePrompt: 'p'.repeat(EXPERIMENT_LIMITS.syntheticPromptMaxLength + 1) }), draftSave)
    expect(prompt).toMatchObject({ step: 3, openPromptEditor: true })
    // A disabled custom algorithm or warm-up is not saved, so its text cannot fail the save.
    expect(validateExperimentDraft(draft({ customAlgorithmEnabled: false, customAlgorithmName: 'n'.repeat(500) }), draftSave)).toBeNull()
    expect(validateExperimentDraft(draft({ warmupEnabled: false, warmupVideoIds: 'w'.repeat(EXPERIMENT_LIMITS.warmupVideoIdsMaxLength + 5) }), draftSave)).toBeNull()
    expect(validateExperimentDraft(draft({ participantInstructions: 'x'.repeat(EXPERIMENT_LIMITS.participantInstructionsMaxLength) }), draftSave)).toBeNull()
  })
})
