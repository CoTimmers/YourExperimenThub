// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import { enqueueOutbox, outboxStatus, resetParticipantOutbox, resumeParticipantOutbox, type InteractionOutboxBody } from './experiments/outbox'
import { recordExperimentInteraction, watchTimeInteractionId } from './experiments/participant'

vi.mock('../api/endpoints', () => ({
  appendResearchExperimentInteraction: vi.fn(),
  submitResearchExperimentQuestionnaire: vi.fn(),
}))

const append = vi.mocked(endpoints.appendResearchExperimentInteraction)
const ACK = { saved: true, interactionId: 'x', createdAt: 'now', completedVideoCount: 1, skippedVideoCount: 0, videoPhaseComplete: false }
const experiment = { id: 'exp-1' }
const participant = { participantId: 'p-1', algorithmId: 'popularity' }
let online = true

function report(watchTimeMs: number, viewId = 'view-a', checkpoint = 'hidden') {
  return recordExperimentInteraction(experiment, participant, {
    videoId: 'v-1',
    eventType: 'watch_time',
    watchTimeMs,
    metadata: { watchViewId: viewId, watchCheckpoint: checkpoint },
  })
}

function sent(): Array<{ id: string; watchTimeMs: string; keepalive: boolean }> {
  return append.mock.calls.map((call) => ({ id: call[1].interaction.interactionId, watchTimeMs: call[1].interaction.watchTimeMs, keepalive: call[2]?.keepalive === true }))
}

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
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  resetParticipantOutbox()
})

describe('watch_time: one row per viewing (REVIEW-3B N3, FIX-2A handoff §1)', () => {
  it('sends every cumulative report of one viewing under the same deterministic interactionId', async () => {
    append.mockResolvedValue(ACK)
    await report(1_500, 'view-a', 'threshold')
    await report(60_000, 'view-a', 'hidden')
    await report(120_000, 'view-a', 'final')
    await report(2_000, 'view-b', 'final')
    const calls = sent()
    expect(calls.map((call) => call.watchTimeMs)).toEqual(['1500', '60000', '120000', '2000'])
    const id = watchTimeInteractionId('p-1', { watchViewId: 'view-a' })
    expect(id).toMatch(/^watch-[0-9a-f]{32}$/)
    expect(calls.slice(0, 3).map((call) => call.id)).toEqual([id, id, id])
    // Another viewing is another row; another participant's same view id too.
    expect(calls[3]!.id).not.toBe(id)
    expect(watchTimeInteractionId('p-2', { watchViewId: 'view-a' })).not.toBe(id)
  })

  it('a report made while the earlier one of the viewing is in flight is sent after it, never deduped away', async () => {
    let answerFirst: (value: typeof ACK) => void = () => undefined
    append.mockImplementationOnce(() => new Promise((resolve) => {
      answerFirst = resolve
    }))
    append.mockResolvedValue(ACK)
    void report(1_500, 'view-a', 'threshold')
    await vi.waitFor(() => expect(append).toHaveBeenCalledTimes(1))
    void report(60_000, 'view-a', 'hidden')
    // Still one request: the larger report waits for the one in flight.
    expect(append).toHaveBeenCalledTimes(1)
    answerFirst(ACK)
    await vi.waitFor(() => expect(append).toHaveBeenCalledTimes(2))
    expect(sent().map((call) => call.watchTimeMs)).toEqual(['1500', '60000'])
    await vi.waitFor(() => expect(outboxStatus('exp-1').pending).toBe(0))
  })

  it('a queued report is replaced by a larger one (monotonic), never by a smaller one', async () => {
    online = false
    await report(60_000)
    await report(90_000)
    await report(30_000)
    expect(outboxStatus('exp-1').pending).toBe(1)
    online = true
    append.mockResolvedValue(ACK)
    resumeParticipantOutbox()
    await vi.waitFor(() => expect(outboxStatus('exp-1').pending).toBe(0))
    expect(sent().map((call) => call.watchTimeMs)).toEqual(['90000'])
  })

  it('treats 409 INTERACTION_CONFLICT as permanent: dropped and counted, never retried', async () => {
    append.mockRejectedValue(new ApiError(409, 'INTERACTION_CONFLICT', 'This interaction id is stored with other content.'))
    const result = await report(5_000)
    expect(result.syncState).toBe('failed')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(append).toHaveBeenCalledTimes(1)
    expect(outboxStatus('exp-1')).toMatchObject({ pending: 0, dropped: 1 })
  })

  it('an item already sent with keepalive at `hidden` is not sent again at unload (keepalive budget spent once)', async () => {
    append.mockImplementation(() => new Promise(() => undefined))
    resumeParticipantOutbox()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    const body: InteractionOutboxBody = {
      user: { experimentId: 'exp-1', userId: 'p-1' },
      interaction: { interactionId: 'late' } as InteractionOutboxBody['interaction'],
    }
    void enqueueOutbox({ kind: 'interaction', experimentId: 'exp-1', participantId: 'p-1', id: 'late', body })
    expect(sent()).toEqual([expect.objectContaining({ id: 'late', keepalive: true })])
    window.dispatchEvent(new Event('pagehide'))
    expect(sent()).toHaveLength(1)
    window.dispatchEvent(new Event('pageshow'))
  })
})
