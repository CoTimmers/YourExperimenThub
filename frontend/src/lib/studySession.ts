import {
  assignResearchExperimentParticipant,
  getResearchExperimentProgress,
  type ResearchParticipantAssignment,
  type ResearchParticipantProgress,
} from '../api/endpoints.ts'
import { AUTH_EVENTS, ApiError } from '../api/client.ts'
import { ALGORITHM_ASSIGNMENT_SOURCES, PARTICIPANT_LIMITS, RESEARCH_ERROR_CODES, type AlgorithmAssignmentSource } from './experimentContract.ts'
import { loadOwnedStudy, loadOwnedStudyByCode, loadPublishedStudyByCode, type LoadedStudy, type OwnedStudy } from './experiments/sync.ts'
import { activeAccountStorageScope } from './experiments/storage.ts'
import type { ExperimentDraft } from './experiments/types.ts'
import { onResearchReset } from './researchReset.ts'

/*
 * Participant identity, join and resume (contract C12).
 *
 * Identities are assigned by the server: the client never chooses or derives
 * a participant id (and never from the account handle). What the client may
 * add is an `externalId` — a recruitment-platform identifier — taken from the
 * study link (EXTERNAL_ID_QUERY_PARAMS), or typed by the participant when the
 * study uses manual arm assignment (then it must be one of the researcher's
 * imported participant ids).
 *
 * Joining is idempotent server-side; this module de-duplicates concurrent
 * joins of one tab and keeps the settled assignment for the page's lifetime.
 * The assignment's `progress` (refreshed with `GET …/progress`) is the source
 * of truth for resuming: completed videos are skipped, a stored questionnaire
 * is never asked again, a completed study shows the completion screen.
 */

/**
 * Query parameters read as the participant's recruitment id, in priority
 * order: `PROLIFIC_PID` (Prolific's `{{%PROLIFIC_PID%}}` placeholder),
 * `participant` and `pid` (generic, e.g. SONA or a custom panel).
 */
export const EXTERNAL_ID_QUERY_PARAMS = ['PROLIFIC_PID', 'participant', 'pid'] as const

/** The recruitment id carried by a study link, trimmed; null when absent or longer than the server allows. */
export function readExternalIdFromSearch(search: string): string | null {
  const params = new URLSearchParams(search)
  for (const name of EXTERNAL_ID_QUERY_PARAMS) {
    const value = params.get(name)?.trim() ?? ''
    if (value && value.length <= PARTICIPANT_LIMITS.externalIdMaxLength) return value
  }
  return null
}

export type ExternalIdProblem = 'empty' | 'tooLong'

/** Pure check of a typed/captured identifier against the assignment schema (trimmed, 1–500 characters, like imported ids). */
export function validateExternalId(value: string): ExternalIdProblem | null {
  const clean = value.trim()
  if (!clean) return 'empty'
  if (clean.length > PARTICIPANT_LIMITS.externalIdMaxLength) return 'tooLong'
  return null
}

function externalIdKey(code: string): string {
  return `yeh.study.externalId.${encodeURIComponent(activeAccountStorageScope())}.${encodeURIComponent(code.trim().toUpperCase())}`
}

/** Keeps the captured id for this tab so a sign-in round trip or a later page of the study still sends it. */
export function rememberExternalId(code: string, externalId: string): void {
  try {
    sessionStorage.setItem(externalIdKey(code), externalId.trim())
  } catch {
    /* Best effort: the id is also still in the address bar. */
  }
}

export function rememberedExternalId(code: string): string | null {
  try {
    const value = sessionStorage.getItem(externalIdKey(code))?.trim() ?? ''
    return value && value.length <= PARTICIPANT_LIMITS.externalIdMaxLength ? value : null
  } catch {
    return null
  }
}

/* ---------- progress ---------- */

export type StudyProgress = ResearchParticipantProgress

export const EMPTY_STUDY_PROGRESS: StudyProgress = {
  completedVideoIds: [],
  completedVideoCount: 0,
  skippedVideoIds: [],
  videoPhaseComplete: false,
  questionnaireSubmitted: false,
  completed: false,
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string' && id.length > 0)
}

