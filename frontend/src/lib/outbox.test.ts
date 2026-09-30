// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type RequestOptions } from '../api/client'
import * as endpoints from '../api/endpoints'
import {
  KEEPALIVE_BUDGET_BYTES,
  OUTBOX_MAX_PARALLEL,
  OUTBOX_REQUEST_TIMEOUT_MS,
  drainOutbox,
  enqueueOutbox,
  outboxRetryDelayMs,
  outboxStatus,
  purgeForeignOutboxItems,
  questionnaireToReview,
  resetParticipantOutbox,
  resumeParticipantOutbox,
  storedOutboxItemCount,
  suspendParticipantOutbox,
  type InteractionOutboxBody,
} from './experiments/outbox'
import type { ParticipantInteractionRow } from './experiments/types'

vi.mock('../api/endpoints', () => ({
  appendResearchExperimentInteraction: vi.fn(),
  submitResearchExperimentQuestionnaire: vi.fn(),
}))

const append = vi.mocked(endpoints.appendResearchExperimentInteraction)
const submit = vi.mocked(endpoints.submitResearchExperimentQuestionnaire)
const ACK = { saved: true, interactionId: 'x', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false }

function body(interactionId: string, textFeedback = ''): InteractionOutboxBody {
  const interaction: ParticipantInteractionRow = {
    experimentId: 'exp-1', interactionId, userId: 'p-1', videoId: 'v-1', eventType: 'rating', rating: '4', liked: '', watchTimeMs: '',
    algorithmId: 'popularity', rank: '1', recommendationSetId: '', recommendedVideoIds: '', recommendationLatencyMs: '', textFeedback,
    source: 'runtime', metadata: '',
  }
  return { user: { experimentId: 'exp-1', userId: 'p-1' }, interaction }
}

function enqueue(interactionId: string, textFeedback = '') {
  return enqueueOutbox({ kind: 'interaction', experimentId: 'exp-1', participantId: 'p-1', id: interactionId, body: body(interactionId, textFeedback) })
}

function sentIds(): string[] {
  return append.mock.calls.map((call) => call[1].interaction.interactionId)
}

function optionsOf(interactionId: string): Array<RequestOptions | undefined> {
  return append.mock.calls.filter((call) => call[1].interaction.interactionId === interactionId).map((call) => call[2])
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

let online = true

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('yeh.activeAccountId', 'participant-1')
  online = true
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
  resetParticipantOutbox()
})

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  resetParticipantOutbox()
})

describe('participant outbox: delivery rules', () => {
  it('never blocks the queue on a slow item (no head-of-line blocking)', async () => {
    append.mockImplementation((_id, payload) => (
      payload.interaction.interactionId === 'slow'
        ? new Promise(() => undefined)
        : Promise.resolve(ACK)
    ))
    const slow = enqueue('slow')
    await expect(enqueue('fast')).resolves.toMatchObject({ status: 'sent' })
    expect(sentIds()).toEqual(['slow', 'fast'])
    expect(outboxStatus('exp-1').pending).toBe(1)
    void slow
  })

  it('keeps delivering the others while one item keeps failing, and retries it with back-off', async () => {
    vi.useFakeTimers()
    append.mockImplementation((_id, payload) => (
      payload.interaction.interactionId === 'broken'
        ? Promise.reject(new ApiError(503, 'UNAVAILABLE', 'down'))
        : Promise.resolve(ACK)
    ))
    await expect(enqueue('broken')).resolves.toEqual({ status: 'queued' })
    await expect(enqueue('next')).resolves.toMatchObject({ status: 'sent' })
    expect(outboxStatus('exp-1').pending).toBe(1)
    expect(sentIds().filter((id) => id === 'broken')).toHaveLength(1)
    // Back-off: the second attempt waits 0.5–1 s, not a busy loop.
    await vi.advanceTimersByTimeAsync(400)
    expect(sentIds().filter((id) => id === 'broken')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(700)
    expect(sentIds().filter((id) => id === 'broken')).toHaveLength(2)
  })

  it('aborts a request after the timeout and keeps the item for a retry', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    append.mockImplementation((_id, _payload, options) => {
      signal = options?.signal
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new ApiError(0, 'ABORTED', 'Request aborted')))
      })
    })
    const first = enqueue('hanging')
    await vi.advanceTimersByTimeAsync(OUTBOX_REQUEST_TIMEOUT_MS - 1)
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal?.aborted).toBe(true)
    await expect(first).resolves.toEqual({ status: 'queued' })
    expect(outboxStatus('exp-1').pending).toBe(1)
  })

  it('honours Retry-After on 429 before the next attempt', async () => {
    vi.useFakeTimers()
    append.mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'slow down', 30)).mockResolvedValue(ACK)
    await expect(enqueue('limited')).resolves.toEqual({ status: 'queued' })
    await vi.advanceTimersByTimeAsync(29_000)
    expect(append).toHaveBeenCalledTimes(1)
    // Even a forced drain does not go before the server's Retry-After.
    void drainOutbox({ timeoutMs: 100 })
    await vi.advanceTimersByTimeAsync(10)
    expect(append).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(append).toHaveBeenCalledTimes(2)
    expect(outboxStatus('exp-1').pending).toBe(0)
  })

  it('computes exponential back-off with jitter, capped, never below Retry-After', () => {
    expect(outboxRetryDelayMs(1, undefined, () => 0)).toBe(500)
    expect(outboxRetryDelayMs(1, undefined, () => 1)).toBe(1_000)
    expect(outboxRetryDelayMs(4, undefined, () => 1)).toBe(8_000)
    expect(outboxRetryDelayMs(30, undefined, () => 1)).toBe(60_000)
    expect(outboxRetryDelayMs(1, 12, () => 0)).toBe(12_000)
  })

  it('drops a permanent 4xx (counted) but retries 401, 408 and 429', async () => {
    append.mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'no'))
    await expect(enqueue('forbidden')).resolves.toMatchObject({ status: 'rejected' })
    for (const status of [401, 408, 429]) {
      append.mockRejectedValueOnce(new ApiError(status, 'X', 'retry me'))
      await expect(enqueue(`retry-${status}`)).resolves.toEqual({ status: 'queued' })
    }
    expect(outboxStatus('exp-1')).toMatchObject({ pending: 3, dropped: 1 })
  })

  it('is idempotent: enqueueing the same id twice keeps one item', async () => {
    online = false
    await enqueue('same')
    await enqueue('same')
    expect(outboxStatus('exp-1').pending).toBe(1)
    expect(Object.keys(localStorage).filter((key) => key.startsWith('yeh.research.outbox.'))).toHaveLength(1)
  })
})

