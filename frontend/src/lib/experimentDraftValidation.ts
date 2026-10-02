import {
  EXPERIMENT_LIMITS,
  SYNTHETIC_LIMITS,
  type AlgorithmAssignmentMode,
  type CustomAlgorithmMode,
  type EnvironmentStatus,
  type ExperimentPurpose,
  type FeedbackType,
  type ParticipantMode,
  type TrainingVideoSelection,
} from './experimentContract.ts'
import {
  BASELINE_ALGORITHMS,
  countNonEmptyLines,
  parseExternalVideoIds,
  parsePlatformVideoSelection,
  publishedAlgorithmArmId,
  validateInteractionImport,
  validateManualAlgorithmAssignments,
  type DatasetMode,
  type FeedbackQuestion,
  type SyntheticPersona,
} from './experiments.ts'
import { completionUrlProblem } from './completionUrl.ts'
import { validatePythonMethodStructure } from './pythonFilter.ts'
import { validateProjectFiles } from './pythonProjects.ts'
import {
  OPENROUTER_KEY_REQUIRED_MESSAGE,
  PYTHON_PROJECTS_UNAVAILABLE_MESSAGE,
  isMissingOpenRouterKey,
} from './researchCapabilities.ts'
import { validateSyntheticPromptTemplate } from './syntheticPrompts.ts'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// Client-side ergonomics only; the server caps these fields by string length.
export const MAX_WARMUP_VIDEOS = 50
export const MAX_PREDEFINED_TRAINING_VIDEOS = 500

export function parseParticipantEmails(value: string): string[] {
  return Array.from(new Set(
    value
      .split(/[\n,;]+/)
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  ))
}

/** Everything the experiment builder form holds that the save/publish rules look at. */
export interface ExperimentDraftInput {
  name: string
  participantInstructions: string
  /** Informed-consent text (optional; locked once data collection started). */
  consentText: string
  /** Where participants are sent once the study is complete (optional; `lib/completionUrl.ts`). */
  completionUrl: string
  datasetName: string
  metadata: string
  experimentPurpose: ExperimentPurpose
  trainingVideoSelection: TrainingVideoSelection
  trainingVideoIds: string
  datasetMode: DatasetMode
  selectedExistingDatasetId: string
  /** The chosen shared dataset's database finished loading. */
  hasSelectedExistingDatabase: boolean
  videoIds: string
  interactions: string
  userIds: string
  participantMode: ParticipantMode
  /** Raw textarea value; addresses are parsed with parseParticipantEmails(). */
  participantEmailsText: string
  openRouterModel: string
  openRouterKey: string
  syntheticPersonas: SyntheticPersona[]
  syntheticSystemPrompt: string
  syntheticChoicePrompt: string
  syntheticDecisionPrompt: string
  syntheticQuestionnairePrompt: string
  algorithms: string[]
  publishedAlgorithms: Array<{ publicationId: string }>
  algorithmAssignmentMode: AlgorithmAssignmentMode
  customAlgorithmEnabled: boolean
  customAlgorithmName: string
  customAlgorithmCode: string
  /** Contract P5: `function` uses customAlgorithmCode, `project` uses customProjectFiles. */
  customAlgorithmMode: CustomAlgorithmMode
  customProjectFiles: Record<string, string>
  /** Researcher environment id, `''` for the shared base image. */
  customProjectEnvironmentId: string
  /** The researcher's environments as the builder knows them; null while loading or unavailable (the server then decides). */
  projectEnvironments: Array<{ id: string; status: EnvironmentStatus }> | null
  /** `capabilities.pythonProjects`; null while the capabilities are still loading. */
  pythonProjectsAvailable: boolean | null
  preFilteringEnabled: boolean
  customPreFilterEnabled: boolean
  customPreFilterName: string
  customPreFilterCode: string
  postFilteringEnabled: boolean
  customPostFilterEnabled: boolean
  customPostFilterName: string
  customPostFilterCode: string
  warmupEnabled: boolean
  warmupVideoIds: string
  warmupMinWatchSeconds: number
  feedbackTypes: FeedbackType[]
  interactionDepth: number
  recommendationLimit: number
  endFormEnabled: boolean
  questions: FeedbackQuestion[]
}