/**
 * The server progress (contract C12), parsed strictly: a malformed payload is
 * an error, never silently turned into "nothing done yet".
 */
export function normalizeStudyProgress(value: unknown): StudyProgress {
  const candidate = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof StudyProgress, unknown>>
  if (
    !isIdList(candidate.completedVideoIds)
    || !isIdList(candidate.skippedVideoIds)
    || typeof candidate.completedVideoCount !== 'number'
    || !Number.isInteger(candidate.completedVideoCount)
    || candidate.completedVideoCount < 0
    || typeof candidate.videoPhaseComplete !== 'boolean'
    || typeof candidate.questionnaireSubmitted !== 'boolean'
    || typeof candidate.completed !== 'boolean'
  ) {
    throw new Error('The server returned an invalid study progress.')
  }
  return {
    completedVideoIds: Array.from(new Set(candidate.completedVideoIds)),
    completedVideoCount: candidate.completedVideoCount,
    skippedVideoIds: Array.from(new Set(candidate.skippedVideoIds)),
    videoPhaseComplete: candidate.videoPhaseComplete,
    questionnaireSubmitted: candidate.questionnaireSubmitted,
    completed: candidate.completed,
  }
}

/** Videos the participant is done with (completed or skipped as unavailable): resumed lists leave them out. */
export function resolvedStudyVideoIds(progress: StudyProgress): string[] {
  return Array.from(new Set([...progress.completedVideoIds, ...progress.skippedVideoIds]))
}

/** Where a (re)entering participant continues (pure; the server progress decides). */
export type ResumeStage = 'completed' | 'questionnaire' | 'videos'

export function resumeStage(
  progress: StudyProgress,
  input: {
    /** The study ends with a questionnaire (`endFormEnabled` and at least one question). */
    hasQuestionnaire: boolean
    /** This tab already finished the video phase (the list ran out before the server count reached the depth). */
    videoPhaseFinishedLocally: boolean
    /** This tab already stored the questionnaire. */
    questionnaireSubmittedLocally?: boolean
  },
): ResumeStage {
  if (progress.completed || progress.questionnaireSubmitted || input.questionnaireSubmittedLocally) return 'completed'
  if (progress.videoPhaseComplete || input.videoPhaseFinishedLocally) return input.hasQuestionnaire ? 'questionnaire' : 'completed'
  return 'videos'
}

/* ---------- assignment ---------- */

export interface StudyAssignment {
  participantId: string
  externalId: string
  algorithmId: string
  assignmentSource: AlgorithmAssignmentSource
  progress: StudyProgress
  ownerParticipant: boolean
}

function parseAssignmentSource(value: unknown): AlgorithmAssignmentSource {
  if (typeof value === 'string' && (ALGORITHM_ASSIGNMENT_SOURCES as readonly string[]).includes(value)) return value as AlgorithmAssignmentSource
  throw new Error('The server returned an invalid study assignment.')
}

function normalizeAssignment(value: ResearchParticipantAssignment): StudyAssignment {
  if (!value || typeof value.participantId !== 'string' || !value.participantId || typeof value.algorithmId !== 'string') {
    throw new Error('The server returned an invalid study assignment.')
  }
  return {
    participantId: value.participantId,
    externalId: typeof value.externalId === 'string' ? value.externalId : '',
    algorithmId: value.algorithmId,
    assignmentSource: parseAssignmentSource(value.assignmentSource),
    progress: normalizeStudyProgress(value.progress),
    ownerParticipant: value.ownerParticipant === true,
  }
}

