import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import {
  getSharedResearchDatasetDatabase,
  getSharedResearchDatasets,
  sendResearchExperimentInvitations,
  startResearchSyntheticRuns,
  type ResearchInvitationDelivery,
} from '../api/endpoints.ts'
import type { PublishedAlgorithmDetail, SharedResearchDatasetSummary } from '../api/types.ts'
import { useAuth } from '../context/useAuth.ts'
import { DEFAULT_ALGORITHM_PYTHON } from '../lib/algorithmConfiguration.ts'
import { DEFAULT_ENVIRONMENT_BASE_ID, RESEARCH_ERROR_CODES } from '../lib/experimentContract.ts'
import { parseParticipantEmails, validateExperimentDraft } from '../lib/experimentDraftValidation.ts'
import {
  ExperimentSyncConflictError,
  POST_FILTER_METHODS,
  PRE_FILTER_METHODS,
  countNonEmptyLines,
  createExperimentCode,
  createId,
  csvToVideoLines,
  loadOwnedExperimentFromBackend,
  type AlgorithmAssignmentMode,
  type CustomAlgorithmMode,
  type DatasetMode,
  type ExperimentDatabase,
  type ExperimentDraft,
  type ExperimentPurpose,
  type FeedbackQuestion,
  type FeedbackType,
  type ParticipantMode,
  type PostFilterMethod,
  type PreFilterMethod,
  type SyntheticPersona,
  type TrainingVideoSelection,
  type VideoFormat,
  isExperimentDatabase,
  normalizeExperimentDatabase,
  upsertExperiment,
  validateInteractionImport,
} from '../lib/experiments.ts'
import { DEFAULT_POST_FILTER_PYTHON, DEFAULT_PRE_FILTER_PYTHON } from '../lib/filterConfiguration.ts'
import { useModalFocus } from '../lib/modalFocus.ts'
import type { ProjectFiles } from '../lib/pythonProjects.ts'
import { OPENROUTER_KEY_REQUIREMENT, pythonProjectAvailability } from '../lib/researchCapabilities.ts'
import { useProjectEnvironments } from '../lib/useProjectEnvironments.ts'
import { useResearchCapabilities } from '../lib/useResearchCapabilities.ts'
import {
  DEFAULT_SYNTHETIC_PROMPTS,
  createSyntheticPromptDefaults,
  type SyntheticPromptKind,
} from '../lib/syntheticPrompts.ts'
import { PAGE_CSS } from './create-experiment/BuilderStyles.ts'
import BuilderSummary from './create-experiment/BuilderSummary.tsx'
import DataStep from './create-experiment/DataStep.tsx'
import ParticipantFlowStep from './create-experiment/ParticipantFlowStep.tsx'
import ParticipantsStep from './create-experiment/ParticipantsStep.tsx'
import PromptEditorDialog from './create-experiment/PromptEditorDialog.tsx'
import PublishConfirmationDialog from './create-experiment/PublishConfirmationDialog.tsx'
import RecommenderStep from './create-experiment/RecommenderStep.tsx'
import ReviewStep from './create-experiment/ReviewStep.tsx'
import StudyStep from './create-experiment/StudyStep.tsx'
import SyntheticReplaceDialog from './create-experiment/SyntheticReplaceDialog.tsx'
import TrainingSelectionStep from './create-experiment/TrainingSelectionStep.tsx'
import { BUILDER_STEPS, defaultPersona } from './create-experiment/options.ts'
import { usePublishedAlgorithmCatalog } from './create-experiment/usePublishedAlgorithmCatalog.ts'

