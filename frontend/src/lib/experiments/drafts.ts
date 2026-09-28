import type { PublishedAlgorithmDetail } from '../../api/types.ts'
import {
  EXPERIMENT_LIMITS,
  FEEDBACK_TYPES,
  QUESTION_TYPES,
  SYNTHETIC_RUN_STATUSES,
  isExperimentStatus,
  type ExperimentPurpose,
  type ExperimentStatus,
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
 * server before normalisation fills defaults. Wrong shapes are dropped rather
 * than cast.
 */
export function isExperimentDraft(value: unknown): value is ExperimentDraft {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  const nonEmptyString = (field: string) => typeof candidate[field] === 'string' && (candidate[field] as string).length > 0
  if (!nonEmptyString('id') || !nonEmptyString('code') || !nonEmptyString('name')) return false
  if (!nonEmptyString('createdAt') || !nonEmptyString('updatedAt')) return false
  if (typeof candidate.status !== 'string') return false
  if (candidate.datasetMode !== 'existing' && candidate.datasetMode !== 'videoIds' && candidate.datasetMode !== 'interactions') return false
  if (candidate.videoFormat !== 'long' && candidate.videoFormat !== 'short') return false
  for (const field of ['videoIds', 'interactions', 'metadata', 'userIds'] as const) {
    if (candidate[field] !== undefined && typeof candidate[field] !== 'string') return false
  }
  for (const field of ['algorithms', 'feedbackTypes', 'questions', 'publishedAlgorithms', 'participantEmails', 'syntheticPersonas'] as const) {
    if (candidate[field] !== undefined && !Array.isArray(candidate[field])) return false
  }
  if (
    candidate.customProjectFiles !== undefined
    && (typeof candidate.customProjectFiles !== 'object' || candidate.customProjectFiles === null || Array.isArray(candidate.customProjectFiles))
  ) {
    return false
  }
  return true
}

/** Legacy local statuses that the server never had are folded into the closest live value. */
function normalizeExperimentStatus(value: unknown): ExperimentStatus {
  if (isExperimentStatus(value)) return value
  if (value === 'paused' || value === 'completed') return 'archived'
  return 'draft'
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
  const participantMode: ParticipantMode = experiment.participantMode === 'emailInvites'
    ? 'emailInvites'
    : experiment.participantMode === 'synthetic' || experiment.syntheticUsers
      ? 'synthetic'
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
  const publishedAlgorithms = Array.isArray(experiment.publishedAlgorithms)
    ? experiment.publishedAlgorithms.flatMap((algorithm) => {
        if (!algorithm || typeof algorithm !== 'object') return []
        const candidate = algorithm as Partial<PublishedAlgorithmDetail>
        if (typeof candidate.id !== 'string' || typeof candidate.name !== 'string') return []
        return [{
          id: candidate.id,
          name: candidate.name,
          description: typeof candidate.description === 'string' ? candidate.description : '',
          version: Math.max(1, Number(candidate.version) || 1),
          authorDisplayName: typeof candidate.authorDisplayName === 'string' ? candidate.authorDisplayName : 'Unknown researcher',
          isOwner: candidate.isOwner === true,
          ownedByMe: candidate.ownedByMe === true || candidate.isOwner === true,
          contractVersion: 'candidate-context-v1' as const,
          source: typeof candidate.source === 'string' ? candidate.source : '',
          checksum: typeof candidate.checksum === 'string' ? candidate.checksum : '',
          createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : '',
          updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : '',
        }]
      })
    : []
  return {
    ...experiment,
    status: normalizeExperimentStatus(experiment.status),
    videoFormat,
    experimentPurpose,
    trainingVideoSelection: experiment.trainingVideoSelection === 'predefined' ? 'predefined' : 'random',
    trainingVideoIds: experiment.trainingVideoIds ?? '',
    participantInstructions: experiment.participantInstructions ?? '',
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
    syntheticUsers: participantMode === 'synthetic',
    syntheticPersonas,
    syntheticSystemPrompt: experiment.syntheticSystemPrompt || promptDefaults.system,
    syntheticChoicePrompt: experiment.syntheticChoicePrompt || promptDefaults.choice,
    syntheticDecisionPrompt: experiment.syntheticDecisionPrompt || promptDefaults.feedback,
    syntheticQuestionnairePrompt: experiment.syntheticQuestionnairePrompt || promptDefaults.questionnaire,
    syntheticPromptVersion: Math.max(1, Number(experiment.syntheticPromptVersion) || 1),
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
    // Contract P5 defaults: older payloads and participant/public payloads omit these.
    customAlgorithmMode: experiment.customAlgorithmMode === 'project' ? 'project' : 'function',
    customProjectFiles: normalizeProjectFiles(experiment.customProjectFiles),
    customProjectEnvironmentId: typeof experiment.customProjectEnvironmentId === 'string' ? experiment.customProjectEnvironmentId : '',
    preFilterMethods,
    postFilterMethods,
    customPreFilterName: experiment.customPreFilterName ?? '',
    customPreFilterCode: experiment.customPreFilterCode ?? '',
    customPostFilterName: experiment.customPostFilterName ?? '',
    customPostFilterCode: experiment.customPostFilterCode ?? '',
    warmupVideoIds: experiment.warmupVideoIds ?? '',
    warmupMinWatchSeconds: Math.max(1, Number(experiment.warmupMinWatchSeconds ?? 5) || 5),
    participantCount: Math.max(0, Number(experiment.participantCount) || 0),
    recommendationLimit: Math.max(1, Number(experiment.recommendationLimit ?? 20) || 20),
    interactionDepth: Math.max(0, Number(experiment.interactionDepth ?? 20) || 0),
    syncVersion: normalizeSyncVersion(experiment.syncVersion),
  }
}

export function withResearcherId(experiments: ExperimentDraft[], researcherId: string): ExperimentDraft[] {
  return experiments.map((experiment) => normalizeExperimentDraft({ ...experiment, researcherId: experiment.researcherId ?? researcherId }))
}
