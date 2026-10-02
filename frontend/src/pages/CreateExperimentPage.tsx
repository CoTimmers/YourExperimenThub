import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Link, useBlocker, useNavigate, useParams } from 'react-router-dom'
import type { BlockerFunction } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import {
  listAllSharedResearchDatasets,
  sendResearchExperimentInvitations,
  startResearchSyntheticRuns,
  type ResearchInvitationDelivery,
} from '../api/endpoints.ts'
import type { PublishedAlgorithmSnapshot, SharedResearchDatasetSummary } from '../api/types.ts'
import { useAuth } from '../context/useAuth.ts'
import { useEmailVerificationGate } from '../lib/emailVerificationGate.ts'
import { DEFAULT_ALGORITHM_PYTHON } from '../lib/algorithmConfiguration.ts'
import {
  DEFAULT_ENVIRONMENT_BASE_ID,
  DEFAULT_PARTICIPANT_LANGUAGE,
  RESEARCH_ERROR_CODES,
  type ExperimentStatus,
  type ParticipantLanguage,
} from '../lib/experimentContract.ts'
import { customizedPromptsOf, draftSnapshot, hasUnsavedChanges, type DraftSnapshot } from '../lib/draftChanges.ts'
import { parseParticipantEmails, validateExperimentDraft } from '../lib/experimentDraftValidation.ts'
import {
  ExperimentSyncConflictError,
  POST_FILTER_METHODS,
  PRE_FILTER_METHODS,
  buildExperimentDatabase,
  countNonEmptyLines,
  createExperimentCode,
  createId,
  csvToVideoLines,
  SaveTooLargeError,
  loadOwnedStudy,
  labelPlatformVideoSelection,
  loadSharedDatasetRows,
  parsePlatformVideoSelection,
  serializePlatformVideoSelection,
  type AlgorithmAssignmentMode,
  type CustomAlgorithmMode,
  type DatasetMode,
  type ExistingDatasetSource,
  type ExperimentDraft,
  type ExperimentPurpose,
  type ExperimentTableCounts,
  type FeedbackQuestion,
  type FeedbackType,
  type ParticipantMode,
  type PlatformVideoSelection,
  type PostFilterMethod,
  type PreFilterMethod,
  type ResearchSaveWarning,
  type SyntheticPersona,
  type TrainingVideoSelection,
  type VideoFormat,
  readStudyVideoRows,
  updateExperiment,
  upsertExperiment,
  validateInteractionImport,
} from '../lib/experiments.ts'
import { registerLogoutGuard } from '../lib/logoutGuards.ts'
import { experimentLockedExplanation, structureLockReason, syntheticRunActive, type KnownImports } from '../lib/structureLock.ts'
import { DEFAULT_POST_FILTER_PYTHON, DEFAULT_PRE_FILTER_PYTHON } from '../lib/filterConfiguration.ts'
import { useModalFocus } from '../lib/modalFocus.ts'
import type { ProjectFiles } from '../lib/pythonProjects.ts'
import { OPENROUTER_KEY_REQUIREMENT, pythonProjectAvailability } from '../lib/researchCapabilities.ts'
import { useProjectEnvironments } from '../lib/useProjectEnvironments.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'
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
import UnsavedChangesDialog from './create-experiment/UnsavedChangesDialog.tsx'
import { BUILDER_STEPS, defaultPersona } from './create-experiment/options.ts'
import { usePublishedAlgorithmCatalog } from './create-experiment/usePublishedAlgorithmCatalog.ts'

/** What a save does: `save` keeps the stored status (a new study starts as a draft), `publish` publishes it. */
type SaveIntent = 'save' | 'publish'

/** The server state a save builds on (explicit, so a retry right after a reload does not read stale state). */
interface SaveBase {
  syncVersion: number
  /** The stored status; null while the experiment was never saved. */
  savedStatus: ExperimentStatus | null
  /** The invitee list as stored, to invite only the new addresses of a published study. */
  savedEmails: readonly string[]
  /** The draft as stored (null while never saved): a save only sends the imports that changed since. */
  savedDraft: ExperimentDraft | null
  /** The stored `shareData` (changed by PATCH only). */
  savedShareData: boolean
}

/** The draft was saved but a follow-up PATCH (publishing, the sharing choice) failed (`cause`: the server's error). */
class PublishAfterSaveError extends Error {}

/** What the email-confirmation dialog says about the builder's edits while the address is unconfirmed. */
const EDITS_KEPT_NOTE = 'Your edits stay on this page: nothing is lost. Keep this tab open, confirm your address, then come back.'

const UNSAVED_EDITS_ON_SIGN_OUT = 'This experiment has changes that are not saved yet. If you sign out now, they are lost.'