describe('participant outbox: offline, startup and page lifecycle', () => {
  it('queues without a request while offline and delivers when the browser is back online', async () => {
    append.mockResolvedValue(ACK)
    online = false
    await expect(enqueue('offline-1')).resolves.toEqual({ status: 'queued' })
    expect(append).not.toHaveBeenCalled()
    expect(outboxStatus('exp-1')).toMatchObject({ pending: 1, offline: true })
    online = true
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(outboxStatus('exp-1').pending).toBe(0))
    expect(sentIds()).toEqual(['offline-1'])
  })

  it('resumes the items a previous page load left in storage', async () => {
    online = false
    await enqueue('from-last-visit')
    // A new page load: the in-memory queue is gone, the stored item is not.
    resetParticipantOutbox()
    online = true
    append.mockResolvedValue(ACK)
    resumeParticipantOutbox()
    await vi.waitFor(() => expect(sentIds()).toEqual(['from-last-visit']))
    await vi.waitFor(() => expect(outboxStatus('exp-1').pending).toBe(0))
  })

  it("never resumes another account's items", async () => {
    online = false
    await enqueue('someone-else')
    resetParticipantOutbox()
    localStorage.setItem('yeh.activeAccountId', 'participant-2')
    online = true
    resumeParticipantOutbox()
    await drainOutbox({ timeoutMs: 20 })
    expect(append).not.toHaveBeenCalled()
  })

  it('sends an item queued while the tab is hidden with keepalive at once', async () => {
    append.mockResolvedValue(ACK)
    setVisibility('hidden')
    await expect(enqueue('while-hidden')).resolves.toMatchObject({ status: 'sent' })
    expect(optionsOf('while-hidden')).toEqual([expect.objectContaining({ keepalive: true })])
    setVisibility('visible')
    await enqueue('visible-again')
    expect(optionsOf('visible-again')).toEqual([expect.objectContaining({ keepalive: false })])
  })

  it('hiding and showing the tab never bypasses the back-off of a failing item (REVIEW-3 risk 6)', async () => {
    vi.useFakeTimers()
    append.mockRejectedValue(new ApiError(503, 'UNAVAILABLE', 'down'))
    await expect(enqueue('failing')).resolves.toEqual({ status: 'queued' })
    for (let cycle = 0; cycle < 5; cycle += 1) {
      setVisibility('hidden')
      setVisibility('visible')
      window.dispatchEvent(new Event('pageshow'))
    }
    await vi.advanceTimersByTimeAsync(0)
    // Only the first attempt: the retry waits for its back-off (0.5–1 s).
    expect(optionsOf('failing')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(optionsOf('failing')).toHaveLength(2)
  })

  it('does not spin on 0 ms timers while the parallel cap is reached (REVIEW-3 C2)', async () => {
    append.mockImplementation(() => new Promise(() => undefined))
    for (let index = 0; index < 10; index += 1) void enqueue(`item-${index}`)
    const timers = vi.spyOn(globalThis, 'setTimeout')
    await new Promise((resolve) => setTimeout(resolve, 200))
    const zeroDelay = timers.mock.calls.filter((call) => call[1] === 0).length
    expect(append).toHaveBeenCalledTimes(OUTBOX_MAX_PARALLEL)
    expect(zeroDelay).toBeLessThan(3)
  })

  it('sends what a later pagehide listener queues (the final watch_time) with keepalive (REVIEW-3 C3)', async () => {
    append.mockImplementation(() => new Promise(() => undefined))
    // The outbox lifecycle is installed first (at sign-in), the watch tracker's listener later.
    resumeParticipantOutbox()
    const lateListener = () => void enqueue('final-watch-time')
    window.addEventListener('pagehide', lateListener)
    try {
      window.dispatchEvent(new Event('pagehide'))
    } finally {
      window.removeEventListener('pagehide', lateListener)
      window.dispatchEvent(new Event('pageshow'))
    }
    expect(optionsOf('final-watch-time')).toEqual([expect.objectContaining({ keepalive: true })])
  })

  it('on pagehide re-sends in-flight items with keepalive within the 64 KiB budget; a larger item stays stored', async () => {
    append.mockImplementation(() => new Promise(() => undefined))
    void enqueue('in-flight')
    void enqueue('huge', 'x'.repeat(KEEPALIVE_BUDGET_BYTES))
    append.mockClear()
    window.dispatchEvent(new Event('pagehide'))
    expect(optionsOf('in-flight')).toEqual([expect.objectContaining({ keepalive: true })])
    expect(optionsOf('huge')).toEqual([])
    expect(Object.keys(localStorage).some((key) => key.includes('huge'))).toBe(true)
  })

  it('suspends without deleting (session ended) and resumes for the same account', async () => {
    online = false
    await enqueue('kept')
    online = true
    append.mockResolvedValue(ACK)
    suspendParticipantOutbox()
    await expect(enqueue('after-end')).resolves.toEqual({ status: 'queued' })
    await drainOutbox({ timeoutMs: 20 })
    expect(append).not.toHaveBeenCalled()
    expect(storedOutboxItemCount('participant-1')).toBe(2)
    resumeParticipantOutbox()
    await vi.waitFor(() => expect(outboxStatus('exp-1').pending).toBe(0))
    expect(sentIds().sort()).toEqual(['after-end', 'kept'])
  })

  it('refuses an item when no account is signed in on this device (never stored for the next user)', async () => {
    localStorage.removeItem('yeh.activeAccountId')
    await expect(enqueue('nobody')).resolves.toMatchObject({ status: 'rejected' })
    expect(storedOutboxItemCount()).toBe(0)
    expect(append).not.toHaveBeenCalled()
  })

  it('reports items the browser refused to store (quota, disabled storage) instead of claiming they are saved', async () => {
    online = false
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    await enqueue('memory-only')
    setItem.mockRestore()
    expect(outboxStatus('exp-1')).toMatchObject({ pending: 1, unstored: 1 })
  })

  it('keeps questionnaire answers refused because the questions changed for review, not as a silent drop', async () => {
    submit.mockRejectedValueOnce(new ApiError(409, 'QUESTIONNAIRE_CHANGED', 'The questions changed'))
    const outcome = await enqueueOutbox({
      kind: 'questionnaire', experimentId: 'exp-1', participantId: 'p-1', id: 'p-1',
      body: { user: { experimentId: 'exp-1', userId: 'p-1' }, submissionId: 'sub-1', responses: [{ questionId: 'q1', answerText: '', answerValue: 4 }] },
    })
    expect(outcome).toMatchObject({ status: 'rejected' })
    expect(outboxStatus('exp-1')).toMatchObject({ pending: 0, dropped: 0 })
    expect(questionnaireToReview('exp-1', 'p-1')).toMatchObject({ submissionId: 'sub-1', responses: [{ questionId: 'q1', answerValue: 4 }] })
  })

  it("purges the stored items of every other account (and of nobody) when an account signs in", async () => {
    online = false
    await enqueue('mine')
    localStorage.setItem('yeh.research.outbox.anonymous::interaction%3Aexp-1%3Ax', '{}')
    localStorage.setItem('yeh.research.outbox.participant-2::interaction%3Aexp-1%3Ay', '{}')
    purgeForeignOutboxItems('participant-1')
    expect(storedOutboxItemCount()).toBe(1)
    expect(storedOutboxItemCount('participant-1')).toBe(1)
  })

  it('drains before a deadline and reports what is still pending', async () => {
    append.mockResolvedValue(ACK)
    online = false
    await enqueue('a')
    await enqueue('b')
    online = true
    await expect(drainOutbox({ experimentId: 'exp-1', timeoutMs: 1_000 })).resolves.toMatchObject({ drained: true, pending: 0 })

    append.mockRejectedValue(new TypeError('Failed to fetch'))
    await enqueue('c')
    await expect(drainOutbox({ experimentId: 'exp-1', timeoutMs: 50 })).resolves.toMatchObject({ drained: false, pending: 1 })
  })
})
