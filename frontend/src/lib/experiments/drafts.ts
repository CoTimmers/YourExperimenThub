import type { PublishedAlgorithmSnapshot } from '../../api/types.ts'
import {
  EXPERIMENT_LIMITS,
  FEEDBACK_TYPES,
  QUESTION_TYPES,
  SYNTHETIC_RUN_STATUSES,
  isCustomAlgorithmMode,
  isDatasetMode,
  isExperimentStatus,
  isParticipantLanguage,
  isVideoFormat,
  type ExperimentPurpose,
  type FeedbackType,
  type ParticipantMode,
} from '../experimentContract.ts'
import { normalizeProjectFiles } from '../pythonProjects.ts'
import { createSyntheticPromptDefaults } from '../syntheticPrompts.ts'
import { POST_FILTER_METHODS, PRE_FILTER_METHODS } from './catalog.ts'
import type { ExperimentDraft, FeedbackQuestion, VideoFormat } from './types.ts'

export function parseExperiments(raw: string | null): ExperimentDraft[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter(isExperimentDraft).map(normalizeExperimentDraft) : null
  } catch {
    return null
  }
}

/**
 * Structural check applied to every experiment parsed from storage or the
 * server before normalisation. Every server payload (owner, summary,
 * participant, shared) carries the status enum, the Python-project fields and
 * the participant language; anything else is dropped rather than cast.
 * The raw import fields are optional: summaries leave them out.
 */
export function isExperimentDraft(value: unknown): value is ExperimentDraft {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  const nonEmptyString = (field: string) => typeof candidate[field] === 'string' && (candidate[field] as string).length > 0
  if (!nonEmptyString('id') || !nonEmptyString('name')) return false
  // Shared datasets never carry the study code (a participant credential): '' there.
  if (typeof candidate.code !== 'string') return false
  if (!nonEmptyString('createdAt') || !nonEmptyString('updatedAt')) return false
  if (!isExperimentStatus(candidate.status)) return false
  if (!isDatasetMode(candidate.datasetMode)) return false
  if (!isVideoFormat(candidate.videoFormat)) return false
  for (const field of ['videoIds', 'interactions', 'metadata', 'userIds'] as const) {
    if (candidate[field] !== undefined && typeof candidate[field] !== 'string') return false
  }
  for (const field of ['algorithms', 'feedbackTypes', 'questions', 'publishedAlgorithms', 'participantEmails', 'syntheticPersonas'] as const) {
    if (!Array.isArray(candidate[field])) return false
  }
  if (!isCustomAlgorithmMode(candidate.customAlgorithmMode)) return false
  if (typeof candidate.customProjectFiles !== 'object' || candidate.customProjectFiles === null || Array.isArray(candidate.customProjectFiles)) {
    return false
  }
  if (typeof candidate.customProjectEnvironmentId !== 'string') return false
  if (!isParticipantLanguage(candidate.participantLanguage)) return false
  return true
}

export function normalizeSyncVersion(value: unknown): number {
  const parsed = Math.trunc(Number(value))
  if (!Number.isFinite(parsed) || parsed < EXPERIMENT_LIMITS.syncVersion.min) return 0
  return Math.min(EXPERIMENT_LIMITS.syncVersion.max, parsed)
}