export type StudyJoinErrorKind =
  /** Manual assignment: the participant must enter an imported participant id. */
  | 'externalIdRequired'
  /** 404 "Unknown participant identifier" (manual assignment). */
  | 'unknownExternalId'
  /** 409: the identifier is bound to another account. */
  | 'externalIdTaken'
  /** 403: signed in with a researcher account that does not own the study. */
  | 'accountType'
  /** 404: the study is closed, unpublished, or the invitation was withdrawn. */
  | 'notFound'
  /** 409 CONSENT_REQUIRED: the study asks for the participant's consent before the first join (nothing was stored). */
  | 'consentRequired'
  /** 409 CONSENT_CHANGED: the consent text changed since the page loaded; reload the study and ask again. */
  | 'consentChanged'
  | 'other'

export class StudyJoinError extends Error {
  readonly kind: StudyJoinErrorKind

  constructor(kind: StudyJoinErrorKind, message: string) {
    super(message)
    this.name = 'StudyJoinError'
    this.kind = kind
  }
}

const JOIN_ERROR_MESSAGES: Record<Exclude<StudyJoinErrorKind, 'other'>, string> = {
  externalIdRequired: 'Enter the participant identifier the research team gave you to start this study.',
  unknownExternalId: 'This participant identifier is not part of the study. Check it for typos, or contact the research team.',
  externalIdTaken: 'This participant identifier is already used by another account. Sign in with the account you used before, or contact the research team.',
  accountType: 'Only participant accounts can take part in a study. Sign in with a participant account.',
  notFound: 'This study is no longer available to your account. It may have closed, or your invitation was withdrawn.',
  consentRequired: 'This study asks for your consent before you take part.',
  consentChanged: 'The study information changed. Read it again before you take part.',
}

/** Maps an assignment failure to what the participant can do about it (by status and code, contract C12). */
export function classifyJoinError(error: unknown, input: { manual: boolean; externalId?: string }): StudyJoinError {
  if (error instanceof StudyJoinError) return error
  if (!(error instanceof ApiError)) {
    return new StudyJoinError('other', error instanceof Error ? error.message : 'Could not join the study. Check your connection and try again.')
  }
  if (error.status === 409 && error.code === RESEARCH_ERROR_CODES.consentRequired) {
    return new StudyJoinError('consentRequired', JOIN_ERROR_MESSAGES.consentRequired)
  }
  if (error.status === 409 && error.code === RESEARCH_ERROR_CODES.consentChanged) {
    return new StudyJoinError('consentChanged', JOIN_ERROR_MESSAGES.consentChanged)
  }
  if (input.manual && error.status === 400 && !input.externalId) {
    return new StudyJoinError('externalIdRequired', JOIN_ERROR_MESSAGES.externalIdRequired)
  }
  if (error.status === 404) {
    // "Unknown participant identifier" is the only 404 an existing, accessible
    // manual-assignment study answers to a claim.
    if (input.manual && input.externalId && !/experiment not found/i.test(error.message)) {
      return new StudyJoinError('unknownExternalId', JOIN_ERROR_MESSAGES.unknownExternalId)
    }
    return new StudyJoinError('notFound', JOIN_ERROR_MESSAGES.notFound)
  }
  if (error.status === 409 && input.manual && input.externalId) {
    return new StudyJoinError('externalIdTaken', JOIN_ERROR_MESSAGES.externalIdTaken)
  }
  if (error.status === 403) return new StudyJoinError('accountType', JOIN_ERROR_MESSAGES.accountType)
  return new StudyJoinError('other', error.message || 'Could not join the study. Try again.')
}

export interface JoinStudyInput {
  externalId?: string | null
  /**
   * The participant agreed to the study's consent text: the study payload's
   * `consentTextHash`. Needed by the first join of a study with a consent
   * text; a returning participant joins without it.
   */
  consentTextHash?: string | null
}

/** A 409 about the consent step: the join itself must not be retried differently. */
function isConsentConflict(error: ApiError): boolean {
  return error.code === RESEARCH_ERROR_CODES.consentRequired || error.code === RESEARCH_ERROR_CODES.consentChanged
}

export interface JoinStudyResult {
  assignment: StudyAssignment
  /**
   * The link carried a recruitment id the server did not take: this account
   * already joined (with another id, and after producing data it cannot change).
   */
  externalIdIgnored: boolean
}

