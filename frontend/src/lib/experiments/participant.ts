import {
  appendResearchExperimentInteraction,
  assignResearchExperimentParticipant,
  submitResearchExperimentQuestionnaire,
  type ResearchInteractionAcknowledgement,
} from '../../api/endpoints.ts'
import {
  effectiveAlgorithmAssignmentMode,
  experimentAlgorithmIds,
  isAssignmentSource,
  knownAlgorithmId,
} from './algorithms.ts'
import { createId } from './codes.ts'
import { normalizeRecommendedVideoId } from './csv.ts'
import { loadExperimentDatabase, mergeRows, saveExperimentDatabase } from './database.ts'
import { activeAccountStorageScope, loadExperiments, saveExperiments } from './storage.ts'
import type {
  ExperimentDatabase,
  ExperimentDraft,
  ExperimentInteractionRow,
  ExperimentParticipantAssignment,
  ExperimentQuestionnaireAnswerInput,
  ExperimentQuestionnaireResponseRow,
  ExperimentUserRow,
  RecommendationVideoInput,
  RecordExperimentInteractionInput,
} from './types.ts'

const PERMANENT_VIDEO_FAILURES = new Set([
  'invalid-youtube-video-id',
  'youtube-html5-player-error',
  'youtube-video-not-found-or-private',
  'youtube-embedding-disabled',
  'unsupported-video-source',
  'video-marked-unplayable',
  'platform-video-has-no-playable-stream',
])

interface ParticipantInteractionOutboxItem {
  experimentId: string
  user: ExperimentUserRow
  interaction: ExperimentInteractionRow
  attempts: number
  queuedAt: string
}

export type ParticipantInteractionSyncState = 'synced' | 'queued' | 'failed'

export interface ParticipantInteractionSaveResult {
  row: ExperimentInteractionRow
  syncState: ParticipantInteractionSyncState
  message?: string
  completedVideoCount?: number
  videoPhaseComplete?: boolean
}

const INTERACTION_OUTBOX_PREFIX = 'yeh.research.interactionOutbox.'
let participantOutboxFlush: Promise<void> | null = null
let participantOutboxListenerInstalled = false
const participantInteractionAcknowledgements = new Map<string, ResearchInteractionAcknowledgement>()

function interactionOutboxStorageKey(): string {
  return `${INTERACTION_OUTBOX_PREFIX}${encodeURIComponent(activeAccountStorageScope())}`
}

function readParticipantInteractionOutbox(): ParticipantInteractionOutboxItem[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(interactionOutboxStorageKey()) ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is ParticipantInteractionOutboxItem => {
      if (!item || typeof item !== 'object') return false
      const candidate = item as Partial<ParticipantInteractionOutboxItem>
      return typeof candidate.experimentId === 'string'
        && Boolean(candidate.user)
        && Boolean(candidate.interaction)
        && typeof candidate.interaction?.interactionId === 'string'
    }) : []
  } catch {
    return []
  }
}

function writeParticipantInteractionOutbox(items: ParticipantInteractionOutboxItem[]): boolean {
  try {
    localStorage.setItem(interactionOutboxStorageKey(), JSON.stringify(items))
    return true
  } catch {
    return false
  }
}

function notifyParticipantInteractionSync(
  interactionId: string,
  syncState: ParticipantInteractionSyncState,
  experimentId: string,
  acknowledgement?: ResearchInteractionAcknowledgement,
): void {
  window.dispatchEvent(new CustomEvent('yeh:experiment-interaction-sync', {
    detail: { interactionId, syncState, experimentId, acknowledgement },
  }))
}

function ensureParticipantOutboxRetry(): void {
  if (participantOutboxListenerInstalled) return
  participantOutboxListenerInstalled = true
  window.addEventListener('online', () => {
    void flushParticipantInteractionOutbox()
  })
}

