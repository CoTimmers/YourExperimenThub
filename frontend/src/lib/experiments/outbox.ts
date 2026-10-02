import {
  appendResearchExperimentInteraction,
  submitResearchExperimentQuestionnaire,
  type ResearchInteractionAcknowledgement,
} from '../../api/endpoints.ts'
import { ApiError, refreshSessionIfExpiring, type RequestOptions } from '../../api/client.ts'
import { RESEARCH_ERROR_CODES } from '../experimentContract.ts'
import { TERMS_ERROR_CODES } from '../terms.ts'
import type { ParticipantInteractionRow, ParticipantReference } from './types.ts'
import { activeAccountStorageScope } from './storage.ts'

/*
 * The participant outbox: every interaction and the final questionnaire of a
 * study participant are written here first (per account, in localStorage) and
 * delivered by this module. Delivery rules:
 *
 * - Every item is independent: it has its own attempt count and back-off, and
 *   up to OUTBOX_MAX_PARALLEL requests run at once, so one failing or slow item
 *   never blocks the others (no head-of-line blocking).
 * - Every request is aborted after OUTBOX_REQUEST_TIMEOUT_MS.
 * - Transient failures (network, timeout, 5xx, 401, 408, 429) are retried with
 *   exponential back-off and jitter; a `Retry-After` (429/503) is honoured.
 * - A permanent rejection (any other 4xx) is dropped and counted: retrying the
 *   same body can never succeed. The participant sees a discreet notice.
 * - Items are idempotent (the server dedupes interactions by `interactionId`
 *   and questionnaires by `submissionId`), so re-sending after a lost answer, a
 *   reload or from two tabs is safe. A 409 INTERACTION_CONFLICT (the id is
 *   stored with other content) is permanent: dropped and counted.
 * - Cumulative reports (`watch_time`: every report of one viewing shares one
 *   `interactionId`, the server keeps the largest) replace the queued body of
 *   the same id when they are larger — never the other way round. A report
 *   queued while an earlier one of the same id is in flight is sent after it
 *   settles (the `revision` of the entry), never dropped as a duplicate.
 * - Pending items are resumed at sign-in (`resumeParticipantOutbox`) and when
 *   the browser comes back online; when the tab becomes visible again the due
 *   items are delivered (the back-off still applies). When the tab is hidden
 *   the due items are sent with `fetch(…, { keepalive: true })` (within the
 *   parallel cap) and, when the page is unloaded, every due or in-flight item
 *   is, within the 64 KiB keepalive budget (larger items stay stored for the
 *   next page load). An item queued while the page is being hidden or unloaded
 *   (e.g. the final `watch_time` of the video being watched) is sent with
 *   keepalive at once.
 * - Items belong to the account that was signed in when they were queued
 *   (storage keys are scoped by account id). When the session ends without
 *   an explicit logout (expired or revoked session, logout in another tab) the
 *   queue is suspended, not deleted: the same account signing in again resumes
 *   it; another account signing in purges it (`purgeForeignOutboxItems`).
 *   Without a signed-in account nothing is queued (the item is refused).
 */

export type OutboxKind = 'interaction' | 'questionnaire'

export interface InteractionOutboxBody {
  user: ParticipantReference
  interaction: ParticipantInteractionRow
}

export interface QuestionnaireOutboxBody {
  user: ParticipantReference
  submissionId: string
  responses: Array<{ questionId: string; answerText: string; answerValue: number | null }>
}

interface OutboxEntry {
  v: 1
  /** `kind:experimentId:id` — enqueueing the same key twice keeps one item. */
  key: string
  kind: OutboxKind
  experimentId: string
  participantId: string
  body: InteractionOutboxBody | QuestionnaireOutboxBody
  /** UTF-8 size of the JSON body (keepalive budget). */
  bytes: number
  attempts: number
  /** Earliest next attempt (back-off). */
  nextAttemptAt: number
  /** Earliest attempt the server allowed (`Retry-After`); never forced earlier. */
  notBefore: number
  queuedAt: number
  /** Bumped when a larger cumulative report replaced the body; an attempt that sent an older revision is followed by another. */
  revision?: number
}

export type OutboxOutcome =
  /** The server stored the item (or already had it). */
  | { status: 'sent'; response: unknown }
  /** Not delivered yet (offline, timeout, 5xx, 429…): it stays queued and is retried. */
  | { status: 'queued' }
  /** Permanently refused (4xx): dropped and counted. */
  | { status: 'rejected'; error: unknown }

