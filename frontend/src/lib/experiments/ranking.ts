import { rankResearchExperiment, type ResearchRankRequest, type ResearchRankResult } from '../../api/endpoints.ts'
import { ApiError } from '../../api/client.ts'
import { RANKING_LIMITS, RESEARCH_ERROR_CODES, RANKING_NO_CANDIDATES_WARNING } from '../experimentContract.ts'
import { flushParticipantOutbox } from './participant.ts'

/**
 * Participant ranking (contract C13). By default the server chooses the
 * candidates — every playable study video the participant has not completed —
 * so the client omits `candidateIds` unless the UI really restricts the set.
 * The answer's `slateId` identifies the recorded ranking event; impressions
 * send it as their `recommendationSetId` so events and impressions join.
 */

export interface StudySlateRequest {
  /** The server-assigned participant id; omitted for an owner preview. */
  participantId?: string
  /** Required for a preview (any configured arm); otherwise the server uses the bound arm. */
  algorithmId?: string
  preview: boolean
  candidateIds?: string[]
  sourceVideoId?: string
  limit: number
}

export interface StudySlate {
  /** Server slate id, or `''` when the request failed and the local order is shown. */
  slateId: string
  videoIds: string[]
  scores: Record<string, number>
  /** The server served the dataset order (Python unavailable, busy, …) or nothing was left to rank. */
  fallback: boolean
  /** Nothing eligible was left for this participant (`reason: no_candidates`). */
  noCandidates: boolean
  /** Generic, participant-safe warnings (never researcher error text). */
  warnings: string[]
  /** The request itself failed (network, 4xx/5xx after retries): `videoIds` is the caller's local order. */
  requestFailed: boolean
}

/** The server's "nothing left to rank" warning (contract constant, drift-tested). */
export const NO_CANDIDATES_WARNING: string = RANKING_NO_CANDIDATES_WARNING

/** Most retries of a 429 RATE_LIMITED before giving up (the per-minute budget may need up to a minute). */
export const RANK_RATE_LIMIT_RETRIES = 3
/** Upper bound of one wait, whatever Retry-After says. */
export const RANK_RETRY_MAX_WAIT_MS = 30_000
/** Retries of a transient failure (network error, timeout, 408, 5xx) before the caller shows a retry state. */
export const RANK_TRANSIENT_RETRIES = 2
/** One ranking request is abandoned after this long (the server runs the Python pipeline with its own limits). */
export const RANK_REQUEST_TIMEOUT_MS = 60_000
/** How long a participant ranking waits for pending events to reach the server first. */
export const RANK_OUTBOX_WAIT_MS = 4_000

function clampLimit(limit: number): number {
  const value = Math.trunc(Number(limit))
  return Math.max(1, Math.min(RANKING_LIMITS.maxCandidates, Number.isFinite(value) ? value : 1))
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError(0, 'ABORTED', 'Request aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new ApiError(0, 'ABORTED', 'Request aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Delay before retrying a rate-limited ranking: the server's Retry-After (≥ 1 s), capped. */
export function rankRetryDelayMs(error: ApiError, attempt: number): number {
  const seconds = error.retryAfterSeconds ?? Math.min(8, 2 ** attempt)
  return Math.min(RANK_RETRY_MAX_WAIT_MS, Math.max(1, seconds) * 1_000)
}

export function isRankRateLimited(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 429 && error.code === RESEARCH_ERROR_CODES.rateLimited
}

/** A failure worth retrying: no answer (network, timeout) or a server-side error. Aborts are not. */
export function isTransientRankError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true
  if (error.code === 'ABORTED') return false
  return error.status === 0 || error.status === 408 || error.status >= 500
}

/** Delay before the n-th retry of a transient failure: 1 s, then 3 s (± 25 % jitter). */
export function transientRankDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = attempt === 0 ? 1_000 : 3_000
  return Math.round(base * (0.75 + random() * 0.5))
}