/** How often a join is retried while the server answers 503 STUDY_BUSY (a long save holds the study). */
export const JOIN_BUSY_MAX_RETRIES = 5

function isStudyBusy(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 503 && error.code === RESEARCH_ERROR_CODES.studyBusy
}

/** `POST …/assignment`, retried after `Retry-After` (2 s by default) while the study is busy. */
async function assignWithBusyRetry(
  experimentId: string,
  body: Parameters<typeof assignResearchExperimentParticipant>[1],
): Promise<Awaited<ReturnType<typeof assignResearchExperimentParticipant>>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await assignResearchExperimentParticipant(experimentId, body)
    } catch (error) {
      if (!isStudyBusy(error) || attempt >= JOIN_BUSY_MAX_RETRIES) throw error
      const seconds = Math.min(30, Math.max(1, error.retryAfterSeconds ?? 2))
      await new Promise((resolve) => setTimeout(resolve, seconds * 1_000))
    }
  }
}

/**
 * `POST …/assignment` (retried while the server answers 503 STUDY_BUSY). A 409 while sending a recruitment id means this account
 * is already bound (another id, or data already recorded): the join is
 * retried without it so the existing binding continues. Manual-assignment
 * studies get the same retry; when that account has no binding the original
 * conflict (id bound to another account) is reported.
 */
export async function joinStudy(
  experiment: Pick<ExperimentDraft, 'id' | 'algorithmAssignmentMode'>,
  input: JoinStudyInput = {},
): Promise<JoinStudyResult> {
  const manual = experiment.algorithmAssignmentMode === 'manual'
  const externalId = input.externalId?.trim() || undefined
  const consentTextHash = input.consentTextHash || undefined
  const body = { externalId, consentTextHash }
  try {
    return { assignment: normalizeAssignment(await assignWithBusyRetry(experiment.id, body)), externalIdIgnored: false }
  } catch (error) {
    if (externalId && error instanceof ApiError && error.status === 409 && !isConsentConflict(error)) {
      try {
        const assignment = normalizeAssignment(
          await assignWithBusyRetry(experiment.id, { consentTextHash }),
        )
        return { assignment, externalIdIgnored: assignment.externalId !== externalId }
      } catch {
        throw classifyJoinError(error, { manual, externalId })
      }
    }
    throw classifyJoinError(error, { manual, externalId })
  }
}

/* ---------- per-tab cache ---------- */

interface CacheEntry {
  promise: Promise<JoinStudyResult>
  settled?: JoinStudyResult
}

const joins = new Map<string, CacheEntry>()

function cacheKey(experimentId: string): string {
  return `${activeAccountStorageScope()}\u0000${experimentId}`
}

if (typeof window !== 'undefined') {
  window.addEventListener(AUTH_EVENTS.logout, () => joins.clear())
}
// Logout, session end or account switch: no join or owned-code of the previous account survives.
onResearchReset(() => {
  joins.clear()
  ownedCodes.clear()
})

/**
 * Joins once per tab and study (concurrent callers share the request; a
 * failure is not cached, so the next call retries).
 */
export function ensureStudyJoin(
  experiment: Pick<ExperimentDraft, 'id' | 'algorithmAssignmentMode'>,
  input: JoinStudyInput = {},
): Promise<JoinStudyResult> {
  const key = cacheKey(experiment.id)
  const existing = joins.get(key)
  if (existing) return existing.promise
  const entry: CacheEntry = {
    promise: joinStudy(experiment, input).then(
      (result) => {
        entry.settled = result
        return result
      },
      (error: unknown) => {
        joins.delete(key)
        throw error
      },
    ),
  }
  joins.set(key, entry)
  return entry.promise
}

/** The settled assignment of this tab, if any. */
export function cachedStudyJoin(experimentId: string): JoinStudyResult | null {
  return joins.get(cacheKey(experimentId))?.settled ?? null
}