export interface OutboxStatus {
  /** Items of this experiment not delivered yet. */
  pending: number
  /**
   * Pending items this browser could not store (storage full or disabled):
   * they only live in this tab and are lost if it is closed before delivery.
   */
  unstored: number
  /** Items of this experiment the server refused for good (this page's lifetime and tab). */
  dropped: number
  /** The browser reports no network. */
  offline: boolean
}

export interface DrainResult extends OutboxStatus {
  /** Nothing of the experiment is left to send. */
  drained: boolean
}

export const OUTBOX_STORAGE_PREFIX = 'yeh.research.outbox.'
const DROPPED_STORAGE_PREFIX = 'yeh.research.dropped.'
/** Questionnaire answers the server refused because the questions changed (409 QUESTIONNAIRE_CHANGED), kept for the participant to review. */
const REVIEW_STORAGE_PREFIX = 'yeh.research.review.'
export const OUTBOX_REQUEST_TIMEOUT_MS = 15_000
export const OUTBOX_MAX_PARALLEL = 3
export const OUTBOX_BACKOFF_BASE_MS = 1_000
export const OUTBOX_BACKOFF_MAX_MS = 60_000
/** Browsers refuse keepalive requests beyond 64 KiB of in-flight bodies per page: keep a margin for headers. */
export const KEEPALIVE_BUDGET_BYTES = 60 * 1024
const KEEPALIVE_OVERHEAD_BYTES = 1_024
/** `activeAccountStorageScope()` when no account is signed in on this device. */
const ANONYMOUS_SCOPE = 'anonymous'

/** Marker response of a questionnaire the server already stored (409 QUESTIONNAIRE_ALREADY_SUBMITTED). */
export const QUESTIONNAIRE_ALREADY_STORED = Object.freeze({ alreadySubmitted: true as const })

/* ---------- pure helpers (exported for tests) ---------- */

/**
 * A 4xx other than 401 (session refresh), 408 and 429 will never succeed with
 * the same body — except 403 TERMS_NOT_ACCEPTED: the account has to accept the
 * new Terms of Use first, and the same body goes through afterwards.
 */
export function isPermanentOutboxError(error: unknown): boolean {
  return error instanceof ApiError
    && error.status >= 400
    && error.status < 500
    && error.status !== 401
    && error.status !== 408
    && error.status !== 429
    && error.code !== TERMS_ERROR_CODES.notAccepted
}

/**
 * Delay before attempt `attempts + 1`: exponential back-off (1 s, 2 s, 4 s, …,
 * capped at 60 s) with "equal jitter" (half fixed, half random), never shorter
 * than the server's `Retry-After`.
 */
export function outboxRetryDelayMs(attempts: number, retryAfterSeconds?: number, random: () => number = Math.random): number {
  const exponential = Math.min(OUTBOX_BACKOFF_MAX_MS, OUTBOX_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1))
  const jittered = Math.round(exponential / 2 + random() * (exponential / 2))
  return Math.max(jittered, (retryAfterSeconds ?? 0) * 1_000)
}

function utf8Length(value: string): number {
  return typeof TextEncoder === 'undefined' ? value.length * 3 : new TextEncoder().encode(value).length
}

/* ---------- storage (one key per item, so tabs never overwrite each other's items) ---------- */

function scopePrefix(scope: string): string {
  return `${OUTBOX_STORAGE_PREFIX}${encodeURIComponent(scope)}::`
}

function entryStorageKey(scope: string, key: string): string {
  return `${scopePrefix(scope)}${encodeURIComponent(key)}`
}

function isEntry(value: unknown): value is OutboxEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<OutboxEntry>
  return entry.v === 1
    && typeof entry.key === 'string'
    && (entry.kind === 'interaction' || entry.kind === 'questionnaire')
    && typeof entry.experimentId === 'string'
    && typeof entry.participantId === 'string'
    && Boolean(entry.body)
    && typeof entry.bytes === 'number'
    && typeof entry.attempts === 'number'
    && typeof entry.nextAttemptAt === 'number'
    && typeof entry.notBefore === 'number'
    && typeof entry.queuedAt === 'number'
}

/** False when storage refused the item (quota, disabled storage): it then lives in this tab's memory only. */
function persist(scope: string, entry: OutboxEntry): boolean {
  try {
    localStorage.setItem(entryStorageKey(scope, entry.key), JSON.stringify(entry))
    unstored.delete(entry.key)
    return true
  } catch {
    unstored.add(entry.key)
    return false
  }
}

function unpersist(scope: string, key: string): void {
  try {
    localStorage.removeItem(entryStorageKey(scope, key))
  } catch {
    /* Nothing stored. */
  }
}