export interface ExperimentDraftIssue {
  message: string
  /**
   * Builder step to reveal: 0 Study, 1 Data, 2 Recommender / video selection,
   * 3 Participants, 4 Participant flow.
   */
  step: number
  /** The offending field lives in the synthetic prompt editor dialog. */
  openPromptEditor?: boolean
}

/**
 * Client-side rules for saving the experiment builder. The name rules apply to
 * drafts and publications alike; every other rule only gates publishing (and
 * synthetic runs). Rules are checked in a fixed order and the first failure is
 * returned so the form can jump to the right step. Numeric bounds come from
 * the shared contract so the client never rejects what the server accepts.
 */
/** The first text field (as the builder saves it) longer than the server accepts, drafts included. */
export function fieldLengthIssue(input: ExperimentDraftInput): ExperimentDraftIssue | null {
  const recommender = input.experimentPurpose === 'recommender'
  const customAlgorithm = recommender && input.customAlgorithmEnabled
  const customPre = recommender && input.preFilteringEnabled && input.customPreFilterEnabled
  const customPost = recommender && input.postFilteringEnabled && input.customPostFilterEnabled
  const checks: Array<{ value: string; max: number; label: string; step: number; openPromptEditor?: boolean }> = [
    { value: input.participantInstructions.trim(), max: EXPERIMENT_LIMITS.participantInstructionsMaxLength, label: 'The participant instructions', step: 0 },
    { value: input.consentText.trim(), max: EXPERIMENT_LIMITS.consentTextMaxLength, label: 'The informed consent text', step: 0 },
    { value: input.datasetName, max: EXPERIMENT_LIMITS.datasetNameMaxLength, label: 'The dataset name', step: 1 },
    { value: input.videoIds, max: EXPERIMENT_LIMITS.videoIdsMaxLength, label: 'The video list', step: 1 },
    { value: input.interactions, max: EXPERIMENT_LIMITS.importedInteractionsMaxLength, label: 'The imported interactions', step: 1 },
    { value: input.metadata, max: EXPERIMENT_LIMITS.importedMetadataMaxLength, label: 'The metadata notes', step: 1 },
    {
      value: input.experimentPurpose === 'training' && input.trainingVideoSelection === 'predefined' ? input.trainingVideoIds.trim() : '',
      max: EXPERIMENT_LIMITS.trainingVideoIdsMaxLength,
      label: 'The training video list',
      step: 2,
    },
    { value: customAlgorithm ? input.customAlgorithmName.trim() : '', max: EXPERIMENT_LIMITS.customAlgorithmNameMaxLength, label: 'The researcher-defined algorithm name', step: 2 },
    { value: customAlgorithm ? input.customAlgorithmCode : '', max: EXPERIMENT_LIMITS.pythonCodeMaxLength, label: 'The researcher-defined algorithm code', step: 2 },
    { value: customPre ? input.customPreFilterName.trim() : '', max: EXPERIMENT_LIMITS.customFilterNameMaxLength, label: 'The custom pre-filter name', step: 2 },
    { value: customPre ? input.customPreFilterCode : '', max: EXPERIMENT_LIMITS.pythonCodeMaxLength, label: 'The custom pre-filter code', step: 2 },
    { value: customPost ? input.customPostFilterName.trim() : '', max: EXPERIMENT_LIMITS.customFilterNameMaxLength, label: 'The custom post-filter name', step: 2 },
    { value: customPost ? input.customPostFilterCode : '', max: EXPERIMENT_LIMITS.pythonCodeMaxLength, label: 'The custom post-filter code', step: 2 },
    { value: input.participantMode === 'openCode' ? input.userIds : '', max: EXPERIMENT_LIMITS.userIdsMaxLength, label: 'The participant list', step: 3 },
    { value: input.openRouterModel, max: EXPERIMENT_LIMITS.openRouterModelMaxLength, label: 'The model ID', step: 3 },
    { value: input.syntheticSystemPrompt.trim(), max: EXPERIMENT_LIMITS.syntheticPromptMaxLength, label: 'The system prompt', step: 3, openPromptEditor: true },
    { value: input.syntheticChoicePrompt.trim(), max: EXPERIMENT_LIMITS.syntheticPromptMaxLength, label: 'The choice prompt', step: 3, openPromptEditor: true },
    { value: input.syntheticDecisionPrompt.trim(), max: EXPERIMENT_LIMITS.syntheticPromptMaxLength, label: 'The feedback prompt', step: 3, openPromptEditor: true },
    { value: input.syntheticQuestionnairePrompt.trim(), max: EXPERIMENT_LIMITS.syntheticPromptMaxLength, label: 'The questionnaire prompt', step: 3, openPromptEditor: true },
    { value: recommender && input.warmupEnabled ? input.warmupVideoIds.trim() : '', max: EXPERIMENT_LIMITS.warmupVideoIdsMaxLength, label: 'The warm-up video list', step: 4 },
  ]
  if (input.participantMode === 'synthetic') {
    for (const persona of input.syntheticPersonas) {
      checks.push(
        { value: persona.name.trim(), max: EXPERIMENT_LIMITS.syntheticPersonaNameMaxLength, label: 'A persona name', step: 3 },
        { value: persona.description.trim(), max: EXPERIMENT_LIMITS.syntheticPersonaDescriptionMaxLength, label: 'A persona description', step: 3 },
      )
    }
  }
  if (input.endFormEnabled) {
    for (const question of input.questions) {
      checks.push({ value: question.text.trim(), max: EXPERIMENT_LIMITS.questionTextMaxLength, label: 'A questionnaire question', step: 4 })
    }
  }
  const failed = checks.find((check) => check.value.length > check.max)
  if (!failed) return null
  return {
    message: `${failed.label} must contain at most ${failed.max.toLocaleString('en-US')} characters (it has ${failed.value.length.toLocaleString('en-US')}).`,
    step: failed.step,
    ...(failed.openPromptEditor ? { openPromptEditor: true } : {}),
  }
}