/** Replaces the cached progress (after `GET …/progress`, an acknowledgement or a questionnaire). */
export function updateCachedStudyProgress(experimentId: string, progress: StudyProgress): void {
  const entry = joins.get(cacheKey(experimentId))
  if (!entry?.settled) return
  const settled = { ...entry.settled, assignment: { ...entry.settled.assignment, progress } }
  entry.settled = settled
  entry.promise = Promise.resolve(settled)
}

export interface StudyProgressCheck {
  progress: StudyProgress
  /**
   * The participant's completion link (the server fills it in only once the
   * study is `completed`); "" otherwise, and for anything but an `https:` URL.
   */
  completionUrl: string
}

function httpsUrlOrEmpty(value: unknown): string {
  if (typeof value !== 'string' || !value) return ''
  try {
    return new URL(value).protocol === 'https:' ? value : ''
  } catch {
    return ''
  }
}

/**
 * The current server progress of the caller's binding (`GET …/progress`),
 * written into the cache, with the completion link the server gives a
 * completed participant. Null for an owner without a binding (preview).
 */
export async function checkStudyProgress(experimentId: string): Promise<StudyProgressCheck | null> {
  const result = await getResearchExperimentProgress(experimentId)
  if (result.preview || !result.participantId) return null
  const progress = normalizeStudyProgress(result.progress)
  updateCachedStudyProgress(experimentId, progress)
  return { progress, completionUrl: progress.completed ? httpsUrlOrEmpty(result.completionUrl) : '' }
}

/** `checkStudyProgress` without the completion link. */
export async function refreshStudyProgress(experimentId: string): Promise<StudyProgress | null> {
  return (await checkStudyProgress(experimentId))?.progress ?? null
}

/** Test hook. */
export function resetStudyJoins(): void {
  joins.clear()
  ownedCodes.clear()
}

/* ---------- which study, and in which role ---------- */

export interface ResolvedStudy extends LoadedStudy {
  /** The signed-in researcher owns this study: it opens as a preview that records nothing. */
  owner: boolean
}

export type StudyLookup =
  | { status: 'found'; study: ResolvedStudy }
  | { status: 'notFound' }
  | { status: 'error'; message: string }

const OWNED_CODE_TTL_MS = 60_000
/** Researcher + code → the owned experiment id (or null: not owned), so study navigation does not re-list every experiment. */
const ownedCodes = new Map<string, { at: number; experimentId: string | null }>()

async function ownedStudyForCode(code: string, researcherId: string): Promise<OwnedStudy | null> {
  const key = `${researcherId}\u0000${code.trim().toUpperCase()}`
  const cached = ownedCodes.get(key)
  const fresh = cached && Date.now() - cached.at <= OWNED_CODE_TTL_MS
  if (fresh && cached.experimentId === null) return null
  if (fresh && cached.experimentId) {
    try {
      const owned = await loadOwnedStudy(cached.experimentId, researcherId)
      if (owned && owned.experiment.code.toUpperCase() === code.trim().toUpperCase()) return owned
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error
    }
  }
  const owned = await loadOwnedStudyByCode(code, researcherId)
  ownedCodes.set(key, { at: Date.now(), experimentId: owned?.experiment.id ?? null })
  return owned
}

/**
 * Resolves a study code for the signed-in account: a researcher's own study
 * (any status) comes from the owner endpoints and opens as an owner preview;
 * everybody else gets the published participant payload (the server answers
 * 404 for drafts, synthetic studies and invite-only studies without access).
 */
export async function lookupStudyByCode(
  code: string,
  account: { id: string; accountType: string } | null,
): Promise<StudyLookup> {
  try {
    if (account?.accountType === 'researcher') {
      const owned = await ownedStudyForCode(code, account.id)
      if (owned) return { status: 'found', study: { experiment: owned.experiment, database: owned.database, owner: true } }
    }
    const published = await loadPublishedStudyByCode(code)
    return published ? { status: 'found', study: { ...published, owner: false } } : { status: 'notFound' }
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return { status: 'notFound' }
    return { status: 'error', message: error instanceof Error ? error.message : 'Could not load the study.' }
  }
}