function readStoredEntries(scope: string): OutboxEntry[] {
  const prefix = scopePrefix(scope)
  const entries: OutboxEntry[] = []
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const storageKey = localStorage.key(index)
      if (!storageKey?.startsWith(prefix)) continue
      try {
        const parsed = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as unknown
        if (isEntry(parsed)) entries.push(parsed)
      } catch {
        /* A corrupt item is skipped. */
      }
    }
  } catch {
    /* Storage unavailable. */
  }
  return entries
}

function isQuestionnaireChanged(error: unknown): boolean {
  return error instanceof ApiError && error.code === RESEARCH_ERROR_CODES.questionnaireChanged
}

function reviewStorageKey(scope: string, experimentId: string, participantId: string): string {
  return `${REVIEW_STORAGE_PREFIX}${encodeURIComponent(scope)}::${encodeURIComponent(experimentId)}::${encodeURIComponent(participantId)}`
}

function writeReview(scope: string, entry: OutboxEntry): void {
  try {
    localStorage.setItem(reviewStorageKey(scope, entry.experimentId, entry.participantId), JSON.stringify(entry.body))
  } catch {
    /* The page that waits for this answer still gets the rejection and keeps the answers on screen. */
  }
}

/**
 * Answers refused because the study's questions changed (409
 * QUESTIONNAIRE_CHANGED), waiting for the participant to review them; null
 * when there are none.
 */