export async function flushParticipantInteractionOutbox(): Promise<void> {
  ensureParticipantOutboxRetry()
  if (participantOutboxFlush) return participantOutboxFlush
  participantOutboxFlush = (async () => {
    for (const queued of readParticipantInteractionOutbox()) {
      try {
        const acknowledgement = await appendResearchExperimentInteraction(queued.experimentId, {
          user: queued.user,
          interaction: queued.interaction,
        })
        participantInteractionAcknowledgements.set(queued.interaction.interactionId, acknowledgement)
        if (participantInteractionAcknowledgements.size > 100) {
          const oldest = participantInteractionAcknowledgements.keys().next().value
          if (oldest) participantInteractionAcknowledgements.delete(oldest)
        }
        const remaining = readParticipantInteractionOutbox().filter(
          (item) => item.interaction.interactionId !== queued.interaction.interactionId,
        )
        writeParticipantInteractionOutbox(remaining)
        notifyParticipantInteractionSync(queued.interaction.interactionId, 'synced', queued.experimentId, acknowledgement)
      } catch {
        const current = readParticipantInteractionOutbox()
        writeParticipantInteractionOutbox(current.map((item) => (
          item.interaction.interactionId === queued.interaction.interactionId
            ? { ...item, attempts: item.attempts + 1 }
            : item
        )))
        notifyParticipantInteractionSync(queued.interaction.interactionId, 'queued', queued.experimentId)
        break
      }
    }
  })().finally(() => {
    participantOutboxFlush = null
  })
  return participantOutboxFlush
}

async function queueParticipantInteraction(
  experiment: ExperimentDraft,
  user: ExperimentUserRow | undefined,
  interaction: ExperimentInteractionRow,
): Promise<{ syncState: ParticipantInteractionSyncState; acknowledgement?: ResearchInteractionAcknowledgement }> {
  if (!user) return { syncState: 'failed' }
  ensureParticipantOutboxRetry()
  const queued: ParticipantInteractionOutboxItem = {
    experimentId: experiment.id,
    user,
    interaction,
    attempts: 0,
    queuedAt: new Date().toISOString(),
  }
  const outbox = readParticipantInteractionOutbox().filter(
    (item) => item.interaction.interactionId !== interaction.interactionId,
  )
  if (!writeParticipantInteractionOutbox([...outbox, queued])) {
    // Storage refused the outbox entry (quota, private mode). The server is the
    // primary store, so send directly instead of giving up on the interaction.
    try {
      const acknowledgement = await appendResearchExperimentInteraction(experiment.id, { user, interaction })
      notifyParticipantInteractionSync(interaction.interactionId, 'synced', experiment.id, acknowledgement)
      return { syncState: 'synced', acknowledgement }
    } catch {
      return { syncState: 'failed' }
    }
  }
  await flushParticipantInteractionOutbox()
  // A flush already in progress may have taken its initial snapshot before this
  // item was queued. Run once more before reporting it as offline/queued.
  if (readParticipantInteractionOutbox().some((item) => item.interaction.interactionId === interaction.interactionId)) {
    await flushParticipantInteractionOutbox()
  }
  const stillQueued = readParticipantInteractionOutbox().some(
    (item) => item.interaction.interactionId === interaction.interactionId,
  )
  const acknowledgement = participantInteractionAcknowledgements.get(interaction.interactionId)
  participantInteractionAcknowledgements.delete(interaction.interactionId)
  return {
    syncState: stillQueued ? 'queued' : 'synced',
    acknowledgement,
  }
}

function valueToString(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return ''
  return String(value)
}

function metadataToString(metadata: Record<string, unknown> | undefined): string {
  if (!metadata || Object.keys(metadata).length === 0) return ''
  try {
    return JSON.stringify(metadata)
  } catch {
    return ''
  }
}

function recommendationIds(recommendedVideos: RecommendationVideoInput[]): string {
  return recommendedVideos.map((video) => normalizeRecommendedVideoId(video.videoId)).filter(Boolean).join('|')
}

function isParticipantUserRow(row: ExperimentUserRow): boolean {
  return Boolean(row.userId.trim()) && row.source !== 'open' && row.source !== 'synthetic'
}

/**
 * Resolves the participant's arm without re-implementing assignment: the server
 * assigns (POST …/assignment, cached in the user row by assignParticipantAlgorithm)
 * and rejects interactions whose algorithmId disagrees. The client therefore
 * reuses the cached server assignment, or the caller's known algorithm, and
 * otherwise sends an empty algorithmId so the server fills its own.
 */
function resolveParticipantAssignment(
  database: ExperimentDatabase,
  experiment: ExperimentDraft,
  userId: string,
  preferredAlgorithmId?: string,
): Pick<ExperimentParticipantAssignment, 'algorithmId' | 'assignmentMode' | 'assignmentSource'> {
  const algorithmIds = experimentAlgorithmIds(experiment)
  const assignmentMode = effectiveAlgorithmAssignmentMode(experiment)
  const existing = database.users.find((user) => user.userId === userId)
  const existingAlgorithmId = knownAlgorithmId(existing?.algorithmId, algorithmIds)
  if (existingAlgorithmId && existing && existing.assignmentSource !== 'unassigned') {
    return { algorithmId: existingAlgorithmId, assignmentMode, assignmentSource: existing.assignmentSource }
  }
  const preferred = knownAlgorithmId(preferredAlgorithmId, algorithmIds)
  if (preferred) return { algorithmId: preferred, assignmentMode, assignmentSource: 'fallback' }
  return { algorithmId: '', assignmentMode, assignmentSource: 'unassigned' }
}