export default function CreateExperimentPage() {
  const navigate = useNavigate()
  const { id: editingExperimentId = '' } = useParams<{ id: string }>()
  const { user } = useAuth()
  const emailGate = useEmailVerificationGate()
  const [experimentId] = useState(() => editingExperimentId || createId())
  const [loadedCode, setLoadedCode] = useState('')
  const [regeneratedCode, setRegeneratedCode] = useState('')
  const [originalCreatedAt, setOriginalCreatedAt] = useState('')
  // Server optimistic-concurrency version (contract C2); 0 until the first save.
  const [syncVersion, setSyncVersion] = useState(0)
  // The stored status: a save keeps it; only the explicit publish action (or the dashboard) changes it.
  const [savedStatus, setSavedStatus] = useState<ExperimentStatus | null>(null)
  const [savedEmails, setSavedEmails] = useState<readonly string[]>([])
  const [savedDraft, setSavedDraft] = useState<ExperimentDraft | null>(null)
  const [savedShareData, setSavedShareData] = useState(false)
  /** Non-blocking notes of the last save (e.g. guessable participant ids): the page stays open to show them. */
  const [saveWarnings, setSaveWarnings] = useState<ResearchSaveWarning[]>([])
  /** The server is busy with other large saves: the save is retried (503 SAVE_BUSY). */
  const [saveNotice, setSaveNotice] = useState<string | null>(null)
  /** A save refused because the server copy moved on (409): the researcher decides what wins. */
  const [conflict, setConflict] = useState<{ intent: SaveIntent } | null>(null)
  const [resolvingConflict, setResolvingConflict] = useState(false)
  const [reloadAttempt, setReloadAttempt] = useState(0)
  const [syntheticReplaceTarget, setSyntheticReplaceTarget] = useState<string | null>(null)
  const [editingLoading, setEditingLoading] = useState(Boolean(editingExperimentId))
  const [name, setName] = useState('Recommender Study')
  const [experimentPurpose, setExperimentPurpose] = useState<ExperimentPurpose>('recommender')
  const [trainingVideoSelection, setTrainingVideoSelection] = useState<TrainingVideoSelection>('random')
  const [trainingVideoIds, setTrainingVideoIds] = useState('')
  const [participantInstructions, setParticipantInstructions] = useState('')
  const [consentText, setConsentText] = useState('')
  const [completionUrl, setCompletionUrl] = useState('')
  const [datasetMode, setDatasetMode] = useState<DatasetMode>('existing')
  const [datasetName, setDatasetName] = useState('')
  const [availableDatasets, setAvailableDatasets] = useState<SharedResearchDatasetSummary[]>([])
  const [availableDatasetsLoading, setAvailableDatasetsLoading] = useState(true)
  const [availableDatasetsError, setAvailableDatasetsError] = useState<string | null>(null)
  const [selectedExistingDatasetId, setSelectedExistingDatasetId] = useState('')
  /** Imported rows of an "existing dataset" study: a shared dataset's tables, or this study's own imports when editing. */
  const [selectedExistingSource, setSelectedExistingSource] = useState<ExistingDatasetSource | null>(null)
  const [existingDatasetLoadingId, setExistingDatasetLoadingId] = useState<string | null>(null)
  const [existingDatasetProgress, setExistingDatasetProgress] = useState<string | null>(null)
  /** Row counts of the saved study (edit mode): tell whether data collection already started. */
  const [savedCounts, setSavedCounts] = useState<ExperimentTableCounts | null>(null)
  const [savedParticipantCount, setSavedParticipantCount] = useState(0)
  const [savedSyntheticRunStatus, setSavedSyntheticRunStatus] = useState<ExperimentDraft['syntheticRunStatus']>('idle')
  const [savedImports, setSavedImports] = useState<KnownImports | undefined>(undefined)
  const [participantLanguage, setParticipantLanguage] = useState<ParticipantLanguage>(DEFAULT_PARTICIPANT_LANGUAGE)
  const existingDatasetRequest = useRef(0)
  const [videoIds, setVideoIds] = useState('')
  /** The platform videos a `platform` study uses, in study order (saved as the draft's `videoIds`). */
  const [platformSelection, setPlatformSelection] = useState<PlatformVideoSelection[]>([])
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
  const [publishedAlgorithms, setPublishedAlgorithms] = useState<PublishedAlgorithmSnapshot[]>([])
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
  const savingRef = useRef(false)
  /** Bumped after a successful save: the saved draft becomes the new unsaved-changes baseline. */
  const [rebaselineToken, setRebaselineToken] = useState(0)
  const [baseline, setBaseline] = useState<DraftSnapshot | null>(null)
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
    : datasetMode === 'platform'
      ? platformSelection.length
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
  const algorithmCount = algorithms.length + publishedAlgorithms.length + (customAlgorithmEnabled ? 1 : 0)
  const projectArm = experimentPurpose === 'recommender' && customAlgorithmEnabled && customAlgorithmMode === 'project'
  const { capabilities } = useResearchCapabilities(Boolean(user))
  const uploadsEnabled = usePlatformCapabilities().capabilities?.videoUploads === true
  // "Videos on this platform" is offered where uploads are on or a platform video can be picked.
  const platformVideosAvailable = uploadsEnabled || capabilities?.platformVideos === true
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
    listAllSharedResearchDatasets()
      .then((items) => {
        if (!cancelled) setAvailableDatasets(items)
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
    // "Reload server version" after a conflict also works for a study created on this page.
    const targetId = editingExperimentId || (reloadAttempt > 0 ? experimentId : '')
    if (!targetId || !user) {
      setEditingLoading(false)
      return
    }
    let cancelled = false
    setEditingLoading(true)
    setError(null)
    // The complete draft (raw imports included) — never a summary, or a save
    // would drop the imports it does not carry (contract C15).
    loadOwnedStudy(targetId, user.id)
      .then(async (payload) => {
        if (cancelled) return
        if (!payload || payload.experiment.id !== targetId) {
          throw new Error('The saved experiment has an invalid definition.')
        }
        const experiment = payload.experiment
        // An "existing dataset" study keeps its imported rows in its tables: a
        // save leaves them out (the server keeps them), so nothing is read back here.
        setSavedCounts(payload.counts)
        setSavedParticipantCount(experiment.participantCount)
        setSavedSyntheticRunStatus(experiment.syntheticRunStatus ?? 'idle')
        if (experiment.datasetMode === 'existing') {
          // Imported rows of an existing-dataset study are not counted here: collection is known from the other counts.
          setSavedImports(undefined)
        } else {
          const derived = buildExperimentDatabase(experiment)
          setSavedImports({ users: derived.users.length, interactions: derived.interactions.length })
        }
        setSyncVersion(experiment.syncVersion)
        setSavedStatus(experiment.status)
        setSavedEmails(experiment.participantEmails ?? [])
        setSavedDraft(experiment)
        setSavedShareData(Boolean(experiment.shareData))
        setConflict(null)
        setLoadedCode(experiment.code ?? '')
        setOriginalCreatedAt(experiment.createdAt ?? '')
        setName(experiment.name)
        setExperimentPurpose(experiment.experimentPurpose === 'training' ? 'training' : 'recommender')
        setTrainingVideoSelection(experiment.trainingVideoSelection === 'predefined' ? 'predefined' : 'random')
        setTrainingVideoIds(experiment.trainingVideoIds ?? '')
        setParticipantInstructions(experiment.participantInstructions ?? '')
        setConsentText(experiment.consentText ?? '')
        setCompletionUrl(experiment.completionUrl ?? '')
        setDatasetMode(experiment.datasetMode ?? 'existing')
        setDatasetName(experiment.datasetName ?? '')
        // A platform study's `videoIds` is its selection (ids; the labels are
        // the study rows' catalog titles); the free-text list belongs to the other modes.
        const platformStudy = experiment.datasetMode === 'platform'
        setPlatformSelection(platformStudy
          ? labelPlatformVideoSelection(parsePlatformVideoSelection(experiment.videoIds ?? ''), payload.database.videos ?? [])
          : [])
        setVideoIds(platformStudy ? '' : experiment.videoIds ?? '')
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
        // Prompts the researcher wrote are kept; the others follow the configuration (generated defaults).
        setCustomizedPrompts(customizedPromptsOf(experiment, createSyntheticPromptDefaults({
          experimentPurpose: experiment.experimentPurpose === 'training' ? 'training' : 'recommender',
          videoFormat: experiment.videoFormat === 'short' ? 'short' : 'long',
          feedbackTypes: experiment.feedbackTypes ?? [],
          endFormEnabled: Boolean(experiment.endFormEnabled),
          questionCount: (experiment.questions ?? []).filter((question) => question.text.trim()).length,
        })))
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
        // "Share data": the live flag of a published study; otherwise the
        // choice saved with the draft (the server applies it on publishing).
        setShareData(experiment.status === 'published' ? experiment.shareData : experiment.shareDataOnPublish)
        setParticipantLanguage(experiment.participantLanguage)
        if (experiment.datasetMode === 'existing') {
          setSelectedExistingDatasetId(`saved:${targetId}`)
          setSelectedExistingSource(null)
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setExistingDatasetProgress(null)
          setError(loadError instanceof Error ? loadError.message : 'Could not load this draft.')
        }
      })
      .finally(() => {
        if (!cancelled) setEditingLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [editingExperimentId, experimentId, reloadAttempt, user])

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
    if (mode === 'platform' && !datasetName.trim()) setDatasetName('Platform videos')
    if (mode !== 'existing') return
    setDatasetName(selectedExistingDataset?.datasetName || selectedExistingDataset?.name || '')
  }

  async function chooseSharedDataset(dataset: SharedResearchDatasetSummary) {
    const request = ++existingDatasetRequest.current
    setSelectedExistingDatasetId(dataset.id)
    setSelectedExistingSource(null)
    setExistingDatasetLoadingId(dataset.id)
    setExistingDatasetProgress('Loading the videos…')
    setAvailableDatasetsError(null)
    setDatasetName(dataset.datasetName || dataset.name)
    try {
      // The summary no longer carries result tables (contract C15): the rows
      // this study imports are read page by page from the shared tables.
      const source = await loadSharedDatasetRows(dataset.id, (message) => {
        if (request === existingDatasetRequest.current) setExistingDatasetProgress(message)
      })
      if (request === existingDatasetRequest.current) setSelectedExistingSource(source)
    } catch (loadError) {
      if (request === existingDatasetRequest.current) {
        setAvailableDatasetsError(
          loadError instanceof Error ? loadError.message : 'Could not load the selected dataset.',
        )
      }
    } finally {
      if (request === existingDatasetRequest.current) {
        setExistingDatasetLoadingId(null)
        setExistingDatasetProgress(null)
      }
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

  function buildExperimentDraft(status: ExperimentStatus, version: number = syncVersion): ExperimentDraft {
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
      consentText: consentText.trim(),
      // Derived by the server from the saved text; never sent.
      consentTextHash: '',
      // Synthetic studies have no participant to send anywhere.
      completionUrl: participantMode === 'synthetic' ? '' : completionUrl.trim(),
      datasetMode,
      datasetName,
      // A platform study lists its picked videos here. Only an interaction-log
      // study imports the log: text left from another mode is not saved.
      videoIds: datasetMode === 'platform' ? serializePlatformVideoSelection(platformSelection) : videoIds,
      interactions: datasetMode === 'interactions' ? interactions : '',
      metadata,
      videoFormat,
      userIds: participantMode === 'openCode' ? userIds : '',
      participantMode,
      participantEmails: participantMode === 'emailInvites' ? participantEmails : [],
      openRouterModel,
      syntheticPersonas: participantMode === 'synthetic'
        ? syntheticPersonas.map((persona) => ({ ...persona, name: persona.name.trim(), description: persona.description.trim() }))
        : [],
      syntheticSystemPrompt: syntheticSystemPrompt.trim(),
      syntheticChoicePrompt: syntheticChoicePrompt.trim(),
      syntheticDecisionPrompt: syntheticDecisionPrompt.trim(),
      syntheticQuestionnairePrompt: syntheticQuestionnairePrompt.trim(),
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
      participantLanguage,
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
      // The stored flag (PATCH only); the checkbox is the saved choice, which
      // the server applies when the study is published.
      shareData: savedShareData,
      shareDataOnPublish: shareData,
      participantCount: 0,
      syncVersion: version,
      createdAt: originalCreatedAt || now,
      updatedAt: now,
    }
  }

  /**
   * Saves through the server (contract C2) and keeps the returned syncVersion
   * and status. A save never changes the status of a saved study: the draft
   * carries the stored status and the server keeps it anyway. `publish` then
   * publishes explicitly (PATCH) unless the study is published already; a new
   * study is created directly with the status of the action. A study-code
   * collision on a never-saved experiment is retried once with a fresh code; a
   * version conflict surfaces the conflict banner instead of silently
   * discarding the researcher's edits.
   */
  async function persistExperiment(intent: SaveIntent, researcherId: string, base: SaveBase): Promise<{ experiment: ExperimentDraft; warnings: ResearchSaveWarning[] }> {
    const isNew = base.savedStatus === null
    const draft = buildExperimentDraft(base.savedStatus ?? (intent === 'publish' ? 'published' : 'draft'), base.syncVersion)
    const saveOptions = {
      saved: isNew ? null : base.savedDraft,
      // A shared dataset picked on this page (a saved study's own rows are never loaded: the server keeps them).
      source: datasetMode === 'existing' ? selectedExistingSource ?? undefined : undefined,
      readStoredVideos: () => readStudyVideoRows(experimentId),
      onBusyRetry: (seconds: number) => setSaveNotice(`The server is busy saving other large studies (or the upload was interrupted). Retrying in ${seconds} s…`),
    }
    let saved: ExperimentDraft
    let warnings: ResearchSaveWarning[] = []
    // Nothing changed since the last save (e.g. publishing again after the
    // publish step failed): the stored draft is current, only the PATCH remains.
    const unchanged = !isNew && base.savedDraft !== null && !dirtyRef.current
    if (unchanged) {
      saved = { ...draft, status: base.savedStatus ?? draft.status }
    } else {
      try {
        ;({ experiment: saved, warnings } = await upsertExperiment(draft, researcherId, saveOptions))
      } catch (saveError) {
        if (!(saveError instanceof ExperimentSyncConflictError && saveError.kind === 'code' && isNew)) throw saveError
        const freshCode = createExperimentCode(name)
        setRegeneratedCode(freshCode)
        ;({ experiment: saved, warnings } = await upsertExperiment({ ...draft, code: freshCode }, researcherId, saveOptions))
      } finally {
        setSaveNotice(null)
      }
      // The edits are on the server now, whatever the follow-up PATCH does.
      setRebaselineToken((value) => value + 1)
      setSavedDraft(saved)
    }
    setSyncVersion(saved.syncVersion)
    setSavedStatus(saved.status)
    setSavedEmails(saved.participantEmails)
    setLoadedCode(saved.code)
    // The sharing choice is saved with the draft (`shareDataOnPublish`): the
    // server applies it when the study is published — by the publish PATCH
    // below, from the dashboard or another browser, or at once when the save
    // creates a published study. A published study's own flag changes by PATCH.
    const publishing = intent === 'publish' && saved.status !== 'published'
    const storedShareData = isNew ? saved.status === 'published' && draft.shareDataOnPublish : base.savedShareData
    const shareChange = shareData !== storedShareData
    if (!publishing && !(saved.status === 'published' && shareChange)) {
      setSavedShareData(storedShareData)
      return { experiment: { ...saved, shareData: storedShareData }, warnings }
    }
    try {
      const updated = await updateExperiment(researcherId, saved.id, publishing ? { status: 'published' } : { shareData })
      setSyncVersion(updated.syncVersion)
      setSavedStatus(updated.status)
      setSavedShareData(Boolean(updated.shareData))
      const experiment = { ...saved, status: updated.status, syncVersion: updated.syncVersion, shareData: Boolean(updated.shareData) }
      setSavedDraft(experiment)
      return { experiment, warnings }
    } catch (publishError) {
      const reason = publishError instanceof Error ? publishError.message : 'the server request failed'
      throw new PublishAfterSaveError(publishing
        ? `Your changes were saved, but the study could not be published: ${reason}`
        : `Your changes were saved, but the data sharing choice could not be applied: ${reason}`, { cause: publishError })
    }
  }

  function reportSaveFailure(saveError: unknown, intent: SaveIntent, fallback: string) {
    // The address is not confirmed after all (state from before another tab, an operator change): the dialog explains.
    const serverError = saveError instanceof PublishAfterSaveError ? saveError.cause : saveError
    if (emailGate.handleError(serverError, {
      actionLabel: saveActionLabel(intent),
      retry: () => void performSaveRef.current(intent),
      keptNote: saveError instanceof PublishAfterSaveError
        ? 'Your changes were saved as a draft; only publishing is waiting for your confirmed address.'
        : EDITS_KEPT_NOTE,
    })) return
    if (saveError instanceof ExperimentSyncConflictError && saveError.kind === 'version') {
      setConflict({ intent })
      return
    }
    if (saveError instanceof ExperimentSyncConflictError && saveError.kind === 'locked') {
      setError(experimentLockedExplanation(saveError.message))
      return
    }
    if (saveError instanceof SaveTooLargeError) {
      setActiveStep(1)
      setError(saveError.message)
      return
    }
    setError(saveError instanceof Error ? saveError.message : fallback)
  }

  /** Conflict, choice 1: discard the edits of this page and load what the server has. */
  function reloadServerVersion() {
    setConflict(null)
    setError(null)
    setReloadAttempt((value) => value + 1)
  }

  /**
   * Conflict, choice 2: keep the edits of this page and save them over the
   * newer server copy — the same action again, on top of its current
   * syncVersion (the structural lock and every server check still apply).
   */
  async function overwriteWithMyEdits() {
    if (!conflict || !user || resolvingConflict) return
    const { intent } = conflict
    setResolvingConflict(true)
    setError(null)
    try {
      const fresh = await loadOwnedStudy(experimentId, user.id)
      if (!fresh) throw new Error('The server returned an invalid experiment.')
      setSavedCounts(fresh.counts)
      setSavedParticipantCount(fresh.experiment.participantCount)
      setSavedSyntheticRunStatus(fresh.experiment.syntheticRunStatus ?? 'idle')
      setConflict(null)
      setSavedDraft(fresh.experiment)
      setSavedShareData(Boolean(fresh.experiment.shareData))
      await performSave(intent, {
        syncVersion: fresh.experiment.syncVersion,
        savedStatus: fresh.experiment.status,
        savedEmails: fresh.experiment.participantEmails,
        // Overwriting: every import is compared with the server copy just read.
        savedDraft: fresh.experiment,
        savedShareData: Boolean(fresh.experiment.shareData),
      })
    } catch (loadError) {
      setConflict(null)
      setError(loadError instanceof ApiError && loadError.status === 404
        ? 'This experiment no longer exists on the server (it was deleted elsewhere). Your edits were not saved.'
        : loadError instanceof Error ? loadError.message : 'Could not read the server version.')
    } finally {
      setResolvingConflict(false)
    }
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
      leavePage('/researcher')
    } catch (startError) {
      setSyntheticReplaceTarget(null)
      setActiveStep(3)
      setError(startError instanceof Error ? startError.message : 'The synthetic run could not be started.')
    } finally {
      setSaving(false)
    }
  }

  function saveActionLabel(intent: SaveIntent): string {
    if (intent === 'save') return savedStatus === 'published' ? 'Save changes' : 'Save draft'
    return participantMode === 'synthetic' ? 'Run experiment' : 'Publish study'
  }

  /**
   * Whether this save needs a confirmed email address on the server (backend
   * lib/authz.ts): creating the study, publishing it, or inviting new
   * addresses to a published email study. Editing a saved draft never does.
   */
  function saveNeedsConfirmedEmail(intent: SaveIntent): boolean {
    if (savedStatus === null) return true
    if (intent === 'publish' && savedStatus !== 'published') return true
    return participantMode === 'emailInvites'
      && (intent === 'publish' || savedStatus === 'published')
      && participantEmails.some((email) => !savedEmails.includes(email))
  }

  /** "Publish study": the confirmation dialog — or first the email confirmation, when the address is not confirmed. */
  function requestPublish() {
    if (saveNeedsConfirmedEmail('publish') && !emailGate.ensureVerified({
      actionLabel: saveActionLabel('publish'),
      retry: () => setPublishConfirmationOpen(true),
      keptNote: EDITS_KEPT_NOTE,
    })) return
    setPublishConfirmationOpen(true)
  }

  function saveExperiment(e: FormEvent) {
    e.preventDefault()
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    void performSave(submitter?.value === 'publish' ? 'publish' : 'save')
  }

  /**
   * One save action: validation, the save (and publish), then the follow-ups
   * — invitations for a newly published email study or for addresses added to
   * a published one, the synthetic run of a newly published synthetic study —
   * and back to the dashboard. `base` overrides the page's server state (the
   * conflict "overwrite" path saves on top of the version it just read).
   */
  async function performSave(intent: SaveIntent, baseOverride?: SaveBase) {
    if (savingRef.current) return
    setError(null)
    setConflict(null)
    setInvitationDeliveries([])
    setSaveWarnings([])
    if (intent === 'publish') setPublishConfirmationOpen(false)
    // An unconfirmed address: say so before the server refuses (nothing is sent, the edits stay).
    if (!baseOverride && saveNeedsConfirmedEmail(intent) && !emailGate.ensureVerified({
      actionLabel: saveActionLabel(intent),
      retry: () => void performSaveRef.current(intent),
      keptNote: EDITS_KEPT_NOTE,
    })) return
    const base: SaveBase = baseOverride ?? { syncVersion, savedStatus, savedEmails, savedDraft, savedShareData }
    const willBePublished = intent === 'publish' || base.savedStatus === 'published'
    const issue = validateExperimentDraft({
      name,
      participantInstructions,
      consentText,
      completionUrl: participantMode === 'synthetic' ? '' : completionUrl,
      datasetName,
      metadata,
      experimentPurpose,
      trainingVideoSelection,
      trainingVideoIds,
      datasetMode,
      selectedExistingDatasetId,
      // Editing an existing-dataset study: its rows are on the server already.
      hasSelectedExistingDatabase: Boolean(selectedExistingSource) || (savedDraft?.datasetMode === 'existing' && selectedExistingDatasetId === `saved:${experimentId}`),
      videoIds: datasetMode === 'platform' ? serializePlatformVideoSelection(platformSelection) : videoIds,
      // What is saved: text left from another mode is not (buildExperimentDraft).
      interactions: datasetMode === 'interactions' ? interactions : '',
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
    }, { publish: willBePublished })
    if (issue) {
      setError(issue.message)
      setActiveStep(issue.step)
      if (issue.openPromptEditor) setPromptEditorOpen(true)
      return
    }
    if (!user) {
      setError('You need to be signed in as a researcher to save this experiment.')
      return
    }
    savingRef.current = true
    setSaving(true)
    try {
      let experiment: ExperimentDraft
      let warnings: ResearchSaveWarning[]
      try {
        ;({ experiment, warnings } = await persistExperiment(intent, user.id, base))
      } catch (saveError) {
        reportSaveFailure(saveError, intent, intent === 'publish' ? 'The experiment could not be saved.' : 'The draft could not be saved.')
        return
      }
      const newlyPublished = intent === 'publish' && base.savedStatus !== 'published'
      try {
        const newInvitees = experiment.participantEmails.filter((email) => !base.savedEmails.includes(email))
        if (
          participantMode === 'emailInvites'
          && experiment.status === 'published'
          && (newlyPublished || newInvitees.length > 0)
        ) {
          // Delivery is queued server-side (contract C4); links are returned only
          // for invitations issued by this call (new addresses, failed or expired
          // ones) and only need copying when the server could not send them itself.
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
                : 'The study was saved, but server email delivery is not configured. Set RESEND_API_KEY and EMAIL_FROM, or share the generated links below.',
            )
            return
          }
        }
        if (newlyPublished && participantMode === 'synthetic') {
          const started = await startSyntheticRun(experiment.id, false)
          if (!started) {
            setSyntheticReplaceTarget(experiment.id)
            return
          }
        }
        if (warnings.length > 0) {
          // Saved — but the researcher should read these before leaving (e.g. guessable participant ids).
          setSaveWarnings(warnings)
          return
        }
        leavePage('/researcher')
      } catch (followUpError) {
        setActiveStep(3)
        if (emailGate.handleError(followUpError, {
          keptNote: 'The study was saved, but its invitations were not sent. Once your address is confirmed, send them from the dashboard (Invitations).',
        })) return
        if (followUpError instanceof ApiError && followUpError.code === RESEARCH_ERROR_CODES.invitationQuotaExceeded) {
          setError(`The study was saved, but no invitation was sent: ${followUpError.message} Send them from the dashboard (Invitations) once your daily email allowance resets, or share fewer at a time.`)
        } else {
          setError(followUpError instanceof Error ? followUpError.message : 'The experiment was saved but the follow-up step failed.')
        }
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  /** The latest save action (a retry from the email-confirmation dialog runs on the page's current state). */
  const performSaveRef = useRef(performSave)
  performSaveRef.current = performSave

  // ---- unsaved changes -------------------------------------------------------
  // The draft this page would save, compared with the one loaded or last saved.
  const snapshot = draftSnapshot(buildExperimentDraft(savedStatus ?? 'draft'), {
    customizedPrompts,
    selectedDatasetId: selectedExistingDatasetId,
  })
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  useEffect(() => {
    // After the load (or at once for a new experiment) and after every save.
    if (!editingLoading) setBaseline(snapshotRef.current)
  }, [editingLoading, rebaselineToken])
  const dirty = !editingLoading && hasUnsavedChanges(baseline, snapshot)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  /** Set right before this page navigates away on purpose (after a save). */
  const leavingRef = useRef(false)
  const shouldBlock = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) => dirtyRef.current
      && !leavingRef.current
      && currentLocation.pathname !== nextLocation.pathname,
    [],
  )
  const blocker = useBlocker(shouldBlock)
  // Signing out would discard the edits too: AuthContext asks first, then lets the page go.
  useEffect(() => registerLogoutGuard({
    reason: () => (dirtyRef.current && !leavingRef.current ? UNSAVED_EDITS_ON_SIGN_OUT : null),
    onConfirmed: () => {
      leavingRef.current = true
    },
  }), [])
  useEffect(() => {
    if (!dirty) return
    // Reload, tab close, external links: the browser asks before discarding the edits.
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])
  const stayOnPage = useCallback(() => blocker.reset?.(), [blocker])

  function leavePage(path: string) {
    leavingRef.current = true
    navigate(path)
  }

  if (editingLoading) {
    return <div className="page-fallback" role="status">{existingDatasetProgress ?? 'Loading experiment setup…'}</div>
  }

  const lockReason = editingExperimentId
    ? structureLockReason(
        { participantCount: savedParticipantCount, syntheticRunStatus: savedSyntheticRunStatus },
        savedCounts,
        savedImports,
      )
    : null
  const structureLocked = Boolean(lockReason) && !syntheticRunActive({ syntheticRunStatus: savedSyntheticRunStatus })

  return (
    <div className="builder-page">
      <style>{PAGE_CSS}</style>
      <div className="builder-head">
        <div>
          <h1>{editingExperimentId ? 'Edit experiment' : 'Create experiment'}</h1>
          <p>
            Configure the dataset, recommender algorithms, participant flow, and recorded feedback. Step-by-step help is in
            the <Link to="/guide" target="_blank" rel="noopener" style={{ color: 'var(--link)' }}>researcher guide</Link>;
            your study runs under the platform’s{' '}
            <Link to="/terms" target="_blank" rel="noopener" style={{ color: 'var(--link)' }}>Terms of Use</Link>: you are
            responsible for its participants’ data, their information and consent.
          </p>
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
        {lockReason && <div id="builder-lock-reason" className="builder-warning builder-error" role="status">{lockReason}</div>}
        {error && <div className="form-error builder-error" role="alert">{error}</div>}
        {saveNotice && <div className="builder-warning builder-error" role="status">{saveNotice}</div>}
        {saveWarnings.length > 0 && (
          <div className="builder-warning builder-error" role="alert">
            <strong>The study was saved. Please read before you continue:</strong>
            {saveWarnings.map((warning) => <p key={warning.code}>{warning.message}</p>)}
            <button type="button" className="btn btn-primary" onClick={() => leavePage('/researcher')}>Continue to the dashboard</button>
          </div>
        )}
        {conflict && (
          <div className="builder-conflict" role="alert">
            <strong>This experiment changed on the server since you opened it (for example in another tab).</strong>
            <span>
              Your edits are still on this page and nothing was saved. Reload the server version to discard them, or
              keep your edits and save them over the server version.
            </span>
            <div className="builder-conflict__actions">
              <button type="button" className="btn" onClick={reloadServerVersion} disabled={resolvingConflict}>
                Reload server version
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void overwriteWithMyEdits()} disabled={resolvingConflict || saving}>
                {resolvingConflict ? 'Saving your edits…' : conflict.intent === 'publish' ? 'Keep my edits and publish them' : 'Keep my edits and overwrite'}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setConflict(null)} disabled={resolvingConflict}>
                Decide later
              </button>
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
              consentText={consentText}
              setConsentText={setConsentText}
              participantLanguage={participantLanguage}
              setParticipantLanguage={setParticipantLanguage}
              structureLocked={structureLocked}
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
              existingDatasetProgress={existingDatasetProgress}
              structureLocked={structureLocked}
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
              platformAvailable={platformVideosAvailable}
              platformSelection={platformSelection}
              setPlatformSelection={setPlatformSelection}
              uploadsEnabled={uploadsEnabled}
            />
          )}

          {activeStep === 2 && experimentPurpose === 'recommender' && (
            <fieldset className="builder-lock" disabled={structureLocked} aria-describedby={structureLocked ? 'builder-lock-reason' : undefined}>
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
            </fieldset>
          )}

          {activeStep === 2 && experimentPurpose === 'training' && (
            <fieldset className="builder-lock" disabled={structureLocked} aria-describedby={structureLocked ? 'builder-lock-reason' : undefined}>
            <TrainingSelectionStep
              trainingVideoSelection={trainingVideoSelection}
              setTrainingVideoSelection={setTrainingVideoSelection}
              trainingVideoIds={trainingVideoIds}
              setTrainingVideoIds={setTrainingVideoIds}
              datasetMode={datasetMode}
              trainingVideoCount={trainingVideoCount}
            />
            </fieldset>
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
              structureLocked={structureLocked}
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
              shareDataTiming={savedStatus === 'published' ? 'published' : savedStatus === 'archived' ? 'archived' : 'onPublish'}
              completionUrl={completionUrl}
              setCompletionUrl={setCompletionUrl}
              feedbackTypes={feedbackTypes}
              toggleFeedback={toggleFeedback}
              endFormEnabled={endFormEnabled}
              setEndFormEnabled={setEndFormEnabled}
              questions={questions}
              setQuestions={setQuestions}
              updateQuestion={updateQuestion}
              removeQuestion={removeQuestion}
              structureLocked={structureLocked}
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
              consentText={consentText}
              completionUrl={participantMode === 'synthetic' ? '' : completionUrl.trim()}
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
              savedStatus === 'published' ? (
                <button type="submit" className="btn btn-primary" value="save" disabled={saving}>
                  {saving ? 'Saving...' : 'Save changes'}
                </button>
              ) : (
                <button type="button" className="btn btn-primary" disabled={saving} onClick={requestPublish}>
                  {participantMode === 'synthetic' ? 'Run experiment' : 'Publish study'}
                </button>
              )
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
          onPublish={requestPublish}
          editingExperimentId={editingExperimentId}
          savedStatus={savedStatus}
          dirty={dirty}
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

        {blocker.state === 'blocked' && (
          <UnsavedChangesDialog onStay={stayOnPage} onLeave={() => blocker.proceed?.()} />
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