export function questionnaireToReview(experimentId: string, participantId: string): QuestionnaireOutboxBody | null {
  try {
    const raw = localStorage.getItem(reviewStorageKey(activeAccountStorageScope(), experimentId, participantId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<QuestionnaireOutboxBody>
    return parsed && Array.isArray(parsed.responses) && typeof parsed.submissionId === 'string' ? parsed as QuestionnaireOutboxBody : null
  } catch {
    return null
  }
}

/** The reviewed answers were submitted again (or the questionnaire is done). */
export function clearQuestionnaireReview(experimentId: string, participantId: string): void {
  try {
    localStorage.removeItem(reviewStorageKey(activeAccountStorageScope(), experimentId, participantId))
  } catch {
    /* Nothing stored. */
  }
}

function droppedStorageKey(scope: string, experimentId: string): string {
  return `${DROPPED_STORAGE_PREFIX}${encodeURIComponent(scope)}::${encodeURIComponent(experimentId)}`
}

function readDropped(scope: string, experimentId: string): number {
  try {
    const value = Number(sessionStorage.getItem(droppedStorageKey(scope, experimentId)))
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
  } catch {
    return 0
  }
}

function writeDropped(scope: string, experimentId: string, count: number): void {
  try {
    sessionStorage.setItem(droppedStorageKey(scope, experimentId), String(count))
  } catch {
    /* The in-memory count still drives the notice. */
  }
}

/* ---------- module state ---------- */

const memory = new Map<string, OutboxEntry>()
/** Keys of pending items storage refused (they would not survive this tab). */
const unstored = new Set<string>()
const inFlight = new Map<string, AbortController>()
/** Keys whose request in flight was sent with keepalive (it survives the page: an unload does not send it again). */
const keepaliveInFlight = new Map<string, number>()
const firstAttemptWaiters = new Map<string, Array<(outcome: OutboxOutcome) => void>>()
const settleWaiters = new Map<string, Array<(outcome: OutboxOutcome) => void>>()
const droppedByExperiment = new Map<string, number>()
const listeners = new Set<() => void>()
let currentScope: string | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let version = 0
let lifecycleInstalled = false
/** The session ended without an explicit logout: items are kept but not delivered until an account signs in. */
let suspended = false
/** The page is being hidden or unloaded: new items are sent with keepalive at once. */
let pageHiding = false
/** Keepalive bytes left for the current hide/unload (browsers cap in-flight keepalive bodies per page). */
let keepaliveBudget = KEEPALIVE_BUDGET_BYTES

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

function addWaiter(map: Map<string, Array<(outcome: OutboxOutcome) => void>>, key: string, resolve: (outcome: OutboxOutcome) => void): void {
  const list = map.get(key) ?? []
  list.push(resolve)
  map.set(key, list)
}

function resolveWaiters(map: Map<string, Array<(outcome: OutboxOutcome) => void>>, key: string, outcome: OutboxOutcome): void {
  const list = map.get(key)
  if (!list) return
  map.delete(key)
  for (const resolve of list) resolve(outcome)
}

/**
 * Aligns the in-memory queue with the signed-in account. The stored items
 * (earlier pages, other tabs) are read when the account changes and when
 * `reload` asks for it (resume, drain) — not on every enqueue.
 */
function syncScope(reload = true): string {
  const scope = activeAccountStorageScope()
  let changed = false
  if (scope !== currentScope) {
    for (const controller of inFlight.values()) controller.abort()
    inFlight.clear()
    keepaliveInFlight.clear()
    memory.clear()
    unstored.clear()
    droppedByExperiment.clear()
    currentScope = scope
    changed = true
  }
  if (reload || changed) {
    for (const entry of readStoredEntries(scope)) {
      if (!memory.has(entry.key)) memory.set(entry.key, entry)
    }
  }
  return scope
}

function orderedEntries(): OutboxEntry[] {
  return Array.from(memory.values()).sort((left, right) => left.queuedAt - right.queuedAt || left.key.localeCompare(right.key))
}

/* ---------- delivery ---------- */

function sendEntry(entry: OutboxEntry, options: RequestOptions): Promise<unknown> {
  if (entry.kind === 'questionnaire') {
    return submitResearchExperimentQuestionnaire(entry.experimentId, entry.body as QuestionnaireOutboxBody, options)
      .catch((error: unknown) => {
        // Another tab or device stored this participant's answers first: that is the completion we wanted.
        if (error instanceof ApiError && error.code === RESEARCH_ERROR_CODES.questionnaireAlreadySubmitted) return QUESTIONNAIRE_ALREADY_STORED
        throw error
      })
  }
  return appendResearchExperimentInteraction(entry.experimentId, entry.body as InteractionOutboxBody, options)
}

function notifySync(entry: OutboxEntry, syncState: 'synced' | 'failed', response?: unknown): void {
  if (entry.kind !== 'interaction' || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('yeh:experiment-interaction-sync', {
    detail: {
      interactionId: (entry.body as InteractionOutboxBody).interaction.interactionId,
      syncState,
      experimentId: entry.experimentId,
      acknowledgement: syncState === 'synced' ? response as ResearchInteractionAcknowledgement : undefined,
    },
  }))
}

function settle(scope: string, entry: OutboxEntry, outcome: OutboxOutcome, sentRevision: number, error?: unknown): void {
  // Purged (logout, account switch) while in flight: nothing to record.
  if (scope !== currentScope || memory.get(entry.key) !== entry) {
    resolveWaiters(firstAttemptWaiters, entry.key, outcome)
    resolveWaiters(settleWaiters, entry.key, outcome)
    return
  }
  if (outcome.status !== 'queued' && sentRevision !== (entry.revision ?? 0)) {
    // A larger cumulative report replaced the body while the older one was in
    // flight: whatever the older one's fate, the newer one still has to go.
    entry.attempts = 0
    entry.nextAttemptAt = Math.max(Date.now(), entry.notBefore)
    persist(scope, entry)
    if (outcome.status === 'sent') {
      // The viewing is on the server (with the older value): recorders waiting for a first answer get it.
      notifySync(entry, 'synced', outcome.response)
      resolveWaiters(firstAttemptWaiters, entry.key, outcome)
    }
    emit()
    return
  }
  if (outcome.status === 'queued') {
    entry.attempts += 1
    const retryAfter = error instanceof ApiError ? error.retryAfterSeconds : undefined
    const now = Date.now()
    if (retryAfter !== undefined) entry.notBefore = now + retryAfter * 1_000
    entry.nextAttemptAt = now + outboxRetryDelayMs(entry.attempts, retryAfter)
    persist(scope, entry)
    resolveWaiters(firstAttemptWaiters, entry.key, outcome)
    emit()
    return
  }
  memory.delete(entry.key)
  unpersist(scope, entry.key)
  if (outcome.status === 'rejected' && entry.kind === 'questionnaire' && isQuestionnaireChanged(outcome.error)) {
    // Not an answer the server can never take: the questions changed. The
    // answers are kept for the questionnaire page, which reloads the study and
    // asks the participant to review and resubmit them — never dropped silently.
    writeReview(scope, entry)
  } else if (outcome.status === 'rejected') {
    const dropped = (droppedByExperiment.get(entry.experimentId) ?? readDropped(scope, entry.experimentId)) + 1
    droppedByExperiment.set(entry.experimentId, dropped)
    writeDropped(scope, entry.experimentId, dropped)
    notifySync(entry, 'failed')
  } else {
    notifySync(entry, 'synced', outcome.response)
  }
  resolveWaiters(firstAttemptWaiters, entry.key, outcome)
  resolveWaiters(settleWaiters, entry.key, outcome)
  emit()
}

async function attempt(scope: string, entry: OutboxEntry, keepalive: boolean): Promise<void> {
  const controller = new AbortController()
  const sentRevision = entry.revision ?? 0
  inFlight.set(entry.key, controller)
  if (keepalive) keepaliveInFlight.set(entry.key, sentRevision)
  else keepaliveInFlight.delete(entry.key)
  const timeout = setTimeout(() => controller.abort(), OUTBOX_REQUEST_TIMEOUT_MS)
  emit()
  let outcome: OutboxOutcome
  let failure: unknown
  try {
    outcome = { status: 'sent', response: await sendEntry(entry, { signal: controller.signal, keepalive }) }
  } catch (error) {
    failure = error
    outcome = isPermanentOutboxError(error) ? { status: 'rejected', error } : { status: 'queued' }
  } finally {
    clearTimeout(timeout)
    if (inFlight.get(entry.key) === controller) {
      inFlight.delete(entry.key)
      keepaliveInFlight.delete(entry.key)
    }
  }
  settle(scope, entry, outcome, sentRevision, failure)
  pump()
}

function scheduleTimer(): void {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
  if (isOffline() || suspended) return
  // With every slot taken, an item that is already due starts when a request
  // settles (attempt → pump): arming a timer for it would fire at once, again
  // and again, until then. Only a later retry needs the timer.
  const saturated = inFlight.size >= OUTBOX_MAX_PARALLEL
  const now = Date.now()
  let next = Number.POSITIVE_INFINITY
  for (const entry of memory.values()) {
    if (inFlight.has(entry.key)) continue
    if (saturated && entry.nextAttemptAt <= now) continue
    next = Math.min(next, entry.nextAttemptAt)
  }
  if (!Number.isFinite(next)) return
  timer = setTimeout(() => {
    timer = null
    pump()
  }, Math.max(0, next - Date.now()))
}

/** Starts every due item (up to OUTBOX_MAX_PARALLEL requests at once) and schedules the next retry. */
function pump(): void {
  const scope = currentScope ?? syncScope()
  if (isOffline() || suspended) {
    // Nothing can be delivered: tell whoever waits for a first attempt that the item is queued.
    for (const key of Array.from(firstAttemptWaiters.keys())) {
      if (!inFlight.has(key)) resolveWaiters(firstAttemptWaiters, key, { status: 'queued' })
    }
    scheduleTimer()
    return
  }
  const now = Date.now()
  for (const entry of orderedEntries()) {
    if (inFlight.size >= OUTBOX_MAX_PARALLEL) break
    if (inFlight.has(entry.key) || entry.nextAttemptAt > now) continue
    void attempt(scope, entry, false)
  }
  scheduleTimer()
}

/** Makes the matching items due now (a `Retry-After` still applies) and delivers them. */
function forceDue(experimentId?: string): void {
  const now = Date.now()
  for (const entry of memory.values()) {
    if (experimentId && entry.experimentId !== experimentId) continue
    entry.nextAttemptAt = Math.max(now, entry.notBefore)
  }
}

/**
 * Sends pending items with `keepalive` so they survive the page. Only due
 * items go (the back-off of a failing item still applies). When the page is
 * being unloaded (`unloading`) the requests already in flight are sent again
 * too — they are cancelled with the page, and the server dedupes a copy that
 * did arrive; when it is only hidden the parallel cap applies. Items that do
 * not fit the keepalive budget stay stored for the next page load.
 */
function flushWithKeepalive(unloading: boolean): void {
  if (isOffline() || suspended || currentScope === null) return
  const scope = currentScope
  const now = Date.now()
  for (const entry of orderedEntries()) {
    const running = inFlight.has(entry.key)
    if (running && !unloading) continue
    // Already sent with keepalive (at `hidden`), same body: that request survives the unload.
    if (running && keepaliveInFlight.get(entry.key) === (entry.revision ?? 0)) continue
    if (!running && entry.nextAttemptAt > now) continue
    if (!unloading && inFlight.size >= OUTBOX_MAX_PARALLEL) break
    const cost = entry.bytes + KEEPALIVE_OVERHEAD_BYTES
    if (cost > keepaliveBudget) continue
    keepaliveBudget -= cost
    if (running) {
      keepaliveInFlight.set(entry.key, entry.revision ?? 0)
      void sendEntry(entry, { keepalive: true }).catch(() => {
        /* The copy in flight (or the next page load) delivers it. */
      })
    } else {
      void attempt(scope, entry, true)
    }
  }
}

function onPageHidden(unloading: boolean): void {
  if (!pageHiding) keepaliveBudget = KEEPALIVE_BUDGET_BYTES
  pageHiding = true
  flushWithKeepalive(unloading)
}

function onPageShown(): void {
  pageHiding = false
  keepaliveBudget = KEEPALIVE_BUDGET_BYTES
}

function installLifecycle(): void {
  if (lifecycleInstalled || typeof window === 'undefined') return
  lifecycleInstalled = true
  window.addEventListener('online', () => {
    // The network is back: retry now — unless delivery is suspended (no confirmed account).
    if (suspended) {
      emit()
      return
    }
    syncScope()
    forceDue()
    pump()
  })
  window.addEventListener('offline', () => emit())
  // Capture phase: this runs before the page's own `pagehide` / `visibilitychange`
  // listeners (e.g. the watch tracker recording the final watch_time), so what
  // they queue is sent with keepalive (see enqueueOutbox).
  window.addEventListener('pagehide', () => onPageHidden(true), { capture: true })
  window.addEventListener('pageshow', () => {
    onPageShown()
    // Back from the back/forward cache: deliver what is due.
    if (!suspended) pumpDue()
  }, { capture: true })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      onPageHidden(false)
      // The tab may be closed from here: keep the token valid for the keepalive reports to come (R1).
      refreshSessionIfExpiring()
    } else {
      onPageShown()
      if (!suspended) pumpDue()
    }
  }, { capture: true })
}