function upsertParticipantAssignment(
  database: ExperimentDatabase,
  experiment: ExperimentDraft,
  input: { userId: string; userProfile?: string; contactAgain?: boolean; createdAt?: string; algorithmId?: string },
): ExperimentParticipantAssignment {
  const userId = input.userId.trim() || 'unknown-participant'
  const createdAt = input.createdAt ?? new Date().toISOString()
  const assignment = resolveParticipantAssignment(database, experiment, userId, input.algorithmId)
  const existingIndex = database.users.findIndex((user) => user.userId === userId)

  if (existingIndex >= 0) {
    const existing = database.users[existingIndex]!
    database.users[existingIndex] = {
      ...existing,
      profile: existing.profile || input.userProfile?.trim() || '',
      contactAgain: existing.contactAgain || input.contactAgain || false,
      algorithmId: assignment.algorithmId,
      assignmentSource: assignment.assignmentSource,
      joinedAt: existing.joinedAt || createdAt,
    }
  } else {
    database.users.push({
      experimentId: experiment.id,
      userId,
      source: 'interaction',
      profile: input.userProfile?.trim() ?? '',
      contactAgain: input.contactAgain ?? false,
      algorithmId: assignment.algorithmId,
      assignmentSource: assignment.assignmentSource,
      joinedAt: createdAt,
    })
  }

  return { userId, ...assignment }
}

function updateExperimentParticipantCount(experiment: ExperimentDraft, database: ExperimentDatabase): void {
  if (!experiment.researcherId) return
  const runtimeUsers = new Set(
    database.interactions
      .filter((row) => row.source === 'runtime' && row.userId.trim())
      .map((row) => row.userId.trim()),
  )
  for (const user of database.users) {
    if (isParticipantUserRow(user) && user.joinedAt) runtimeUsers.add(user.userId.trim())
  }
  const participantCount = runtimeUsers.size
  if (participantCount === 0) return

  const next = loadExperiments(experiment.researcherId).map((item) =>
    item.id === experiment.id
      ? { ...item, participantCount: Math.max(item.participantCount, participantCount) }
      : item,
  )
  saveExperiments(next, experiment.researcherId)
}

export async function assignParticipantAlgorithm(
  experiment: ExperimentDraft,
  input: { userId: string; userProfile?: string; contactAgain?: boolean },
): Promise<ExperimentParticipantAssignment> {
  const response = await assignResearchExperimentParticipant(experiment.id, {
    participantId: input.userId,
    profile: input.userProfile,
    contactAgain: input.contactAgain,
  })
  const algorithmIds = experimentAlgorithmIds(experiment)
  const algorithmId = knownAlgorithmId(response.algorithmId, algorithmIds)
  if (!algorithmId) throw new Error('The server returned an algorithm that is not configured for this study.')
  const assignment: ExperimentParticipantAssignment = {
    userId: response.participantId,
    algorithmId,
    assignmentMode: effectiveAlgorithmAssignmentMode(experiment),
    assignmentSource: isAssignmentSource(response.assignmentSource) ? response.assignmentSource : 'unassigned',
  }
  const database = loadExperimentDatabase(experiment)
  const existingIndex = database.users.findIndex((user) => user.userId === assignment.userId)
  const row: ExperimentUserRow = {
    experimentId: experiment.id,
    userId: assignment.userId,
    source: existingIndex >= 0 ? database.users[existingIndex]!.source : 'interaction',
    profile: input.userProfile?.trim() ?? '',
    contactAgain: input.contactAgain ?? false,
    algorithmId: assignment.algorithmId,
    assignmentSource: assignment.assignmentSource,
    joinedAt: existingIndex >= 0 ? database.users[existingIndex]!.joinedAt : new Date().toISOString(),
  }
  if (existingIndex >= 0) database.users[existingIndex] = { ...database.users[existingIndex]!, ...row }
  else database.users.push(row)
  saveExperimentDatabase(database)
  return assignment
}

