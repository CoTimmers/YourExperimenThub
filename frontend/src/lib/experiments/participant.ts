import type { ResearchInteractionAcknowledgement } from '../../api/endpoints.ts'
import { ApiError } from '../../api/client.ts'
import { PARTICIPANT_LIMITS, RESEARCH_ERROR_CODES } from '../experimentContract.ts'
import { createId } from './codes.ts'
import {
  QUESTIONNAIRE_ALREADY_STORED,
  drainOutbox,
  enqueueOutbox,
  isOutboxItemStored,
  outboxKey,
  outboxOffline,
  pendingQuestionnaire,
  whenOutboxSettled,
  type DrainResult,
  type OutboxOutcome,
  type QuestionnaireOutboxBody,
} from './outbox.ts'
import type {
  ExperimentDraft,
  ParticipantInteractionRow,
  ExperimentQuestionnaireAnswerInput,
  ExperimentQuestionnaireResponseRow,
  ParticipantReference,
  RecommendationVideoInput,
  RecordExperimentInteractionInput,
} from './types.ts'

/**
 * The participant as the server assigned them (contract C12): every event and
 * answer is sent under this id and arm; the server rejects anything else.
 */
export interface StudyParticipantIdentity {
  participantId: string
  algorithmId: string
}

export type ParticipantInteractionSyncState = 'synced' | 'queued' | 'unsent' | 'failed'

export interface ParticipantInteractionSaveResult {
  row: ParticipantInteractionRow
  /**
   * `synced`: stored by the server. `queued`: kept in the outbox (offline,
   * slow or failing server) and retried until delivered. `unsent`: queued, but
   * the browser refused to store it (storage full or disabled) — it is lost if
   * the tab closes before delivery. `failed`: refused for good by the server
   * (dropped; the participant gets a discreet notice).
   */
  syncState: ParticipantInteractionSyncState
  completedVideoCount?: number
  videoPhaseComplete?: boolean
}

/** How long a recorder waits for the first delivery attempt before reporting the event as queued. */
export const FIRST_ATTEMPT_WAIT_MS = 5_000

function firstAttempt(outcome: Promise<OutboxOutcome>, waitMs: number): Promise<OutboxOutcome> {
  return new Promise<OutboxOutcome>((resolve) => {
    const timeout = setTimeout(() => resolve({ status: 'queued' }), waitMs)
    void outcome.then((value) => {
      clearTimeout(timeout)
      resolve(value)
    })
  })
}

/** Delivers the pending items of every study of this account (ranking uses the participant's history). */
export async function flushParticipantOutbox(timeoutMs = 5_000): Promise<DrainResult> {
  return drainOutbox({ timeoutMs })
}

function valueToString(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return ''
  return String(value)
}

/** Longest free text (e.g. a video title) copied into an event's metadata. */
export const METADATA_TEXT_MAX_LENGTH = 300

/**
 * The event metadata as JSON, within the server's limit
 * (`PARTICIPANT_LIMITS.interactionMetadataMaxLength`): free-text values are
 * clamped, and if the JSON is still too long (escaping) the text values are
 * dropped — an over-long metadata would make the event a permanent 400.
 */
export function metadataToString(metadata: Record<string, unknown> | undefined): string {
  if (!metadata || Object.keys(metadata).length === 0) return ''
  const clamped: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(metadata)) {
    clamped[key] = typeof value === 'string' ? value.slice(0, METADATA_TEXT_MAX_LENGTH) : value
  }
  try {
    const json = JSON.stringify(clamped)
    if (json.length <= PARTICIPANT_LIMITS.interactionMetadataMaxLength) return json
    const numbersOnly = Object.fromEntries(Object.entries(clamped).filter(([, value]) => typeof value !== 'string' || value.length <= 80))
    const fallback = JSON.stringify(numbersOnly)
    return fallback.length <= PARTICIPANT_LIMITS.interactionMetadataMaxLength ? fallback : ''
  } catch {
    return ''
  }
}

/** The slate's video ids: the study video ids, as the ranking returned them. */
function recommendationIds(recommendedVideos: RecommendationVideoInput[]): string {
  return recommendedVideos.map((video) => video.videoId.trim()).filter(Boolean).join('|')
}

/**
 * The `user` of every interaction and questionnaire submission: the study and
 * the server-assigned participant id, nothing else. The participant row's own
 * fields (profile, contact consent, arm) are set at assignment only; the API
 * refuses them here.
 */
export function participantReference(
  experiment: Pick<ExperimentDraft, 'id'>,
  participant: Pick<StudyParticipantIdentity, 'participantId'>,
): ParticipantReference {
  return { experimentId: experiment.id, userId: participant.participantId }
}

/** A fresh client-generated id; the server stamps `createdAt` itself. */
function randomInteractionId(): string {
  return `runtime-${Date.now().toString(36)}-${createId()}`
}

/** 2 × 32-bit FNV-1a/Murmur-style hash of a string, as 16 hex characters (not cryptographic). */
function stableHash(value: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')
}