/** Delivers the due items (stored ones included) without overriding their back-off. */
function pumpDue(): void {
  syncScope()
  pump()
}

/* ---------- public API ---------- */

export interface EnqueueInput {
  kind: OutboxKind
  experimentId: string
  participantId: string
  /** Idempotency id: the interactionId, or the participant id for the (single) questionnaire. */
  id: string
  body: InteractionOutboxBody | QuestionnaireOutboxBody
  /** Replace a pending item with this key (a questionnaire resubmitted after review) instead of keeping it. */
  replace?: boolean
  /**
   * A cumulative report (`watch_time` of one viewing, same id): it replaces a
   * pending item of the same key only when `supersedes(pending body)` is true
   * (it is larger); an item in flight is then followed by this body.
   */
  supersedes?: (pending: InteractionOutboxBody | QuestionnaireOutboxBody) => boolean
}

export function outboxKey(kind: OutboxKind, experimentId: string, id: string): string {
  return `${kind}:${experimentId}:${id}`
}

/**
 * Stores one item and starts delivering it. Resolves with the outcome of its
 * first attempt (`queued` right away while offline); the item keeps being
 * retried after that. Enqueueing a key that is still pending keeps the stored
 * item (same idempotency id) and only makes it due now.
 */
export function enqueueOutbox(input: EnqueueInput): Promise<OutboxOutcome> {
  installLifecycle()
  if (activeAccountStorageScope() === ANONYMOUS_SCOPE) {
    // Nobody is signed in on this device (explicit logout): the item belongs to
    // no account, so it is neither stored for the next user nor sent.
    return Promise.resolve({ status: 'rejected', error: new ApiError(401, 'UNAUTHENTICATED', 'Sign in again to take part in the study.') })
  }
  const scope = syncScope(false)
  const key = outboxKey(input.kind, input.experimentId, input.id)
  const promise = new Promise<OutboxOutcome>((resolve) => addWaiter(firstAttemptWaiters, key, resolve))
  const now = Date.now()
  const existing = input.replace && !inFlight.has(key) ? undefined : memory.get(key)
  let entry: OutboxEntry
  let replacedInFlight = false
  if (existing) {
    if (input.supersedes?.(existing.body)) {
      existing.body = input.body
      existing.bytes = utf8Length(JSON.stringify(input.body))
      existing.revision = (existing.revision ?? 0) + 1
      replacedInFlight = inFlight.has(key)
      persist(scope, existing)
      emit()
    }
    existing.nextAttemptAt = Math.max(now, existing.notBefore)
    entry = existing
  } else {
    entry = {
      v: 1,
      key,
      kind: input.kind,
      experimentId: input.experimentId,
      participantId: input.participantId,
      body: input.body,
      bytes: utf8Length(JSON.stringify(input.body)),
      attempts: 0,
      nextAttemptAt: now,
      notBefore: 0,
      queuedAt: now,
    }
    memory.set(key, entry)
    persist(scope, entry)
    emit()
  }
  // The page is going away (tab hidden or closed): a normal request would be
  // cancelled with it, so this item goes out with keepalive right now.
  if (pageHiding && !suspended && !isOffline()) {
    const cost = entry.bytes + KEEPALIVE_OVERHEAD_BYTES
    if (!inFlight.has(key) && cost <= keepaliveBudget) {
      keepaliveBudget -= cost
      void attempt(scope, entry, true)
      return promise
    }
    if (replacedInFlight && cost <= keepaliveBudget) {
      // The larger report cannot wait for the older request to settle: the page is going away.
      keepaliveBudget -= cost
      keepaliveInFlight.set(key, entry.revision ?? 0)
      void sendEntry(entry, { keepalive: true }).catch(() => {
        /* The item stays queued: the request in flight is followed by this body. */
      })
    }
  }
  pump()
  return promise
}