async function rankOnce(code: string, body: ResearchRankRequest, signal?: AbortSignal): Promise<ResearchRankResult> {
  const controller = new AbortController()
  const forward = () => controller.abort()
  if (signal?.aborted) controller.abort()
  signal?.addEventListener('abort', forward, { once: true })
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, RANK_REQUEST_TIMEOUT_MS)
  try {
    return await rankResearchExperiment(code, body, { signal: controller.signal })
  } catch (error) {
    if (timedOut) throw new ApiError(0, 'TIMEOUT', 'The ranking request timed out.')
    throw error
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', forward)
  }
}

/** The request body of one slate (strict schema: absent fields are left out by the endpoint helper). */
export function slateRequestBody(request: StudySlateRequest): ResearchRankRequest {
  const body: ResearchRankRequest = { limit: clampLimit(request.limit) }
  if (request.preview) {
    body.preview = true
    body.algorithmId = request.algorithmId
    if (request.participantId) body.participantId = request.participantId
  } else {
    body.participantId = request.participantId
    if (request.algorithmId) body.algorithmId = request.algorithmId
  }
  if (request.candidateIds) body.candidateIds = request.candidateIds.slice(0, RANKING_LIMITS.maxCandidateIds)
  if (request.sourceVideoId) body.sourceVideoId = request.sourceVideoId
  return body
}

function slateFromResult(result: ResearchRankResult): StudySlate {
  const items = Array.isArray(result?.items) ? result.items : []
  const seen = new Set<string>()
  const videoIds: string[] = []
  const scores: Record<string, number> = {}
  for (const item of items) {
    if (!item || typeof item.videoId !== 'string' || seen.has(item.videoId)) continue
    seen.add(item.videoId)
    videoIds.push(item.videoId)
    if (typeof item.score === 'number' && Number.isFinite(item.score)) scores[item.videoId] = item.score
  }
  const warnings = Array.isArray(result?.warnings) ? result.warnings.filter((warning): warning is string => typeof warning === 'string') : []
  return {
    slateId: typeof result?.slateId === 'string' ? result.slateId : '',
    videoIds,
    scores,
    fallback: result?.fallback === true,
    noCandidates: videoIds.length === 0 && warnings.includes(NO_CANDIDATES_WARNING),
    warnings,
    requestFailed: false,
  }
}

/**
 * One ranking call. Pending interactions are delivered first (bounded wait:
 * the server ranks with the participant's own history). A 429 RATE_LIMITED —
 * another ranking in flight for this participant, or the per-minute budget —
 * is retried after Retry-After; a transient failure (network, timeout, 5xx)
 * is retried twice; anything else propagates. Every request times out.
 */
export async function requestStudySlate(
  code: string,
  request: StudySlateRequest,
  options: { signal?: AbortSignal } = {},
): Promise<StudySlate> {
  if (!request.preview) await flushParticipantOutbox(RANK_OUTBOX_WAIT_MS)
  const body = slateRequestBody(request)
  let rateLimited = 0
  let transient = 0
  for (;;) {
    try {
      return slateFromResult(await rankOnce(code, body, options.signal))
    } catch (error) {
      if (options.signal?.aborted) throw new ApiError(0, 'ABORTED', 'Request aborted')
      if (isRankRateLimited(error) && rateLimited < RANK_RATE_LIMIT_RETRIES) {
        await wait(rankRetryDelayMs(error, rateLimited), options.signal)
        rateLimited += 1
        continue
      }
      if (!isRankRateLimited(error) && isTransientRankError(error) && transient < RANK_TRANSIENT_RETRIES) {
        await wait(transientRankDelayMs(transient), options.signal)
        transient += 1
        continue
      }
      throw error
    }
  }
}

/**
 * Owner preview only: the slate shown when the ranking request itself failed
 * (the caller's order, no server slate, clearly flagged). Participants never
 * get an unrecorded client-side order — they get a retry state instead.
 */
export function localFallbackSlate(localOrder: string[], limit: number, reason: string): StudySlate {
  return {
    slateId: '',
    videoIds: Array.from(new Set(localOrder)).slice(0, clampLimit(limit)),
    scores: {},
    fallback: true,
    noCandidates: false,
    warnings: [reason],
    requestFailed: true,
  }
}