/**
 * The idempotency id of an impression: one impression per (participant, slate
 * — or phase for fixed sequences —, video, position). Re-renders, revisits of
 * the same slate and reloads therefore record it once: the server stores the
 * first copy of an `interactionId` and answers later copies idempotently.
 */
export function impressionInteractionId(input: {
  participantId: string
  /** The server slate id; for fixed sequences (warm-up, training) the phase name. */
  slateId: string
  videoId: string
  position: number
}): string {
  const tuple = [input.participantId, input.slateId, input.videoId, String(input.position)].join('\u0000')
  return `impression-${stableHash(tuple)}${stableHash(`${tuple}\u0001`)}`
}

function watchViewIdOf(metadata: Record<string, unknown> | undefined): string | null {
  const viewId = metadata?.watchViewId
  return typeof viewId === 'string' && viewId.trim() ? viewId.trim() : null
}

function watchTimeOfBody(body: unknown): number {
  const value = Number((body as { interaction?: { watchTimeMs?: unknown } } | null)?.interaction?.watchTimeMs)
  return Number.isFinite(value) ? value : 0
}

/**
 * The idempotency id of the `watch_time` reports of one viewing (API-CONTRACT
 * "watch_time: one row per viewing"): every cumulative report (`threshold`,
 * `hidden`, `final`) of the viewing `metadata.watchViewId` carries the same
 * id, and the server keeps the largest `watchTimeMs` in one row. Null without
 * a viewing id (a one-off report gets a random id).
 */
export function watchTimeInteractionId(participantId: string, metadata: Record<string, unknown> | undefined): string | null {
  const viewId = watchViewIdOf(metadata)
  if (!viewId) return null
  const tuple = [participantId, viewId].join('\u0000')
  return `watch-${stableHash(tuple)}${stableHash(`${tuple}\u0001`)}`
}

/**
 * Records one participant event under the server-assigned identity. The row is
 * written to the outbox first and delivered from there; the result reflects
 * the first delivery attempt (`queued` when offline or slow, never a false
 * "saved"). The acknowledgement carries the server's completion count.
 */
export async function recordExperimentInteraction(
  experiment: Pick<ExperimentDraft, 'id'>,
  participant: StudyParticipantIdentity,
  input: RecordExperimentInteractionInput,
): Promise<ParticipantInteractionSaveResult> {
  const eventType = input.eventType.trim() || 'event'
  const recommendedVideos = eventType === 'impression'
    ? (input.recommendedVideos ?? []).filter((video) => video.videoId.trim())
    : []
  const clientCreatedAt = new Date().toISOString()
  const row: ParticipantInteractionRow = {
    experimentId: experiment.id,
    interactionId: input.interactionId?.trim()
      || (eventType === 'watch_time' ? watchTimeInteractionId(participant.participantId, input.metadata) : null)
      || randomInteractionId(),
    userId: participant.participantId,
    videoId: input.videoId.trim(),
    eventType,
    rating: valueToString(input.rating),
    liked: valueToString(input.liked),
    watchTimeMs: valueToString(input.watchTimeMs),
    algorithmId: participant.algorithmId,
    rank: valueToString(input.rank),
    recommendationSetId: eventType === 'impression'
      ? input.recommendationSetId?.trim() || `impression-${Date.now().toString(36)}-${createId()}`
      : '',
    recommendedVideoIds: recommendationIds(recommendedVideos),
    recommendationLatencyMs: valueToString(input.recommendationLatencyMs),
    textFeedback: input.textFeedback?.trim().slice(0, PARTICIPANT_LIMITS.textFeedbackMaxLength) ?? '',
    source: 'runtime',
    // The server stamps its own time; the client time is kept in the metadata
    // so events delivered late (offline) can still be ordered as they happened.
    metadata: metadataToString({ ...input.metadata, clientCreatedAt }),
  }

  const key = outboxKey('interaction', experiment.id, row.interactionId)
  const cumulative = eventType === 'watch_time' && watchViewIdOf(input.metadata) !== null
  const outcome = await firstAttempt(enqueueOutbox({
    kind: 'interaction',
    experimentId: experiment.id,
    participantId: participant.participantId,
    id: row.interactionId,
    body: { user: participantReference(experiment, participant), interaction: row },
    // A later report of the same viewing replaces a smaller one still queued or in flight.
    supersedes: cumulative ? (pending) => watchTimeOfBody(pending) < watchTimeOfBody({ interaction: row }) : undefined,
  }), FIRST_ATTEMPT_WAIT_MS)
  if (outcome.status === 'sent') {
    const acknowledgement = outcome.response as ResearchInteractionAcknowledgement | undefined
    return {
      row,
      syncState: 'synced',
      completedVideoCount: acknowledgement?.completedVideoCount,
      videoPhaseComplete: acknowledgement?.videoPhaseComplete,
    }
  }
  if (outcome.status === 'queued') return { row, syncState: isOutboxItemStored(key) ? 'queued' : 'unsent' }
  return { row, syncState: 'failed' }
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

const SUBMISSION_ID_PATTERN = /^[A-Za-z0-9._:-]+$/

/** A client-generated questionnaire idempotency key (`[A-Za-z0-9._:-]`, ≤ 120 characters). */
export function createQuestionnaireSubmissionId(): string {
  return `questionnaire-${Date.now().toString(36)}-${createId()}`.slice(0, PARTICIPANT_LIMITS.submissionIdMaxLength)
}

export function isQuestionnaireSubmissionId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= PARTICIPANT_LIMITS.submissionIdMaxLength
    && SUBMISSION_ID_PATTERN.test(value)
}