/** Resolves when the item is delivered or dropped, or with `queued` after `timeoutMs`. */
export function whenOutboxSettled(key: string, timeoutMs: number): Promise<OutboxOutcome> {
  if (!memory.has(key)) return Promise.resolve({ status: 'sent', response: undefined })
  return new Promise<OutboxOutcome>((resolve) => {
    let done = false
    const finish = (outcome: OutboxOutcome) => {
      if (done) return
      done = true
      clearTimeout(timeout)
      resolve(outcome)
    }
    const timeout = setTimeout(() => finish({ status: 'queued' }), timeoutMs)
    addWaiter(settleWaiters, key, finish)
  })
}

/**
 * Sign-in, or the network came back: loads the items stored for the signed-in
 * account (earlier pages, other tabs, a session that ended) and delivers them
 * now (a `Retry-After` still applies).
 */
export function resumeParticipantOutbox(): void {
  installLifecycle()
  suspended = false
  syncScope()
  forceDue()
  pump()
}

/**
 * The session ended without an explicit logout (expired or revoked, logout
 * in another tab) or the account of this tab is being re-checked: stop
 * delivering (a request would fail, or go out under another account's
 * session) but keep every stored item. `resumeParticipantOutbox` restarts.
 */
export function suspendParticipantOutbox(): void {
  resetMemory()
  suspended = true
  emit()
}