export async function recordExperimentInteraction(
  experiment: ExperimentDraft,
  input: RecordExperimentInteractionInput,
): Promise<ParticipantInteractionSaveResult> {
  const database = loadExperimentDatabase(experiment)
  const userId = input.userId.trim() || 'unknown-participant'
  const createdAt = input.createdAt ?? new Date().toISOString()
  const eventType = input.eventType.trim() || 'event'
  const assignment = upsertParticipantAssignment(database, experiment, {
    userId,
    userProfile: input.userProfile,
    contactAgain: input.contactAgain,
    createdAt,
    algorithmId: input.algorithmId,
  })
  const recommendedVideos = eventType === 'impression'
    ? (input.recommendedVideos ?? []).filter((video) => video.videoId.trim())
    : []
  const row: ExperimentInteractionRow = {
    experimentId: experiment.id,
    interactionId: `runtime-${Date.now().toString(36)}-${createId()}`,
    userId,
    videoId: input.videoId.trim(),
    eventType,
    rating: valueToString(input.rating),
    liked: valueToString(input.liked),
    watchTimeMs: valueToString(input.watchTimeMs),
    algorithmId: knownAlgorithmId(input.algorithmId, experimentAlgorithmIds(experiment)) || assignment.algorithmId,
    rank: valueToString(input.rank),
    recommendationSetId: recommendedVideos.length > 0
      ? input.recommendationSetId?.trim() || `impression-${Date.now().toString(36)}-${createId()}`
      : '',
    recommendedVideoIds: recommendationIds(recommendedVideos),
    recommendationLatencyMs: valueToString(input.recommendationLatencyMs),
    textFeedback: input.textFeedback?.trim() ?? '',
    createdAt,
    source: 'runtime',
    metadata: metadataToString(input.metadata),
  }

  const availabilityReason = input.metadata?.availabilityReason
  if (
    eventType === 'video_unavailable'
    && typeof availabilityReason === 'string'
    && PERMANENT_VIDEO_FAILURES.has(availabilityReason)
  ) {
    const video = database.videos.find((item) => item.videoId === row.videoId)
    if (video) {
      video.playable = false
      video.enrichmentStatus = 'skipped'
      video.enrichedAt = createdAt
      video.enrichmentError = `Runtime playback check: ${availabilityReason}`
    }
  }

  // Server first: the interaction is sent (or durably queued) before the local
  // cache is touched, so a storage failure can never lose participant data.
  const syncResult = await queueParticipantInteraction(
    experiment,
    database.users.find((user) => user.userId === userId),
    row,
  )
  if (syncResult.syncState !== 'failed') {
    database.interactions.push(row)
    saveExperimentDatabase(database)
    updateExperimentParticipantCount(experiment, database)
  }
  return {
    row,
    syncState: syncResult.syncState,
    completedVideoCount: syncResult.acknowledgement?.completedVideoCount,
    videoPhaseComplete: syncResult.acknowledgement?.videoPhaseComplete,
    message: syncResult.syncState === 'queued'
      ? 'Queued on this device; it will reach the server as soon as the connection returns.'
      : syncResult.syncState === 'failed'
        ? 'This interaction could not be sent to the server. Check your connection and try again before continuing.'
        : undefined,
  }
}

function isQuestionnaireResponseRow(value: unknown): value is ExperimentQuestionnaireResponseRow {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<ExperimentQuestionnaireResponseRow>
  return typeof row.experimentId === 'string'
    && typeof row.participantId === 'string'
    && typeof row.questionId === 'string'
    && typeof row.questionText === 'string'
    && typeof row.questionType === 'string'
    && typeof row.answerText === 'string'
    && (typeof row.answerValue === 'number' || row.answerValue === null)
    && typeof row.submissionId === 'string'
    && typeof row.submittedAt === 'string'
}

export async function recordExperimentQuestionnaireResponses(
  experiment: ExperimentDraft,
  participant: { userId: string; userProfile?: string; contactAgain?: boolean },
  answers: ExperimentQuestionnaireAnswerInput[],
): Promise<ExperimentQuestionnaireResponseRow[]> {
  const database = loadExperimentDatabase(experiment)
  const assignment = upsertParticipantAssignment(database, experiment, participant)
  const user = database.users.find((row) => row.userId === assignment.userId)
  if (!user) throw new Error('Could not prepare the participant record.')

  const result = await submitResearchExperimentQuestionnaire(experiment.id, {
    user,
    responses: answers,
  })
  const rows = result.responses.filter(isQuestionnaireResponseRow)
  if (rows.length !== answers.length) throw new Error('The questionnaire response could not be verified.')

  database.questionnaireResponses = mergeRows(
    database.questionnaireResponses,
    rows,
    (row) => `${row.participantId}:${row.questionId}`,
  )
  saveExperimentDatabase(database)
  updateExperimentParticipantCount(experiment, database)
  return rows
}