export default function CreateExperimentPage() {
  const navigate = useNavigate()
  const { id: editingExperimentId = '' } = useParams<{ id: string }>()
  const { user } = useAuth()
  const [experimentId] = useState(() => editingExperimentId || createId())
  const [loadedCode, setLoadedCode] = useState('')
  const [regeneratedCode, setRegeneratedCode] = useState('')
  const [originalCreatedAt, setOriginalCreatedAt] = useState('')
  // Server optimistic-concurrency version (contract C2); 0 until the first save.
  const [syncVersion, setSyncVersion] = useState(0)
  const [syncConflict, setSyncConflict] = useState<string | null>(null)
  const [reloadAttempt, setReloadAttempt] = useState(0)
  const [syntheticReplaceTarget, setSyntheticReplaceTarget] = useState<string | null>(null)
  const [editingLoading, setEditingLoading] = useState(Boolean(editingExperimentId))
  const [name, setName] = useState('Recommender Study')
  const [experimentPurpose, setExperimentPurpose] = useState<ExperimentPurpose>('recommender')
  const [trainingVideoSelection, setTrainingVideoSelection] = useState<TrainingVideoSelection>('random')
  const [trainingVideoIds, setTrainingVideoIds] = useState('')
  const [participantInstructions, setParticipantInstructions] = useState('')
  const [datasetMode, setDatasetMode] = useState<DatasetMode>('existing')
  const [datasetName, setDatasetName] = useState('')
  const [availableDatasets, setAvailableDatasets] = useState<SharedResearchDatasetSummary[]>([])
  const [availableDatasetsLoading, setAvailableDatasetsLoading] = useState(true)
  const [availableDatasetsError, setAvailableDatasetsError] = useState<string | null>(null)
  const [selectedExistingDatasetId, setSelectedExistingDatasetId] = useState('')
  const [selectedExistingDatabase, setSelectedExistingDatabase] = useState<ExperimentDatabase | null>(null)
  const [existingDatasetLoadingId, setExistingDatasetLoadingId] = useState<string | null>(null)
  const existingDatasetRequest = useRef(0)
  const [videoIds, setVideoIds] = useState('')
  const [interactions, setInteractions] = useState('')
  const [metadata, setMetadata] = useState('')
  const [videoFormat, setVideoFormat] = useState<VideoFormat>('long')
  const [userIds, setUserIds] = useState('')
  const [participantMode, setParticipantMode] = useState<ParticipantMode>('openCode')
  const [participantEmailsText, setParticipantEmailsText] = useState('')
  const [openRouterKey, setOpenRouterKey] = useState('')
  const [openRouterModel, setOpenRouterModel] = useState('openai/gpt-4.1-mini')
  const [syntheticPersonas, setSyntheticPersonas] = useState<SyntheticPersona[]>([defaultPersona(0)])
  const [syntheticSystemPrompt, setSyntheticSystemPrompt] = useState(DEFAULT_SYNTHETIC_PROMPTS.system)
  const [syntheticChoicePrompt, setSyntheticChoicePrompt] = useState(DEFAULT_SYNTHETIC_PROMPTS.choice)
  const [syntheticDecisionPrompt, setSyntheticDecisionPrompt] = useState(DEFAULT_SYNTHETIC_PROMPTS.feedback)
  const [syntheticQuestionnairePrompt, setSyntheticQuestionnairePrompt] = useState(DEFAULT_SYNTHETIC_PROMPTS.questionnaire)
  const [customizedPrompts, setCustomizedPrompts] = useState<Record<SyntheticPromptKind, boolean>>({
    system: false,
    choice: false,
    feedback: false,
    questionnaire: false,
  })
  const [algorithms, setAlgorithms] = useState<string[]>(['popularity', 'content-tags', 'python-http'])
  const [publishedAlgorithms, setPublishedAlgorithms] = useState<PublishedAlgorithmDetail[]>([])
  const [algorithmAssignmentMode, setAlgorithmAssignmentMode] = useState<AlgorithmAssignmentMode>('roundRobin')
  const [customAlgorithmEnabled, setCustomAlgorithmEnabled] = useState(false)
  const [customAlgorithmName, setCustomAlgorithmName] = useState('')
  const [customAlgorithmCode, setCustomAlgorithmCode] = useState(DEFAULT_ALGORITHM_PYTHON)
  const [customAlgorithmMode, setCustomAlgorithmMode] = useState<CustomAlgorithmMode>('function')
  const [customProjectFiles, setCustomProjectFiles] = useState<ProjectFiles>({})
  const [customProjectEnvironmentId, setCustomProjectEnvironmentId] = useState('')
  const [preFilteringEnabled, setPreFilteringEnabled] = useState(false)
  const [preFilterMethods, setPreFilterMethods] = useState<PreFilterMethod[]>([])
  const [postFilteringEnabled, setPostFilteringEnabled] = useState(false)
  const [postFilterMethods, setPostFilterMethods] = useState<PostFilterMethod[]>([])
  const [customPreFilterEnabled, setCustomPreFilterEnabled] = useState(false)
  const [customPreFilterName, setCustomPreFilterName] = useState('')
  const [customPreFilterCode, setCustomPreFilterCode] = useState(DEFAULT_PRE_FILTER_PYTHON)
  const [customPostFilterEnabled, setCustomPostFilterEnabled] = useState(false)
  const [customPostFilterName, setCustomPostFilterName] = useState('')
  const [customPostFilterCode, setCustomPostFilterCode] = useState(DEFAULT_POST_FILTER_PYTHON)
  const [warmupEnabled, setWarmupEnabled] = useState(false)
  const [warmupVideoIds, setWarmupVideoIds] = useState('')
  const [warmupMinWatchSeconds, setWarmupMinWatchSeconds] = useState(5)
  const [feedbackTypes, setFeedbackTypes] = useState<FeedbackType[]>(['likeDislike', 'implicit'])
  const [interactionDepth, setInteractionDepth] = useState(20)
  const [recommendationLimit, setRecommendationLimit] = useState(20)
  const [endFormEnabled, setEndFormEnabled] = useState(true)
  const [questions, setQuestions] = useState<FeedbackQuestion[]>([
    { id: createId(), text: 'The recommendations matched my interests.', type: 'agreement' },
  ])
  const [shareData, setShareData] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [csvImportMessage, setCsvImportMessage] = useState<string | null>(null)
  const [interactionImportMessage, setInteractionImportMessage] = useState<string | null>(null)
  const [activeStep, setActiveStep] = useState(0)
  const [saving, setSaving] = useState(false)
  const [invitationDeliveries, setInvitationDeliveries] = useState<ResearchInvitationDelivery[]>([])
  const [publishConfirmationOpen, setPublishConfirmationOpen] = useState(false)
  const [promptEditorOpen, setPromptEditorOpen] = useState(false)
  const publishDialogRef = useRef<HTMLDivElement>(null)
  const promptEditorRef = useRef<HTMLDivElement>(null)
  const syntheticReplaceDialogRef = useRef<HTMLDivElement>(null)

  const generatedCode = useMemo(() => createExperimentCode(name), [name])
  const code = loadedCode || regeneratedCode || generatedCode
  const interactionValidation = useMemo(
    () => interactions.trim() ? validateInteractionImport(interactions) : null,
    [interactions],
  )
  const selectedExistingDataset = availableDatasets.find(
    (dataset) => dataset.id === selectedExistingDatasetId,
  ) ?? null
  const videoCount = datasetMode === 'existing'
    ? selectedExistingDataset?.videoCount ?? 0
    : datasetMode === 'interactions'
      ? interactionValidation?.valid ? interactionValidation.videoCount : 0
      : countNonEmptyLines(videoIds)
  const userCount = datasetMode === 'interactions' && interactionValidation?.valid
    ? interactionValidation.userCount
    : datasetMode === 'existing' && selectedExistingDataset
      ? selectedExistingDataset.userCount
    : countNonEmptyLines(userIds)
  const warmupVideoCount = warmupEnabled ? countNonEmptyLines(warmupVideoIds) : 0
  const trainingVideoCount = trainingVideoSelection === 'predefined' ? countNonEmptyLines(trainingVideoIds) : 0
  const participantEmails = useMemo(() => parseParticipantEmails(participantEmailsText), [participantEmailsText])
  const syntheticRunCount = syntheticPersonas.reduce((sum, persona) => sum + persona.runCount, 0)
  const syntheticUsers = participantMode === 'synthetic'
  const algorithmCount = algorithms.length + publishedAlgorithms.length + (customAlgorithmEnabled ? 1 : 0)
  const projectArm = experimentPurpose === 'recommender' && customAlgorithmEnabled && customAlgorithmMode === 'project'
  const { capabilities } = useResearchCapabilities(Boolean(user))
  const projectAvailability = pythonProjectAvailability(capabilities)
  const projectEnvironments = useProjectEnvironments(projectArm)
  const selectedProjectEnvironment = customProjectEnvironmentId
    ? projectEnvironments.environments?.find((environment) => environment.id === customProjectEnvironmentId) ?? null
    : null
  const customAlgorithmSummary = experimentPurpose === 'recommender' && customAlgorithmEnabled
    ? `${customAlgorithmName.trim() || 'Unnamed'} — ${projectArm
      ? `Python project (${Object.keys(customProjectFiles).length} file${Object.keys(customProjectFiles).length === 1 ? '' : 's'}, ${customProjectEnvironmentId ? `environment ${selectedProjectEnvironment?.name ?? customProjectEnvironmentId}` : `base ${DEFAULT_ENVIRONMENT_BASE_ID}`})`
      : 'quick function'}`
    : null
  const filterMethodCount = (preFilteringEnabled ? preFilterMethods.length + (customPreFilterEnabled ? 1 : 0) : 0)
    + (postFilteringEnabled ? postFilterMethods.length + (customPostFilterEnabled ? 1 : 0) : 0)
  const preFilterCount = preFilteringEnabled ? preFilterMethods.length + (customPreFilterEnabled ? 1 : 0) : 0
  const postFilterCount = postFilteringEnabled ? postFilterMethods.length + (customPostFilterEnabled ? 1 : 0) : 0
  const needsRatings = experimentPurpose === 'recommender' && datasetMode === 'videoIds' && algorithms.includes('item-knn')
  const builderSteps = experimentPurpose === 'training'
    ? ['Study', 'Data', 'Video selection', 'Participants', 'Participant flow', 'Review']
    : BUILDER_STEPS
  const generatedPromptDefaults = useMemo(() => createSyntheticPromptDefaults({
    experimentPurpose,
    videoFormat,
    feedbackTypes,
    endFormEnabled,
    questionCount: questions.filter((question) => question.text.trim()).length,
  }), [endFormEnabled, experimentPurpose, feedbackTypes, questions, videoFormat])

  useEffect(() => {
    if (!customizedPrompts.system) setSyntheticSystemPrompt(generatedPromptDefaults.system)
    if (!customizedPrompts.choice) setSyntheticChoicePrompt(generatedPromptDefaults.choice)
    if (!customizedPrompts.feedback) setSyntheticDecisionPrompt(generatedPromptDefaults.feedback)
    if (!customizedPrompts.questionnaire) setSyntheticQuestionnairePrompt(generatedPromptDefaults.questionnaire)
  }, [customizedPrompts, generatedPromptDefaults])

  useEffect(() => {
    let cancelled = false
    setAvailableDatasetsLoading(true)
    setAvailableDatasetsError(null)
    getSharedResearchDatasets()
      .then((page) => {
        if (!cancelled) setAvailableDatasets(page.items)
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setAvailableDatasetsError(
            loadError instanceof Error ? loadError.message : 'Could not load the available datasets.',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setAvailableDatasetsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!editingExperimentId || !user) {
      setEditingLoading(false)
      return
    }
    let cancelled = false
    setEditingLoading(true)
    setError(null)
    loadOwnedExperimentFromBackend(editingExperimentId, user.id)
      .then((payload) => {
        if (cancelled) return
        if (!payload || payload.experiment.id !== editingExperimentId) {
          throw new Error('The saved experiment has an invalid definition.')
        }
        const { experiment } = payload
        setSyncVersion(experiment.syncVersion)
        setSyncConflict(null)
        setLoadedCode(experiment.code ?? '')
        setOriginalCreatedAt(experiment.createdAt ?? '')
        setName(experiment.name)
        setExperimentPurpose(experiment.experimentPurpose === 'training' ? 'training' : 'recommender')
        setTrainingVideoSelection(experiment.trainingVideoSelection === 'predefined' ? 'predefined' : 'random')
        setTrainingVideoIds(experiment.trainingVideoIds ?? '')
        setParticipantInstructions(experiment.participantInstructions ?? '')
        setDatasetMode(experiment.datasetMode ?? 'existing')
        setDatasetName(experiment.datasetName ?? '')
        setVideoIds(experiment.videoIds ?? '')
        setInteractions(experiment.interactions ?? '')
        setMetadata(experiment.metadata ?? '')
        setVideoFormat(experiment.videoFormat === 'short' ? 'short' : 'long')
        setUserIds(experiment.userIds ?? '')
        setParticipantMode(experiment.participantMode ?? 'openCode')
        setParticipantEmailsText((experiment.participantEmails ?? []).join('\n'))
        setOpenRouterModel(experiment.openRouterModel || 'openai/gpt-4.1-mini')
        setSyntheticPersonas(experiment.syntheticPersonas?.length ? experiment.syntheticPersonas : [defaultPersona(0)])
        setSyntheticSystemPrompt(experiment.syntheticSystemPrompt || DEFAULT_SYNTHETIC_PROMPTS.system)
        setSyntheticChoicePrompt(experiment.syntheticChoicePrompt || DEFAULT_SYNTHETIC_PROMPTS.choice)
        setSyntheticDecisionPrompt(experiment.syntheticDecisionPrompt || DEFAULT_SYNTHETIC_PROMPTS.feedback)
        setSyntheticQuestionnairePrompt(experiment.syntheticQuestionnairePrompt || DEFAULT_SYNTHETIC_PROMPTS.questionnaire)
        setAlgorithms(experiment.algorithms ?? [])
        setPublishedAlgorithms(experiment.publishedAlgorithms ?? [])
        setAlgorithmAssignmentMode(experiment.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin')
        setCustomAlgorithmEnabled(Boolean(experiment.customAlgorithmName || experiment.customAlgorithmCode || experiment.customAlgorithmMode === 'project'))
        setCustomAlgorithmName(experiment.customAlgorithmName ?? '')
        setCustomAlgorithmCode(experiment.customAlgorithmCode || DEFAULT_ALGORITHM_PYTHON)
        setCustomAlgorithmMode(experiment.customAlgorithmMode === 'project' ? 'project' : 'function')
        setCustomProjectFiles(experiment.customProjectFiles ?? {})
        setCustomProjectEnvironmentId(experiment.customProjectEnvironmentId ?? '')
        setPreFilteringEnabled(Boolean(experiment.preFilterMethods?.length || experiment.customPreFilterName))
        setPreFilterMethods(experiment.preFilterMethods ?? [])
        setCustomPreFilterEnabled(Boolean(experiment.customPreFilterName || experiment.customPreFilterCode))
        setCustomPreFilterName(experiment.customPreFilterName ?? '')
        setCustomPreFilterCode(experiment.customPreFilterCode || DEFAULT_PRE_FILTER_PYTHON)
        setPostFilteringEnabled(Boolean(experiment.postFilterMethods?.length || experiment.customPostFilterName))
        setPostFilterMethods(experiment.postFilterMethods ?? [])
        setCustomPostFilterEnabled(Boolean(experiment.customPostFilterName || experiment.customPostFilterCode))
        setCustomPostFilterName(experiment.customPostFilterName ?? '')
        setCustomPostFilterCode(experiment.customPostFilterCode || DEFAULT_POST_FILTER_PYTHON)
        setWarmupEnabled(Boolean(experiment.warmupVideoIds))
        setWarmupVideoIds(experiment.warmupVideoIds ?? '')
        setWarmupMinWatchSeconds(experiment.warmupMinWatchSeconds ?? 5)
        setFeedbackTypes(experiment.feedbackTypes ?? [])
        setInteractionDepth(experiment.interactionDepth ?? 20)
        setRecommendationLimit(experiment.recommendationLimit ?? 20)
        setEndFormEnabled(Boolean(experiment.endFormEnabled))
        setQuestions(experiment.questions?.length ? experiment.questions : [{ id: createId(), text: '', type: 'text' }])
        setShareData(Boolean(experiment.shareData))
        if (experiment.datasetMode === 'existing' && isExperimentDatabase(payload.database)) {
          setSelectedExistingDatasetId(`saved:${editingExperimentId}`)
          setSelectedExistingDatabase(payload.database)
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : 'Could not load this draft.')
      })
      .finally(() => {
        if (!cancelled) setEditingLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [editingExperimentId, reloadAttempt, user])

  const catalog = usePublishedAlgorithmCatalog({
    setPublishedAlgorithms,
    customAlgorithmEnabled,
    customAlgorithmName,
    customAlgorithmCode,
    onAdoptAlgorithm: (detail) => {
      setCustomAlgorithmEnabled(true)
      setCustomAlgorithmName(detail.name)
      setCustomAlgorithmCode(detail.source)
    },
  })

  const openRouterKeyRule = OPENROUTER_KEY_REQUIREMENT

  const closePublishConfirmation = useCallback(() => setPublishConfirmationOpen(false), [])
  const closePromptEditor = useCallback(() => setPromptEditorOpen(false), [])
  const closeSyntheticReplace = useCallback(() => {
    if (!saving) setSyntheticReplaceTarget(null)
  }, [saving])
  useModalFocus(publishDialogRef, { open: publishConfirmationOpen, onClose: closePublishConfirmation })
  useModalFocus(promptEditorRef, { open: promptEditorOpen, onClose: closePromptEditor })
  useModalFocus(syntheticReplaceDialogRef, { open: Boolean(syntheticReplaceTarget), onClose: closeSyntheticReplace })

  function chooseDatasetMode(mode: DatasetMode) {
    setDatasetMode(mode)
    if (mode !== 'existing') return
    setDatasetName(selectedExistingDataset?.datasetName || selectedExistingDataset?.name || '')
  }

  async function chooseSharedDataset(dataset: SharedResearchDatasetSummary) {
    const request = ++existingDatasetRequest.current
    setSelectedExistingDatasetId(dataset.id)
    setSelectedExistingDatabase(null)
    setExistingDatasetLoadingId(dataset.id)
    setAvailableDatasetsError(null)
    setDatasetName(dataset.datasetName || dataset.name)
    try {
      const payload = await getSharedResearchDatasetDatabase(dataset.id)
      if (!isExperimentDatabase(payload.database)) throw new Error('The selected dataset has an invalid database.')
      if (request === existingDatasetRequest.current) setSelectedExistingDatabase(normalizeExperimentDatabase(payload.database))
    } catch (loadError) {
      if (request === existingDatasetRequest.current) {
        setAvailableDatasetsError(
          loadError instanceof Error ? loadError.message : 'Could not load the selected dataset.',
        )
      }
    } finally {
      if (request === existingDatasetRequest.current) setExistingDatasetLoadingId(null)
    }
  }

  function toggleAlgorithm(id: string, checked: boolean) {
    setAlgorithms((current) => (checked ? Array.from(new Set([...current, id])) : current.filter((item) => item !== id)))
  }

  function togglePreFilter(id: PreFilterMethod, checked: boolean) {
    setPreFilterMethods((current) => {
      const selected = new Set(checked ? [...current, id] : current.filter((item) => item !== id))
      return PRE_FILTER_METHODS.map((method) => method.id).filter((method) => selected.has(method))
    })
  }

  function togglePostFilter(id: PostFilterMethod, checked: boolean) {
    setPostFilterMethods((current) => {
      const selected = new Set(checked ? [...current, id] : current.filter((item) => item !== id))
      return POST_FILTER_METHODS.map((method) => method.id).filter((method) => selected.has(method))
    })
  }

  function toggleFeedback(id: FeedbackType, checked: boolean) {
    setFeedbackTypes((current) => (checked ? Array.from(new Set([...current, id])) : current.filter((item) => item !== id)))
  }

  function chooseParticipantMode(mode: ParticipantMode) {
    setParticipantMode(mode)
    setInvitationDeliveries([])
    if (mode !== 'openCode') setAlgorithmAssignmentMode('roundRobin')
  }

  function setSyntheticPersonaCount(count: number) {
    const nextCount = Math.max(1, Math.min(50, Math.round(count) || 1))
    setSyntheticPersonas((current) => (
      nextCount <= current.length
        ? current.slice(0, nextCount)
        : [
            ...current,
            ...Array.from({ length: nextCount - current.length }, (_, index) => defaultPersona(current.length + index)),
          ]
    ))
  }

  function updateSyntheticPersona(id: string, patch: Partial<SyntheticPersona>) {
    setSyntheticPersonas((current) => current.map((persona) => (
      persona.id === id ? { ...persona, ...patch } : persona
    )))
  }

  function updateSyntheticPrompt(kind: SyntheticPromptKind, value: string) {
    if (kind === 'system') setSyntheticSystemPrompt(value)
    else if (kind === 'choice') setSyntheticChoicePrompt(value)
    else if (kind === 'feedback') setSyntheticDecisionPrompt(value)
    else setSyntheticQuestionnairePrompt(value)
    setCustomizedPrompts((current) => ({ ...current, [kind]: true }))
  }

  function resetSyntheticPrompts() {
    setSyntheticSystemPrompt(generatedPromptDefaults.system)
    setSyntheticChoicePrompt(generatedPromptDefaults.choice)
    setSyntheticDecisionPrompt(generatedPromptDefaults.feedback)
    setSyntheticQuestionnairePrompt(generatedPromptDefaults.questionnaire)
    setCustomizedPrompts({ system: false, choice: false, feedback: false, questionnaire: false })
  }

  function updateQuestion(id: string, patch: Partial<FeedbackQuestion>) {
    setQuestions((current) => current.map((question) => (question.id === id ? { ...question, ...patch } : question)))
  }

  function removeQuestion(id: string) {
    setQuestions((current) => current.filter((question) => question.id !== id))
  }

  async function loadVideoCsv(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    setError(null)
    setCsvImportMessage(null)
    try {
      const text = await file.text()
      const lines = csvToVideoLines(text)
      if (lines.length === 0) {
        setError('The CSV did not contain any video IDs. Use a video_id, youtube_id, url, or id column.')
        return
      }
      if (datasetMode !== 'interactions') setDatasetMode('videoIds')
      setDatasetName(file.name.replace(/\.[^.]+$/, '') || datasetName)
      setVideoIds(lines.join('\n'))
      setMetadata((current) => current || `Imported CSV: ${file.name}\n\n${text}`)
      setCsvImportMessage(`Loaded ${lines.length} video${lines.length === 1 ? '' : 's'} from ${file.name}.`)
    } catch {
      setError('Could not read the CSV file.')
    }
  }

  async function loadInteractionCsv(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    setError(null)
    setInteractionImportMessage(null)
    try {
      const text = await file.text()
      const validation = validateInteractionImport(text)
      if (!validation.valid) {
        setError(validation.errors.slice(0, 3).join(' '))
        return
      }

      setDatasetMode('interactions')
      setDatasetName(file.name.replace(/\.[^.]+$/, '') || datasetName)
      setInteractions(text)
      setInteractionImportMessage(
        `Loaded ${validation.rowCount} interaction${validation.rowCount === 1 ? '' : 's'} from ${file.name}.`,
      )
    } catch {
      setError('Could not read the feedback CSV file.')
    }
  }

  function buildExperimentDraft(status: 'draft' | 'published'): ExperimentDraft {
    const now = new Date().toISOString()
    return {
      id: experimentId,
      researcherId: user?.id,
      code,
      name: name.trim(),
      status,
      experimentPurpose,
      trainingVideoSelection,
      trainingVideoIds: experimentPurpose === 'training' && trainingVideoSelection === 'predefined' ? trainingVideoIds.trim() : '',
      participantInstructions: participantInstructions.trim(),
      datasetMode,
      datasetName,
      videoIds,
      interactions,
      metadata,
      videoFormat,
      userIds: participantMode === 'openCode' ? userIds : '',
      participantMode,
      participantEmails: participantMode === 'emailInvites' ? participantEmails : [],
      syntheticUsers,
      openRouterModel,
      syntheticPersonas: participantMode === 'synthetic'
        ? syntheticPersonas.map((persona) => ({ ...persona, name: persona.name.trim(), description: persona.description.trim() }))
        : [],
      syntheticSystemPrompt: syntheticSystemPrompt.trim(),
      syntheticChoicePrompt: syntheticChoicePrompt.trim(),
      syntheticDecisionPrompt: syntheticDecisionPrompt.trim(),
      syntheticQuestionnairePrompt: syntheticQuestionnairePrompt.trim(),
      syntheticPromptVersion: 2,
      syntheticRunStatus: 'idle',
      syntheticRunCompleted: 0,
      syntheticRunTotal: participantMode === 'synthetic' ? syntheticRunCount : 0,
      syntheticRunError: '',
      algorithms: experimentPurpose === 'training' ? ['data-collection'] : algorithms,
      publishedAlgorithms: experimentPurpose === 'recommender' ? publishedAlgorithms : [],
      algorithmAssignmentMode,
      customAlgorithmName: experimentPurpose === 'recommender' && customAlgorithmEnabled ? customAlgorithmName.trim() : '',
      // In project mode the server ignores customAlgorithmCode (contract P5); it is
      // kept so switching back to the quick function restores the researcher's draft.
      customAlgorithmCode: experimentPurpose === 'recommender' && customAlgorithmEnabled ? customAlgorithmCode : '',
      customAlgorithmMode: projectArm ? 'project' : 'function',
      customProjectFiles: projectArm ? customProjectFiles : {},
      customProjectEnvironmentId: projectArm ? customProjectEnvironmentId : '',
      preFilterMethods: experimentPurpose === 'recommender' && preFilteringEnabled ? preFilterMethods : [],
      postFilterMethods: experimentPurpose === 'recommender' && postFilteringEnabled ? postFilterMethods : [],
      customPreFilterName: experimentPurpose === 'recommender' && preFilteringEnabled && customPreFilterEnabled ? customPreFilterName.trim() : '',
      customPreFilterCode: experimentPurpose === 'recommender' && preFilteringEnabled && customPreFilterEnabled ? customPreFilterCode : '',
      customPostFilterName: experimentPurpose === 'recommender' && postFilteringEnabled && customPostFilterEnabled ? customPostFilterName.trim() : '',
      customPostFilterCode: experimentPurpose === 'recommender' && postFilteringEnabled && customPostFilterEnabled ? customPostFilterCode : '',
      shareAlgorithm: false,
      trainBeforeStart: false,
      warmupInteractions: 0,
      warmupVideoIds: experimentPurpose === 'recommender' && warmupEnabled ? warmupVideoIds.trim() : '',
      warmupMinWatchSeconds: Math.min(3600, Math.max(1, warmupMinWatchSeconds || 5)),
      feedbackTypes,
      interactionDepth,
      recommendationLimit,
      endFormEnabled,
      questions: endFormEnabled ? questions.filter((question) => question.text.trim()) : [],
      shareData,
      participantCount: 0,
      syncVersion,
      createdAt: originalCreatedAt || now,
      updatedAt: now,
    }
  }

  /**
   * Saves through the server (contract C2) and keeps the returned syncVersion.
   * A study-code collision on a never-saved experiment is retried once with a
   * fresh code; a version conflict surfaces the reload banner instead of
   * silently discarding the researcher's edits.
   */
  async function persistExperiment(status: 'draft' | 'published', researcherId: string): Promise<ExperimentDraft> {
    const sourceDatabase = datasetMode === 'existing' ? selectedExistingDatabase ?? undefined : undefined
    const draft = buildExperimentDraft(status)
    try {
      const saved = await upsertExperiment(draft, researcherId, sourceDatabase)
      setSyncVersion(saved.syncVersion)
      setLoadedCode(saved.code)
      return saved
    } catch (saveError) {
      if (
        saveError instanceof ExperimentSyncConflictError
        && saveError.kind === 'code'
        && !editingExperimentId
        && syncVersion === 0
      ) {
        const freshCode = createExperimentCode(name)
        setRegeneratedCode(freshCode)
        const saved = await upsertExperiment({ ...draft, code: freshCode }, researcherId, sourceDatabase)
        setSyncVersion(saved.syncVersion)
        setLoadedCode(saved.code)
        return saved
      }
      throw saveError
    }
  }

  function reportSaveFailure(saveError: unknown, fallback: string) {
    if (saveError instanceof ExperimentSyncConflictError && saveError.kind === 'version') {
      setSyncConflict(saveError.message)
      return
    }
    setError(saveError instanceof Error ? saveError.message : fallback)
  }

  function reloadServerVersion() {
    setSyncConflict(null)
    setError(null)
    setReloadAttempt((value) => value + 1)
  }

  /** Returns false when the server asks for explicit confirmation to replace existing results (409 SYNTHETIC_RESULTS_EXIST). */
  async function startSyntheticRun(targetId: string, replaceExistingResults: boolean): Promise<boolean> {
    try {
      await startResearchSyntheticRuns(targetId, { openRouterApiKey: openRouterKey.trim(), replaceExistingResults })
      return true
    } catch (startError) {
      if (startError instanceof ApiError && startError.code === RESEARCH_ERROR_CODES.syntheticResultsExist) {
        return false
      }
      throw startError
    }
  }

  async function confirmSyntheticReplace() {
    if (!syntheticReplaceTarget || saving) return
    setSaving(true)
    setError(null)
    try {
      await startSyntheticRun(syntheticReplaceTarget, true)
      setSyntheticReplaceTarget(null)
      navigate('/researcher')
    } catch (startError) {
      setSyntheticReplaceTarget(null)
      setActiveStep(3)
      setError(startError instanceof Error ? startError.message : 'The synthetic run could not be started.')
    } finally {
      setSaving(false)
    }
  }

  async function saveExperiment(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    setError(null)
    setSyncConflict(null)
    setInvitationDeliveries([])
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    const publishNow = submitter?.value === 'publish'
    if (publishNow) setPublishConfirmationOpen(false)
    const issue = validateExperimentDraft({
      name,
      experimentPurpose,
      trainingVideoSelection,
      trainingVideoIds,
      datasetMode,
      selectedExistingDatasetId,
      hasSelectedExistingDatabase: Boolean(selectedExistingDatabase),
      videoIds,
      interactions,
      userIds,
      participantMode,
      participantEmailsText,
      openRouterModel,
      openRouterKey,
      syntheticPersonas,
      syntheticSystemPrompt,
      syntheticChoicePrompt,
      syntheticDecisionPrompt,
      syntheticQuestionnairePrompt,
      algorithms,
      publishedAlgorithms,
      algorithmAssignmentMode,
      customAlgorithmEnabled,
      customAlgorithmName,
      customAlgorithmCode,
      customAlgorithmMode,
      customProjectFiles,
      customProjectEnvironmentId,
      projectEnvironments: projectEnvironments.environments?.map(({ id, status }) => ({ id, status })) ?? null,
      pythonProjectsAvailable: capabilities ? capabilities.pythonProjects : null,
      preFilteringEnabled,
      customPreFilterEnabled,
      customPreFilterName,
      customPreFilterCode,
      postFilteringEnabled,
      customPostFilterEnabled,
      customPostFilterName,
      customPostFilterCode,
      warmupEnabled,
      warmupVideoIds,
      warmupMinWatchSeconds,
      feedbackTypes,
      interactionDepth,
      recommendationLimit,
      endFormEnabled,
      questions,
    }, { publish: publishNow })
    if (issue) {
      setError(issue.message)
      setActiveStep(issue.step)
      if (issue.openPromptEditor) setPromptEditorOpen(true)
      return
    }
    if (!publishNow) {
      if (!user) {
        setError('You need to be signed in as a researcher to save this draft.')
        return
      }
      setSaving(true)
      try {
        await persistExperiment('draft', user.id)
        navigate('/researcher')
      } catch (saveError) {
        reportSaveFailure(saveError, 'The draft could not be saved.')
      } finally {
        setSaving(false)
      }
      return
    }
    if (!user) {
      setError('You need to be signed in as a researcher to save this experiment.')
      return
    }
    setSaving(true)
    let experiment: ExperimentDraft
    try {
      experiment = await persistExperiment('published', user.id)
    } catch (saveError) {
      reportSaveFailure(saveError, 'The experiment could not be saved.')
      setSaving(false)
      return
    }
    try {
      if (publishNow && participantMode === 'emailInvites') {
        // Delivery is queued server-side (contract C4); links are returned only
        // for invitations issued by this call and only need copying when the
        // server could not send them itself.
        const delivery = await sendResearchExperimentInvitations(experiment.id)
        const needsAttention = delivery.invitations.filter(
          (invitation) => invitation.status === 'failed' || invitation.status === 'not_configured' || invitation.status === 'expired',
        )
        if (needsAttention.length > 0) {
          setInvitationDeliveries(delivery.invitations)
          setActiveStep(3)
          setError(
            delivery.deliveryConfigured
              ? `${needsAttention.length} invitation${needsAttention.length === 1 ? '' : 's'} could not be delivered. Copy the unique links below or resend them from the dashboard.`
              : 'The study was published, but server email delivery is not configured. Set RESEND_API_KEY and EMAIL_FROM, or share the generated links below.',
          )
          return
        }
      }
      if (publishNow && participantMode === 'synthetic') {
        const started = await startSyntheticRun(experiment.id, false)
        if (!started) {
          setSyntheticReplaceTarget(experiment.id)
          return
        }
      }
      navigate('/researcher')
    } catch (saveError) {
      setActiveStep(3)
      setError(saveError instanceof Error ? saveError.message : 'The experiment was saved but the follow-up step failed.')
    } finally {
      setSaving(false)
    }
  }

  if (editingLoading) return <div className="page-fallback" role="status">Loading experiment setup…</div>

  return (
    <div className="builder-page">
      <style>{PAGE_CSS}</style>
      <div className="builder-head">
        <div>
          <h1>{editingExperimentId ? 'Edit experiment' : 'Create experiment'}</h1>
          <p>Configure the dataset, recommender algorithms, participant flow, and recorded feedback.</p>
        </div>
        <Link to="/researcher" className="btn">Back to dashboard</Link>
      </div>

      <form className="builder-layout" onSubmit={saveExperiment}>
        <nav className="builder-steps" aria-label="Experiment setup steps">
          {builderSteps.map((step, index) => (
            <button
              key={step}
              type="button"
              className={activeStep === index ? 'builder-step active' : 'builder-step'}
              aria-current={activeStep === index ? 'step' : undefined}
              onClick={() => setActiveStep(index)}
            >
              <span>Step {index + 1}</span>
              <strong>{step}</strong>
            </button>
          ))}
        </nav>
        {error && <div className="form-error builder-error" role="alert">{error}</div>}
        {syncConflict && (
          <div className="builder-conflict" role="alert">
            <strong>This experiment changed on the server since you opened it.</strong>
            <span>{syncConflict} Your edits are still here. Reload the server version to discard them, or keep editing and save again after reviewing.</span>
            <div className="builder-conflict__actions">
              <button type="button" className="btn btn-primary" onClick={reloadServerVersion}>Reload server version</button>
              <button type="button" className="btn" onClick={() => setSyncConflict(null)}>Keep my edits</button>
            </div>
          </div>
        )}
        <div className="builder-main">
          {activeStep === 0 && (
            <StudyStep
              name={name}
              setName={setName}
              code={code}
              experimentPurpose={experimentPurpose}
              setExperimentPurpose={setExperimentPurpose}
              videoFormat={videoFormat}
              setVideoFormat={setVideoFormat}
              participantInstructions={participantInstructions}
              setParticipantInstructions={setParticipantInstructions}
            />
          )}

          {activeStep === 1 && (
            <DataStep
              datasetMode={datasetMode}
              chooseDatasetMode={chooseDatasetMode}
              availableDatasets={availableDatasets}
              availableDatasetsLoading={availableDatasetsLoading}
              availableDatasetsError={availableDatasetsError}
              selectedExistingDatasetId={selectedExistingDatasetId}
              existingDatasetLoadingId={existingDatasetLoadingId}
              chooseSharedDataset={chooseSharedDataset}
              datasetName={datasetName}
              setDatasetName={setDatasetName}
              videoIds={videoIds}
              setVideoIds={setVideoIds}
              experimentPurpose={experimentPurpose}
              trainingVideoSelection={trainingVideoSelection}
              loadVideoCsv={loadVideoCsv}
              csvImportMessage={csvImportMessage}
              interactions={interactions}
              setInteractions={setInteractions}
              setInteractionImportMessage={setInteractionImportMessage}
              interactionValidation={interactionValidation}
              loadInteractionCsv={loadInteractionCsv}
              interactionImportMessage={interactionImportMessage}
              metadata={metadata}
              setMetadata={setMetadata}
              needsRatings={needsRatings}
            />
          )}

          {activeStep === 2 && experimentPurpose === 'recommender' && (
            <RecommenderStep
              preFilteringEnabled={preFilteringEnabled}
              setPreFilteringEnabled={setPreFilteringEnabled}
              preFilterMethods={preFilterMethods}
              togglePreFilter={togglePreFilter}
              customPreFilterEnabled={customPreFilterEnabled}
              setCustomPreFilterEnabled={setCustomPreFilterEnabled}
              customPreFilterName={customPreFilterName}
              setCustomPreFilterName={setCustomPreFilterName}
              customPreFilterCode={customPreFilterCode}
              setCustomPreFilterCode={setCustomPreFilterCode}
              algorithms={algorithms}
              toggleAlgorithm={toggleAlgorithm}
              publishedAlgorithms={publishedAlgorithms}
              setPublishedAlgorithms={setPublishedAlgorithms}
              catalog={catalog}
              customAlgorithmEnabled={customAlgorithmEnabled}
              setCustomAlgorithmEnabled={setCustomAlgorithmEnabled}
              customAlgorithmName={customAlgorithmName}
              setCustomAlgorithmName={setCustomAlgorithmName}
              customAlgorithmCode={customAlgorithmCode}
              setCustomAlgorithmCode={setCustomAlgorithmCode}
              customAlgorithmMode={customAlgorithmMode}
              setCustomAlgorithmMode={setCustomAlgorithmMode}
              customProjectFiles={customProjectFiles}
              setCustomProjectFiles={setCustomProjectFiles}
              customProjectEnvironmentId={customProjectEnvironmentId}
              setCustomProjectEnvironmentId={setCustomProjectEnvironmentId}
              projectAvailability={projectAvailability}
              projectEnvironments={projectEnvironments}
              savedExperimentId={syncVersion > 0 ? experimentId : ''}
              algorithmCount={algorithmCount}
              participantMode={participantMode}
              algorithmAssignmentMode={algorithmAssignmentMode}
              setAlgorithmAssignmentMode={setAlgorithmAssignmentMode}
              postFilteringEnabled={postFilteringEnabled}
              setPostFilteringEnabled={setPostFilteringEnabled}
              postFilterMethods={postFilterMethods}
              togglePostFilter={togglePostFilter}
              customPostFilterEnabled={customPostFilterEnabled}
              setCustomPostFilterEnabled={setCustomPostFilterEnabled}
              customPostFilterName={customPostFilterName}
              setCustomPostFilterName={setCustomPostFilterName}
              customPostFilterCode={customPostFilterCode}
              setCustomPostFilterCode={setCustomPostFilterCode}
            />
          )}

          {activeStep === 2 && experimentPurpose === 'training' && (
            <TrainingSelectionStep
              trainingVideoSelection={trainingVideoSelection}
              setTrainingVideoSelection={setTrainingVideoSelection}
              trainingVideoIds={trainingVideoIds}
              setTrainingVideoIds={setTrainingVideoIds}
              datasetMode={datasetMode}
              trainingVideoCount={trainingVideoCount}
            />
          )}

          {activeStep === 3 && (
            <ParticipantsStep
              participantMode={participantMode}
              chooseParticipantMode={chooseParticipantMode}
              userIds={userIds}
              setUserIds={setUserIds}
              participantEmailsText={participantEmailsText}
              setParticipantEmailsText={setParticipantEmailsText}
              setInvitationDeliveries={setInvitationDeliveries}
              participantEmails={participantEmails}
              invitationDeliveries={invitationDeliveries}
              openRouterModel={openRouterModel}
              setOpenRouterModel={setOpenRouterModel}
              openRouterKeyRule={openRouterKeyRule}
              openRouterKey={openRouterKey}
              setOpenRouterKey={setOpenRouterKey}
              syntheticPersonas={syntheticPersonas}
              setSyntheticPersonaCount={setSyntheticPersonaCount}
              syntheticRunCount={syntheticRunCount}
              updateSyntheticPersona={updateSyntheticPersona}
              setPromptEditorOpen={setPromptEditorOpen}
            />
          )}

          {activeStep === 4 && (
            <ParticipantFlowStep
              experimentPurpose={experimentPurpose}
              datasetMode={datasetMode}
              participantMode={participantMode}
              trainingVideoSelection={trainingVideoSelection}
              trainingVideoCount={trainingVideoCount}
              warmupEnabled={warmupEnabled}
              setWarmupEnabled={setWarmupEnabled}
              warmupVideoIds={warmupVideoIds}
              setWarmupVideoIds={setWarmupVideoIds}
              warmupMinWatchSeconds={warmupMinWatchSeconds}
              setWarmupMinWatchSeconds={setWarmupMinWatchSeconds}
              interactionDepth={interactionDepth}
              setInteractionDepth={setInteractionDepth}
              recommendationLimit={recommendationLimit}
              setRecommendationLimit={setRecommendationLimit}
              shareData={shareData}
              setShareData={setShareData}
              feedbackTypes={feedbackTypes}
              toggleFeedback={toggleFeedback}
              endFormEnabled={endFormEnabled}
              setEndFormEnabled={setEndFormEnabled}
              questions={questions}
              setQuestions={setQuestions}
              updateQuestion={updateQuestion}
              removeQuestion={removeQuestion}
            />
          )}

          {activeStep === 5 && (
            <ReviewStep
              name={name}
              experimentPurpose={experimentPurpose}
              videoFormat={videoFormat}
              datasetName={datasetName}
              datasetMode={datasetMode}
              trainingVideoSelection={trainingVideoSelection}
              interactionDepth={interactionDepth}
              trainingVideoCount={trainingVideoCount}
              warmupVideoCount={warmupVideoCount}
              warmupMinWatchSeconds={warmupMinWatchSeconds}
              recommendationLimit={recommendationLimit}
              filterMethodCount={filterMethodCount}
              preFilterCount={preFilterCount}
              postFilterCount={postFilterCount}
              publishedAlgorithms={publishedAlgorithms}
              customAlgorithmSummary={customAlgorithmSummary}
              participantMode={participantMode}
              participantEmails={participantEmails}
              syntheticPersonas={syntheticPersonas}
              syntheticRunCount={syntheticRunCount}
              userIds={userIds}
              participantInstructions={participantInstructions}
              feedbackTypes={feedbackTypes}
              endFormEnabled={endFormEnabled}
              questions={questions}
            />
          )}

          <div className="builder-main-nav">
            <button type="button" className="btn" disabled={activeStep === 0} onClick={() => setActiveStep((step) => Math.max(0, step - 1))}>
              Previous
            </button>
            {activeStep === builderSteps.length - 1 ? (
              <button type="button" className="btn btn-primary" disabled={saving} onClick={() => setPublishConfirmationOpen(true)}>
                {participantMode === 'synthetic' ? 'Run experiment' : 'Publish study'}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setActiveStep((step) => Math.min(builderSteps.length - 1, step + 1))}>
                Next
              </button>
            )}
          </div>
        </div>

        <BuilderSummary
          code={code}
          experimentPurpose={experimentPurpose}
          videoCount={videoCount}
          participantMode={participantMode}
          participantEmails={participantEmails}
          syntheticRunCount={syntheticRunCount}
          userCount={userCount}
          algorithmCount={algorithmCount}
          algorithmAssignmentMode={algorithmAssignmentMode}
          filterMethodCount={filterMethodCount}
          preFilterCount={preFilterCount}
          postFilterCount={postFilterCount}
          warmupVideoCount={warmupVideoCount}
          trainingVideoSelection={trainingVideoSelection}
          trainingVideoCount={trainingVideoCount}
          feedbackTypes={feedbackTypes}
          interactionDepth={interactionDepth}
          recommendationLimit={recommendationLimit}
          saving={saving}
          datasetMode={datasetMode}
          existingDatasetLoadingId={existingDatasetLoadingId}
          setPublishConfirmationOpen={setPublishConfirmationOpen}
          editingExperimentId={editingExperimentId}
        />

        {promptEditorOpen && (
          <PromptEditorDialog
            promptEditorRef={promptEditorRef}
            onClose={closePromptEditor}
            experimentPurpose={experimentPurpose}
            customizedPrompts={customizedPrompts}
            syntheticSystemPrompt={syntheticSystemPrompt}
            syntheticChoicePrompt={syntheticChoicePrompt}
            syntheticDecisionPrompt={syntheticDecisionPrompt}
            syntheticQuestionnairePrompt={syntheticQuestionnairePrompt}
            updateSyntheticPrompt={updateSyntheticPrompt}
            resetSyntheticPrompts={resetSyntheticPrompts}
            endFormEnabled={endFormEnabled}
            questions={questions}
          />
        )}

        {publishConfirmationOpen && (
          <PublishConfirmationDialog
            publishDialogRef={publishDialogRef}
            onClose={closePublishConfirmation}
            participantMode={participantMode}
            participantEmails={participantEmails}
            syntheticRunCount={syntheticRunCount}
            saving={saving}
          />
        )}

        {syntheticReplaceTarget && (
          <SyntheticReplaceDialog
            syntheticReplaceDialogRef={syntheticReplaceDialogRef}
            closeSyntheticReplace={closeSyntheticReplace}
            saving={saving}
            confirmSyntheticReplace={confirmSyntheticReplace}
          />
        )}
      </form>
    </div>
  )
}