function statusOf(experimentId: string | undefined): OutboxStatus {
  let pending = 0
  let unstoredCount = 0
  for (const entry of memory.values()) {
    if (experimentId && entry.experimentId !== experimentId) continue
    pending += 1
    if (unstored.has(entry.key)) unstoredCount += 1
  }
  let dropped = 0
  if (experimentId) {
    dropped = droppedByExperiment.get(experimentId) ?? (currentScope ? readDropped(currentScope, experimentId) : 0)
  } else {
    for (const count of droppedByExperiment.values()) dropped += count
  }
  return { pending, unstored: unstoredCount, dropped, offline: isOffline() }
}

/** The browser reports no network: nothing can be delivered until it comes back. */
export function outboxOffline(): boolean {
  return isOffline()
}

/**
 * Delivers every pending item of the experiment (all items without one) now
 * and waits until none is left, or `timeoutMs`. Items stay queued after a
 * timeout and keep being retried. While the browser is offline it answers at
 * once (nothing can be delivered before the `online` event resumes the queue).
 */
export function drainOutbox(options: { experimentId?: string; timeoutMs: number }): Promise<DrainResult> {
  installLifecycle()
  syncScope()
  forceDue(options.experimentId)
  pump()
  if (isOffline() || suspended) {
    const status = statusOf(options.experimentId)
    return Promise.resolve({ ...status, drained: status.pending === 0 })
  }
  return new Promise<DrainResult>((resolve) => {
    let timedOut = false
    let timeout: ReturnType<typeof setTimeout> | null = null
    const check = () => {
      const status = statusOf(options.experimentId)
      if (status.pending > 0 && !timedOut) return
      listeners.delete(check)
      if (timeout !== null) clearTimeout(timeout)
      resolve({ ...status, drained: status.pending === 0 })
    }
    timeout = setTimeout(() => {
      timedOut = true
      check()
    }, options.timeoutMs)
    listeners.add(check)
    check()
  })
}

/** Pending/dropped counts of one experiment (all experiments without an id). */
export function outboxStatus(experimentId?: string): OutboxStatus {
  if (currentScope === null) syncScope()
  return statusOf(experimentId)
}

/** A pending questionnaire of this participant (a reload before it reached the server). */
export function pendingQuestionnaire(experimentId: string, participantId: string): QuestionnaireOutboxBody | null {
  if (currentScope === null || currentScope !== activeAccountStorageScope()) syncScope()
  const entry = memory.get(outboxKey('questionnaire', experimentId, participantId))
  return entry ? entry.body as QuestionnaireOutboxBody : null
}