export function normalizeExperimentDraft(experiment: ExperimentDraft): ExperimentDraft {
  const experimentPurpose: ExperimentPurpose = experiment.experimentPurpose === 'training' ? 'training' : 'recommender'
  const videoFormat: VideoFormat = experiment.videoFormat === 'short' ? 'short' : 'long'
  const feedbackTypes = Array.isArray(experiment.feedbackTypes)
    ? experiment.feedbackTypes.filter((type): type is FeedbackType => (FEEDBACK_TYPES as readonly string[]).includes(type))
    : []
  const questions = Array.isArray(experiment.questions)
    ? experiment.questions.filter((question): question is FeedbackQuestion => (
        Boolean(question)
        && typeof question === 'object'
        && typeof question.id === 'string'
        && typeof question.text === 'string'
        && (QUESTION_TYPES as readonly string[]).includes(question.type)
      ))
    : []
  const selectedPreFilters = new Set(Array.isArray(experiment.preFilterMethods) ? experiment.preFilterMethods : [])
  const selectedPostFilters = new Set(Array.isArray(experiment.postFilterMethods) ? experiment.postFilterMethods : [])
  const preFilterMethods = PRE_FILTER_METHODS.map((method) => method.id).filter((method) => selectedPreFilters.has(method))
  const postFilterMethods = POST_FILTER_METHODS.map((method) => method.id).filter((method) => selectedPostFilters.has(method))
  const promptDefaults = createSyntheticPromptDefaults({
    experimentPurpose,
    videoFormat,
    feedbackTypes,
    endFormEnabled: Boolean(experiment.endFormEnabled),
    questionCount: questions.length,
  })
  const participantMode: ParticipantMode = experiment.participantMode === 'emailInvites' || experiment.participantMode === 'synthetic'
    ? experiment.participantMode
    : 'openCode'
  const syntheticPersonas = Array.isArray(experiment.syntheticPersonas)
    ? experiment.syntheticPersonas
        .filter((persona) => persona && typeof persona === 'object')
        .map((persona, index) => ({
          id: typeof persona.id === 'string' && persona.id ? persona.id : `persona-${index + 1}`,
          name: typeof persona.name === 'string' ? persona.name : `Persona ${index + 1}`,
          description: typeof persona.description === 'string' ? persona.description : '',
          runCount: Math.max(1, Math.min(100, Number(persona.runCount) || 1)),
        }))
    : []
  // Catalog snapshots exactly as the server's strict schema stores them.
  const publishedAlgorithms = Array.isArray(experiment.publishedAlgorithms)
    ? experiment.publishedAlgorithms.flatMap((algorithm): PublishedAlgorithmSnapshot[] => {
        if (!algorithm || typeof algorithm !== 'object') return []
        const candidate = algorithm as Partial<PublishedAlgorithmSnapshot>
        if (typeof candidate.publicationId !== 'string' || !candidate.publicationId || typeof candidate.name !== 'string') return []
        return [{
          publicationId: candidate.publicationId,
          name: candidate.name,
          version: Math.max(1, Math.trunc(Number(candidate.version)) || 1),
          authorDisplayName: typeof candidate.authorDisplayName === 'string' ? candidate.authorDisplayName : '',
          description: typeof candidate.description === 'string' ? candidate.description : '',
          source: typeof candidate.source === 'string' ? candidate.source : '',
          contractVersion: 'candidate-context-v1',
          checksum: typeof candidate.checksum === 'string' ? candidate.checksum : '',
        }]
      })
    : []
  return {
    ...experiment,
    videoFormat,
    experimentPurpose,
    trainingVideoSelection: experiment.trainingVideoSelection === 'predefined' ? 'predefined' : 'random',
    trainingVideoIds: experiment.trainingVideoIds ?? '',
    participantInstructions: experiment.participantInstructions ?? '',
    consentText: typeof experiment.consentText === 'string' ? experiment.consentText : '',
    consentTextHash: typeof experiment.consentTextHash === 'string' && /^[0-9a-f]{64}$/.test(experiment.consentTextHash)
      ? experiment.consentTextHash
      : '',
    completionUrl: typeof experiment.completionUrl === 'string' ? experiment.completionUrl : '',
    hasCompletionUrl: experiment.hasCompletionUrl === true || (typeof experiment.completionUrl === 'string' && experiment.completionUrl !== ''),
    videoIds: experiment.videoIds ?? '',
    interactions: experiment.interactions ?? '',
    metadata: experiment.metadata ?? '',
    userIds: experiment.userIds ?? '',
    datasetName: experiment.datasetName ?? '',
    openRouterModel: experiment.openRouterModel ?? '',
    participantMode,
    participantEmails: Array.isArray(experiment.participantEmails)
      ? experiment.participantEmails.filter((email): email is string => typeof email === 'string')
      : [],
    syntheticPersonas,
    syntheticSystemPrompt: experiment.syntheticSystemPrompt || promptDefaults.system,
    syntheticChoicePrompt: experiment.syntheticChoicePrompt || promptDefaults.choice,
    syntheticDecisionPrompt: experiment.syntheticDecisionPrompt || promptDefaults.feedback,
    syntheticQuestionnairePrompt: experiment.syntheticQuestionnairePrompt || promptDefaults.questionnaire,
    syntheticRunStatus: (SYNTHETIC_RUN_STATUSES as readonly string[]).includes(experiment.syntheticRunStatus ?? '')
      ? experiment.syntheticRunStatus
      : 'idle',
    syntheticRunCompleted: Math.max(0, Number(experiment.syntheticRunCompleted) || 0),
    syntheticRunTotal: Math.max(0, Number(experiment.syntheticRunTotal) || 0),
    syntheticRunError: experiment.syntheticRunError ?? '',
    algorithmAssignmentMode: experiment.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin',
    algorithms: Array.isArray(experiment.algorithms) ? experiment.algorithms : [],
    publishedAlgorithms,
    feedbackTypes,
    questions,
    customAlgorithmName: experiment.customAlgorithmName ?? '',
    customAlgorithmCode: experiment.customAlgorithmCode ?? '',
    // Participant and shared payloads carry `{}` / `''` here (contract P5); the
    // files are re-checked against the P1 path and size rules.
    customProjectFiles: normalizeProjectFiles(experiment.customProjectFiles),
    preFilterMethods,
    postFilterMethods,
    customPreFilterName: experiment.customPreFilterName ?? '',
    customPreFilterCode: experiment.customPreFilterCode ?? '',
    customPostFilterName: experiment.customPostFilterName ?? '',
    customPostFilterCode: experiment.customPostFilterCode ?? '',
    warmupVideoIds: experiment.warmupVideoIds ?? '',
    warmupMinWatchSeconds: Math.max(1, Number(experiment.warmupMinWatchSeconds ?? 5) || 5),
    shareData: experiment.shareData === true,
    shareDataOnPublish: experiment.shareDataOnPublish === true,
    participantCount: Math.max(0, Number(experiment.participantCount) || 0),
    recommendationLimit: Math.max(1, Number(experiment.recommendationLimit ?? 20) || 20),
    interactionDepth: Math.max(0, Number(experiment.interactionDepth ?? 20) || 0),
    syncVersion: normalizeSyncVersion(experiment.syncVersion),
  }
}

export function withResearcherId(experiments: ExperimentDraft[], researcherId: string): ExperimentDraft[] {
  return experiments.map((experiment) => normalizeExperimentDraft({ ...experiment, researcherId: experiment.researcherId ?? researcherId }))
}