export type QuestionnaireSubmissionOutcome =
  | { status: 'submitted'; rows: ExperimentQuestionnaireResponseRow[] }
  /** 409 QUESTIONNAIRE_ALREADY_SUBMITTED: this participant's answers are already stored (another tab or device). */
  | { status: 'alreadySubmitted' }
  /** Not delivered within the wait (offline, server unreachable): kept in the outbox and retried. */
  | { status: 'pending' }
  /** The study's questions changed (409 QUESTIONNAIRE_CHANGED): reload the study, review and resubmit (the answers are kept). */
  | { status: 'changed' }
  /** Refused for good (4xx): the answers were not stored. */
  | { status: 'rejected'; error: unknown }

function questionnaireOutcome(outcome: OutboxOutcome): QuestionnaireSubmissionOutcome {
  if (outcome.status === 'queued') return { status: 'pending' }
  if (outcome.status === 'rejected') {
    return outcome.error instanceof ApiError && outcome.error.code === RESEARCH_ERROR_CODES.questionnaireChanged
      ? { status: 'changed' }
      : { status: 'rejected', error: outcome.error }
  }
  if (outcome.response === QUESTIONNAIRE_ALREADY_STORED) return { status: 'alreadySubmitted' }
  const responses = (outcome.response as { responses?: unknown } | null | undefined)?.responses
  return { status: 'submitted', rows: (Array.isArray(responses) ? responses : []).filter(isQuestionnaireResponseRow) }
}

/**
 * Submits the final questionnaire once (contract C12) through the outbox, so
 * answers given offline are kept and delivered when the connection returns.
 * `submissionId` makes every re-send (lost answer, reload, second tab) an
 * idempotent success; a submission stored earlier under another id counts as
 * completion. Waits at most `waitMs` for the delivery.
 */
export async function recordExperimentQuestionnaireResponses(
  experiment: Pick<ExperimentDraft, 'id'>,
  participant: Pick<StudyParticipantIdentity, 'participantId'>,
  answers: ExperimentQuestionnaireAnswerInput[],
  submissionId: string,
  waitMs = 20_000,
): Promise<QuestionnaireSubmissionOutcome> {
  const body: QuestionnaireOutboxBody = {
    user: participantReference(experiment, participant),
    submissionId,
    responses: answers.map((answer) => ({
      questionId: answer.questionId,
      answerText: answer.answerText.slice(0, PARTICIPANT_LIMITS.questionnaireAnswerTextMaxLength),
      answerValue: answer.answerValue,
    })),
  }
  const first = await enqueueOutbox({
    kind: 'questionnaire',
    experimentId: experiment.id,
    participantId: participant.participantId,
    id: participant.participantId,
    body,
    // The participant's latest answers win over a copy still waiting (e.g. reviewed after the questions changed).
    replace: true,
  })
  if (first.status !== 'queued') return questionnaireOutcome(first)
  // Offline: nothing arrives before the connection returns; say so now instead of waiting.
  if (outboxOffline()) return { status: 'pending' }
  return questionnaireOutcome(await whenOutboxSettled(outboxKey('questionnaire', experiment.id, participant.participantId), waitMs))
}

/**
 * Waits for a questionnaire already in the outbox (a reload while it was
 * pending); null when none is pending. With `untilOnline` false an offline
 * browser answers `pending` at once; true keeps waiting for the connection.
 */
export async function awaitPendingQuestionnaire(
  experiment: Pick<ExperimentDraft, 'id'>,
  participant: Pick<StudyParticipantIdentity, 'participantId'>,
  waitMs = 20_000,
  untilOnline = false,
): Promise<QuestionnaireSubmissionOutcome | null> {
  if (!pendingQuestionnaire(experiment.id, participant.participantId)) return null
  if (!untilOnline && outboxOffline()) return { status: 'pending' }
  drainOutbox({ experimentId: experiment.id, timeoutMs: waitMs }).catch(() => undefined)
  return questionnaireOutcome(await whenOutboxSettled(outboxKey('questionnaire', experiment.id, participant.participantId), waitMs))
}

export function hasPendingQuestionnaire(experimentId: string, participantId: string): boolean {
  return pendingQuestionnaire(experimentId, participantId) !== null
}