const snapshots = new Map<string, { version: number; status: OutboxStatus }>()

/** useSyncExternalStore glue: a stable snapshot per experiment until the queue changes. */
export function outboxSnapshot(experimentId: string): OutboxStatus {
  const cached = snapshots.get(experimentId)
  const offline = isOffline()
  if (cached && cached.version === version && cached.status.offline === offline) return cached.status
  const status = outboxStatus(experimentId)
  snapshots.set(experimentId, { version, status })
  return status
}

export function subscribeOutbox(listener: () => void): () => void {
  installLifecycle()
  listeners.add(listener)
  const onNetwork = () => listener()
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onNetwork)
    window.addEventListener('offline', onNetwork)
  }
  return () => {
    listeners.delete(listener)
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onNetwork)
      window.removeEventListener('offline', onNetwork)
    }
  }
}

function resetMemory(): void {
  for (const controller of inFlight.values()) controller.abort()
  inFlight.clear()
  keepaliveInFlight.clear()
  memory.clear()
  unstored.clear()
  droppedByExperiment.clear()
  snapshots.clear()
  for (const key of Array.from(firstAttemptWaiters.keys())) resolveWaiters(firstAttemptWaiters, key, { status: 'queued' })
  for (const key of Array.from(settleWaiters.keys())) resolveWaiters(settleWaiters, key, { status: 'queued' })
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
  currentScope = null
}

/**
 * Logout / account switch: forgets the queue of this tab (the storage keys are
 * removed by the research storage purge, which may keep the account's own
 * items). In-flight requests are aborted; delivery stays stopped until an
 * account signs in (`resumeParticipantOutbox`).
 */
export function resetParticipantOutbox(): void {
  resetMemory()
  suspended = false
  pageHiding = false
  keepaliveBudget = KEEPALIVE_BUDGET_BYTES
  emit()
}

/* ---------- storage ownership (AuthContext) ---------- */

function outboxScopeOfKey(storageKey: string): string | null {
  const prefix = [OUTBOX_STORAGE_PREFIX, DROPPED_STORAGE_PREFIX, REVIEW_STORAGE_PREFIX].find((candidate) => storageKey.startsWith(candidate))
  if (!prefix) return null
  const rest = storageKey.slice(prefix.length)
  const end = rest.indexOf('::')
  if (end < 0) return null
  try {
    return decodeURIComponent(rest.slice(0, end))
  } catch {
    return null
  }
}

/** True for a storage key of the outbox (its items, dropped counters, answers to review) that belongs to `scope`. */
export function isOutboxStorageKeyOf(storageKey: string, scope: string): boolean {
  return outboxScopeOfKey(storageKey) === scope
}

/** False when this pending item could not be stored on the device (it lives in this tab only). */
export function isOutboxItemStored(key: string): boolean {
  return !unstored.has(key)
}

/** Number of items (and answers to review) stored for an account (all accounts without one). */
export function storedOutboxItemCount(scope?: string): number {
  let count = 0
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const storageKey = localStorage.key(index)
      if (!storageKey?.startsWith(OUTBOX_STORAGE_PREFIX) && !storageKey?.startsWith(REVIEW_STORAGE_PREFIX)) continue
      if (scope === undefined || outboxScopeOfKey(storageKey) === scope) count += 1
    }
  } catch {
    /* Storage unavailable: nothing stored. */
  }
  return count
}

/** Questionnaire answers kept for review (409 QUESTIONNAIRE_CHANGED) of an account. */
export function storedReviewCount(scope: string): number {
  let count = 0
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const storageKey = localStorage.key(index)
      if (storageKey?.startsWith(REVIEW_STORAGE_PREFIX) && outboxScopeOfKey(storageKey) === scope) count += 1
    }
  } catch {
    /* Storage unavailable: nothing stored. */
  }
  return count
}

/** Removes the stored items of every account but `scope` (leftovers of a session that ended here without a logout). */
export function purgeForeignOutboxItems(scope: string): void {
  for (const storage of [safeStorage('localStorage'), safeStorage('sessionStorage')]) {
    if (!storage) continue
    try {
      const doomed: string[] = []
      for (let index = 0; index < storage.length; index += 1) {
        const storageKey = storage.key(index)
        if (!storageKey) continue
        const owner = outboxScopeOfKey(storageKey)
        if (owner !== null && owner !== scope) doomed.push(storageKey)
      }
      for (const storageKey of doomed) storage.removeItem(storageKey)
    } catch {
      /* Storage unavailable. */
    }
  }
}

function safeStorage(name: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window[name]
  } catch {
    return undefined
  }
}