export function validateExperimentDraft(
  input: ExperimentDraftInput,
  options: { publish: boolean },
): ExperimentDraftIssue | null {
  const cleanName = input.name.trim()
  if (!cleanName) return { message: 'Experiment name is required.', step: 0 }
  if (cleanName.length > EXPERIMENT_LIMITS.nameMaxLength) {
    return { message: `The experiment name must contain at most ${EXPERIMENT_LIMITS.nameMaxLength} characters.`, step: 0 }
  }
  // Server string limits gate every save (drafts included): the server would refuse it otherwise.
  const tooLong = fieldLengthIssue(input)
  if (tooLong) return tooLong
  // The server refuses a save with an invalid completion URL (drafts included).
  const completionUrlIssue = completionUrlProblem(input.completionUrl.trim())
  if (completionUrlIssue) return { message: `The completion URL ${completionUrlIssue}.`, step: 4 }
  // Project files are part of the saved draft, so the P1 limits (paths, sizes,
  // count) and the entry module gate drafts too: the server would refuse the
  // save otherwise. The entry class and the environment only gate publishing.
  const projectArm = input.experimentPurpose === 'recommender'
    && input.customAlgorithmEnabled
    && input.customAlgorithmMode === 'project'
  const projectValidation = projectArm ? validateProjectFiles(input.customProjectFiles) : null
  if (projectValidation && !projectValidation.valid) {
    return { message: `Python project: ${projectValidation.errors[0]}`, step: 2 }
  }
  if (!options.publish) return null

  const {
    experimentPurpose,
    trainingVideoSelection,
    datasetMode,
    participantMode,
    algorithms,
    publishedAlgorithms,
    algorithmAssignmentMode,
    customAlgorithmEnabled,
    customAlgorithmName,
    customAlgorithmCode,
    customProjectEnvironmentId,
    projectEnvironments,
    pythonProjectsAvailable,
    preFilteringEnabled,
    customPreFilterEnabled,
    postFilteringEnabled,
    customPostFilterEnabled,
    warmupEnabled,
    interactionDepth,
    recommendationLimit,
    endFormEnabled,
    questions,
    syntheticPersonas,
  } = input
  const algorithmCount = algorithms.length + publishedAlgorithms.length + (customAlgorithmEnabled ? 1 : 0)
  const syntheticUsers = participantMode === 'synthetic'
  const syntheticRunCount = syntheticPersonas.reduce((sum, persona) => sum + persona.runCount, 0)
  const warmupVideoCount = warmupEnabled ? countNonEmptyLines(input.warmupVideoIds) : 0
  const trainingVideoCount = trainingVideoSelection === 'predefined' ? countNonEmptyLines(input.trainingVideoIds) : 0
  const participantEmails = parseParticipantEmails(input.participantEmailsText)

  if (experimentPurpose === 'recommender' && algorithmCount === 0) {
    return { message: 'Choose at least one baseline or define a custom algorithm.', step: 2 }
  }
  if (projectArm && !customAlgorithmName.trim()) {
    return { message: 'Give the researcher-defined algorithm a name, or disable it.', step: 2 }
  }
  if (
    experimentPurpose === 'recommender'
    && customAlgorithmEnabled
    && !projectArm
    && (!customAlgorithmName.trim() || !customAlgorithmCode.trim())
  ) {
    return { message: 'Give the researcher-defined algorithm a name and Python implementation, or disable it.', step: 2 }
  }
  if (
    experimentPurpose === 'recommender'
    && algorithmAssignmentMode === 'manual'
    && algorithmCount > 1
    && participantMode === 'openCode'
  ) {
    const validation = validateManualAlgorithmAssignments(input.userIds, [
      ...algorithms,
      ...publishedAlgorithms.map((algorithm) => publishedAlgorithmArmId(algorithm.publicationId)),
      ...(customAlgorithmEnabled && customAlgorithmName.trim() ? [customAlgorithmName.trim()] : []),
    ])
    if (!validation.valid) return { message: validation.errors.slice(0, 3).join(' '), step: 3 }
  }
  if (experimentPurpose === 'recommender' && customAlgorithmEnabled) {
    const cleanAlgorithmName = customAlgorithmName.trim()
    if (cleanAlgorithmName.length > EXPERIMENT_LIMITS.customAlgorithmNameMaxLength) {
      return {
        message: `The researcher-defined algorithm name must contain at most ${EXPERIMENT_LIMITS.customAlgorithmNameMaxLength} characters.`,
        step: 2,
      }
    }
    if (BASELINE_ALGORITHMS.some((algorithm) => algorithm.id.toLowerCase() === cleanAlgorithmName.toLowerCase())) {
      return { message: 'Choose a researcher-defined algorithm name that does not match a built-in algorithm ID.', step: 2 }
    }
    if (projectArm && projectValidation) {
      if (pythonProjectsAvailable === false) return { message: PYTHON_PROJECTS_UNAVAILABLE_MESSAGE, step: 2 }
      if (!projectValidation.publishable) return { message: `Python project: ${projectValidation.errors[0]}`, step: 2 }
      if (customProjectEnvironmentId && projectEnvironments !== null) {
        const environment = projectEnvironments.find((item) => item.id === customProjectEnvironmentId)
        if (!environment) {
          return { message: 'The selected environment no longer exists. Choose the base environment or one of your ready environments.', step: 2 }
        }
        if (environment.status === 'building') {
          return { message: 'The selected environment is still building. Wait until it is ready, or publish with the base environment.', step: 2 }
        }
        if (environment.status !== 'ready') {
          return { message: 'The selected environment failed to build. Rebuild it from the dashboard, or choose the base environment.', step: 2 }
        }
      }
    } else {
      const pythonError = validatePythonMethodStructure('algorithm', customAlgorithmCode)
      if (pythonError) return { message: `Researcher-defined algorithm: ${pythonError}`, step: 2 }
    }
  }
  if (
    experimentPurpose === 'recommender'
    && preFilteringEnabled
    && customPreFilterEnabled
    && (!input.customPreFilterName.trim() || !input.customPreFilterCode.trim())
  ) {
    return { message: 'Give the custom pre-filter a name and implementation, or disable it.', step: 2 }
  }
  if (experimentPurpose === 'recommender' && preFilteringEnabled && customPreFilterEnabled) {
    const pythonError = validatePythonMethodStructure('pre', input.customPreFilterCode)
    if (pythonError) return { message: `Custom pre-filter: ${pythonError}`, step: 2 }
  }
  if (
    experimentPurpose === 'recommender'
    && postFilteringEnabled
    && customPostFilterEnabled
    && (!input.customPostFilterName.trim() || !input.customPostFilterCode.trim())
  ) {
    return { message: 'Give the custom post-filter a name and implementation, or disable it.', step: 2 }
  }
  if (experimentPurpose === 'recommender' && postFilteringEnabled && customPostFilterEnabled) {
    const pythonError = validatePythonMethodStructure('post', input.customPostFilterCode)
    if (pythonError) return { message: `Custom post-filter: ${pythonError}`, step: 2 }
  }
  if (
    experimentPurpose === 'recommender'
    && algorithmAssignmentMode === 'manual'
    && algorithmCount > 1
    && participantMode === 'openCode'
    && countNonEmptyLines(input.userIds) === 0
  ) {
    return {
      message: 'Manual recommender assignment needs participant IDs with an algorithm_id column, or use round-robin assignment.',
      step: 3,
    }
  }
  if (input.feedbackTypes.length === 0) return { message: 'Choose at least one feedback signal.', step: 4 }
  // A published study needs at least one video per participant; the upper
  // bound mirrors the server schema so the client never rejects what the
  // server accepts.
  if (!Number.isInteger(interactionDepth) || interactionDepth < 1 || interactionDepth > EXPERIMENT_LIMITS.interactionDepth.max) {
    return { message: `Videos per participant must be between 1 and ${EXPERIMENT_LIMITS.interactionDepth.max.toLocaleString()}.`, step: 4 }
  }
  if (participantMode === 'synthetic' && interactionDepth > SYNTHETIC_LIMITS.maxInteractionsPerParticipant) {
    return { message: `Synthetic runs support at most ${SYNTHETIC_LIMITS.maxInteractionsPerParticipant} videos per participant.`, step: 4 }
  }
  if (
    !Number.isInteger(recommendationLimit)
    || recommendationLimit < EXPERIMENT_LIMITS.recommendationLimit.min
    || recommendationLimit > EXPERIMENT_LIMITS.recommendationLimit.max
  ) {
    return {
      message: `Recommendations shown must be between ${EXPERIMENT_LIMITS.recommendationLimit.min} and ${EXPERIMENT_LIMITS.recommendationLimit.max}.`,
      step: 4,
    }
  }
  if (syntheticUsers && !input.openRouterModel.trim()) return { message: 'Choose a model for synthetic users.', step: 3 }
  if (syntheticUsers && isMissingOpenRouterKey(input.openRouterKey)) {
    return { message: OPENROUTER_KEY_REQUIRED_MESSAGE, step: 3 }
  }
  if (syntheticUsers && input.openRouterModel.trim().length > EXPERIMENT_LIMITS.openRouterModelMaxLength) {
    return { message: `The model ID must contain at most ${EXPERIMENT_LIMITS.openRouterModelMaxLength} characters.`, step: 3 }
  }
  if (participantMode === 'emailInvites') {
    const enteredEmails = input.participantEmailsText
      .split(/[\n,;]+/)
      .map((email) => email.trim())
      .filter(Boolean)
    if (participantEmails.length === 0) return { message: 'Add at least one participant email address.', step: 3 }
    if (enteredEmails.some((email) => !EMAIL_RE.test(email) || email.length > EXPERIMENT_LIMITS.participantEmailMaxLength)) {
      return { message: 'Every participant email address must be valid.', step: 3 }
    }
    if (participantEmails.length > EXPERIMENT_LIMITS.participantEmailsMax) {
      return {
        message: `Email invitation studies support at most ${EXPERIMENT_LIMITS.participantEmailsMax.toLocaleString()} recipients.`,
        step: 3,
      }
    }
  }
  if (participantMode === 'synthetic') {
    if (syntheticPersonas.length > EXPERIMENT_LIMITS.syntheticPersonasMax) {
      return { message: `Synthetic studies support at most ${EXPERIMENT_LIMITS.syntheticPersonasMax} personas.`, step: 3 }
    }
    if (syntheticPersonas.some((persona) => !persona.name.trim() || !persona.description.trim())) {
      return { message: 'Give every synthetic persona a name and description.', step: 3 }
    }
    if (syntheticPersonas.some((persona) => (
      persona.name.trim().length > EXPERIMENT_LIMITS.syntheticPersonaNameMaxLength
      || persona.description.trim().length > EXPERIMENT_LIMITS.syntheticPersonaDescriptionMaxLength
    ))) {
      return {
        message: `Persona names must contain at most ${EXPERIMENT_LIMITS.syntheticPersonaNameMaxLength} characters and descriptions at most ${EXPERIMENT_LIMITS.syntheticPersonaDescriptionMaxLength.toLocaleString()}.`,
        step: 3,
      }
    }
    const runBounds = EXPERIMENT_LIMITS.syntheticPersonaRunCount
    if (
      syntheticPersonas.some((persona) => !Number.isInteger(persona.runCount) || persona.runCount < runBounds.min || persona.runCount > runBounds.max)
    ) {
      return { message: `Each persona must run the experiment between ${runBounds.min} and ${runBounds.max} times.`, step: 3 }
    }
    if (syntheticRunCount > SYNTHETIC_LIMITS.maxTotalPersonaRuns) {
      return { message: `Synthetic studies support at most ${SYNTHETIC_LIMITS.maxTotalPersonaRuns} total persona runs.`, step: 3 }
    }
    const prompts = [input.syntheticSystemPrompt, input.syntheticChoicePrompt, input.syntheticDecisionPrompt, input.syntheticQuestionnairePrompt]
    if (prompts.some((prompt) => prompt.length > EXPERIMENT_LIMITS.syntheticPromptMaxLength)) {
      return {
        message: `Each synthetic prompt must contain at most ${EXPERIMENT_LIMITS.syntheticPromptMaxLength.toLocaleString()} characters.`,
        step: 3,
        openPromptEditor: true,
      }
    }
    const promptErrors = [
      ...validateSyntheticPromptTemplate('system', input.syntheticSystemPrompt),
      ...(experimentPurpose === 'recommender'
        ? validateSyntheticPromptTemplate('choice', input.syntheticChoicePrompt)
        : []),
      ...validateSyntheticPromptTemplate('feedback', input.syntheticDecisionPrompt),
      ...(endFormEnabled && questions.some((question) => question.text.trim())
        ? validateSyntheticPromptTemplate('questionnaire', input.syntheticQuestionnairePrompt)
        : []),
    ]
    if (promptErrors.length > 0) return { message: promptErrors.slice(0, 3).join(' '), step: 3, openPromptEditor: true }
  }
  if (participantMode !== 'openCode' && algorithmAssignmentMode === 'manual') {
    return { message: 'Email and synthetic participants use automatic round-robin algorithm assignment.', step: 3 }
  }
  if (datasetMode === 'existing' && !input.selectedExistingDatasetId) {
    return { message: 'Choose one of the available datasets.', step: 1 }
  }
  if (datasetMode === 'existing' && !input.hasSelectedExistingDatabase) {
    return { message: 'Wait for the selected dataset to finish loading, or choose another available dataset.', step: 1 }
  }
  if (datasetMode === 'platform' && parsePlatformVideoSelection(input.videoIds).length === 0) {
    return { message: 'Pick at least one video from this platform.', step: 1 }
  }
  if (
    datasetMode === 'videoIds'
    && countNonEmptyLines(input.videoIds) === 0
    && !(experimentPurpose === 'training' && trainingVideoSelection === 'predefined')
  ) {
    return { message: 'Provide at least one video ID or load a video CSV file.', step: 1 }
  }
  if (datasetMode === 'interactions' && !input.interactions.trim()) {
    return { message: 'Paste user-item feedback rows or load a feedback CSV file.', step: 1 }
  }
  if (datasetMode === 'interactions') {
    const validation = validateInteractionImport(input.interactions)
    if (!validation.valid) return { message: validation.errors.slice(0, 3).join(' '), step: 1 }
  }
  if (experimentPurpose === 'training' && trainingVideoSelection === 'predefined' && trainingVideoCount === 0) {
    return { message: 'Add at least one predefined video ID or choose random video selection.', step: 2 }
  }
  if (experimentPurpose === 'training' && trainingVideoSelection === 'predefined' && trainingVideoCount > MAX_PREDEFINED_TRAINING_VIDEOS) {
    return { message: `Training studies support at most ${MAX_PREDEFINED_TRAINING_VIDEOS} predefined videos.`, step: 2 }
  }
  if (endFormEnabled && questions.some((question) => question.text.trim().length > EXPERIMENT_LIMITS.questionTextMaxLength)) {
    return {
      message: `Each questionnaire question must contain at most ${EXPERIMENT_LIMITS.questionTextMaxLength.toLocaleString()} characters.`,
      step: 4,
    }
  }
  if (
    experimentPurpose === 'training'
    && trainingVideoSelection === 'predefined'
    && namesUnusableVideo(datasetMode, input.trainingVideoIds, input.videoIds)
  ) {
    return {
      message: datasetMode === 'platform'
        ? 'Every predefined entry must be one of the picked platform videos, a YouTube ID or URL, or a direct video URL.'
        : 'Every predefined entry must be a valid YouTube ID, YouTube URL, or direct video URL.',
      step: 2,
    }
  }
  if (experimentPurpose === 'recommender' && warmupEnabled && warmupVideoCount === 0) {
    return { message: 'Add at least one warmup video ID or disable the warmup phase.', step: 4 }
  }
  if (experimentPurpose === 'recommender' && warmupVideoCount > MAX_WARMUP_VIDEOS) {
    return { message: `The warmup phase supports at most ${MAX_WARMUP_VIDEOS} videos.`, step: 4 }
  }
  if (
    experimentPurpose === 'recommender'
    && warmupEnabled
    && (
      !Number.isInteger(input.warmupMinWatchSeconds)
      || input.warmupMinWatchSeconds < EXPERIMENT_LIMITS.warmupMinWatchSeconds.min
      || input.warmupMinWatchSeconds > EXPERIMENT_LIMITS.warmupMinWatchSeconds.max
    )
  ) {
    return {
      message: `Warmup watch time must be between ${EXPERIMENT_LIMITS.warmupMinWatchSeconds.min} and ${EXPERIMENT_LIMITS.warmupMinWatchSeconds.max} seconds.`,
      step: 4,
    }
  }
  if (
    experimentPurpose === 'recommender'
    && warmupEnabled
    && namesUnusableVideo(datasetMode, input.warmupVideoIds, input.videoIds)
  ) {
    return {
      message: datasetMode === 'platform'
        ? 'Every warmup entry must be one of the picked platform videos, a YouTube ID or URL, or a direct video URL.'
        : 'Every warmup entry must be a valid YouTube ID, YouTube URL, or direct video URL.',
      step: 4,
    }
  }
  return null
}

/**
 * A warm-up or training list names a video the study cannot have: neither a
 * YouTube or direct reference nor (platform study) one of the picked platform
 * videos. An existing-dataset study names its dataset's videos by id, which
 * are only known on the server.
 */
function namesUnusableVideo(datasetMode: DatasetMode, entries: string, videoIds: string): boolean {
  if (datasetMode === 'existing') return false
  const picked = new Set(datasetMode === 'platform' ? parsePlatformVideoSelection(videoIds).map((video) => video.id) : [])
  return parseExternalVideoIds(entries).some((video) => video.source === 'unsupported' && !picked.has(video.sourceId))
}
