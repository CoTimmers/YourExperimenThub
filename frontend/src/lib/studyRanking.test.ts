// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import * as endpoints from '../api/endpoints'
import { NO_CANDIDATES_WARNING, localFallbackSlate, requestStudySlate } from './experiments'
import { RANK_REQUEST_TIMEOUT_MS, rankRetryDelayMs, slateRequestBody } from './experiments/ranking'

vi.mock('../api/endpoints', () => ({
  rankResearchExperiment: vi.fn(),
  appendResearchExperimentInteraction: vi.fn(),
  submitResearchExperimentQuestionnaire: vi.fn(),
}))

beforeEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
  localStorage.clear()
})

describe('slate requests (contract C13)', () => {
  it('lets the server choose the candidates unless the page restricts them', () => {
    expect(slateRequestBody({ participantId: 'p-1', preview: false, limit: 20 })).toEqual({ participantId: 'p-1', limit: 20 })
    expect(slateRequestBody({ participantId: 'p-1', preview: false, limit: 20, sourceVideoId: 'v-1', candidateIds: ['a', 'b'] }))
      .toEqual({ participantId: 'p-1', limit: 20, sourceVideoId: 'v-1', candidateIds: ['a', 'b'] })
    expect(slateRequestBody({ participantId: 'p-1', preview: false, limit: 9_999 }).limit).toBe(500)
    expect(slateRequestBody({ participantId: 'p-1', preview: false, limit: 0 }).limit).toBe(1)
  })

  it('asks for an owner preview with the picked arm and no participant', () => {
    expect(slateRequestBody({ preview: true, algorithmId: 'content-tags', limit: 5 })).toEqual({ preview: true, algorithmId: 'content-tags', limit: 5 })
  })

  it('returns the slate id, the ranked ids and the participant-safe warnings', async () => {
    vi.mocked(endpoints.rankResearchExperiment).mockResolvedValue({
      slateId: '6f1c1f5e-1b64-4d6c-9d44-1b2b3c4d5e6f',
      algorithmId: 'popularity',
      items: [{ videoId: 'b', score: 2 }, { videoId: 'a' }, { videoId: 'b', score: 1 }],
      fallback: false,
      warnings: ['Some requested videos are not available in this study and were skipped.'],
    })
    const slate = await requestStudySlate('CODE', { participantId: 'p-1', preview: false, limit: 3 })
    expect(slate).toEqual({
      slateId: '6f1c1f5e-1b64-4d6c-9d44-1b2b3c4d5e6f',
      videoIds: ['b', 'a'],
      scores: { b: 2 },
      fallback: false,
      noCandidates: false,
      warnings: ['Some requested videos are not available in this study and were skipped.'],
      requestFailed: false,
    })
    // Every ranking request carries an abort signal (its timeout).
    expect(vi.mocked(endpoints.rankResearchExperiment).mock.calls[0]).toEqual(['CODE', { participantId: 'p-1', limit: 3 }, { signal: expect.any(AbortSignal) }])
  })

  it('recognizes "nothing left to rank"', async () => {
    vi.mocked(endpoints.rankResearchExperiment).mockResolvedValue({ slateId: 's', algorithmId: 'a', items: [], fallback: true, warnings: [NO_CANDIDATES_WARNING] })
    expect(await requestStudySlate('CODE', { participantId: 'p-1', preview: false, limit: 3 })).toMatchObject({ noCandidates: true, fallback: true, videoIds: [] })
  })

  it('backs off on 429 RATE_LIMITED with Retry-After instead of failing', async () => {
    vi.useFakeTimers()
    const rank = vi.mocked(endpoints.rankResearchExperiment)
    rank.mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'A ranking is already in progress', 2))
    rank.mockResolvedValueOnce({ slateId: 's-2', algorithmId: 'a', items: [{ videoId: 'x' }], fallback: false, warnings: [] })
    const pending = requestStudySlate('CODE', { participantId: 'p-1', preview: false, limit: 1 })
    await vi.advanceTimersByTimeAsync(1_999)
    expect(rank).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toMatchObject({ slateId: 's-2', videoIds: ['x'] })
    expect(rank).toHaveBeenCalledTimes(2)
  })

  it('gives up after a bounded number of rate-limited retries; other errors propagate at once', async () => {
    vi.useFakeTimers()
    const rank = vi.mocked(endpoints.rankResearchExperiment)
    rank.mockRejectedValue(new ApiError(429, 'RATE_LIMITED', 'busy', 1))
    const pending = requestStudySlate('CODE', { participantId: 'p-1', preview: false, limit: 1 }).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toMatchObject({ status: 429 })
    expect(rank).toHaveBeenCalledTimes(4)

    rank.mockReset()
    rank.mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'The selected algorithm does not match this participant assignment'))
    await expect(requestStudySlate('CODE', { participantId: 'p-1', preview: false, limit: 1 })).rejects.toMatchObject({ status: 403 })
    expect(rank).toHaveBeenCalledTimes(1)
  })

  it('retries a transient failure twice (network, timeout, 5xx), then lets the page show its retry state', async () => {
    vi.useFakeTimers()
    const rank = vi.mocked(endpoints.rankResearchExperiment)
    rank.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    rank.mockRejectedValueOnce(new ApiError(502, 'UNKNOWN', 'Bad gateway'))
    rank.mockResolvedValueOnce({ slateId: 's-3', algorithmId: 'a', items: [{ videoId: 'x' }], fallback: false, warnings: [] })
    const recovered = requestStudySlate('CODE', { participantId: 'p-1', preview: false, limit: 1 })
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(recovered).resolves.toMatchObject({ slateId: 's-3' })
    expect(rank).toHaveBeenCalledTimes(3)

    rank.mockReset()
    rank.mockRejectedValue(new TypeError('Failed to fetch'))
    const failed = requestStudySlate('CODE', { participantId: 'p-1', preview: false, limit: 1 }).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await failed).toBeInstanceOf(TypeError)
    expect(rank).toHaveBeenCalledTimes(3)
  })

  it('abandons a ranking request after its timeout', async () => {
    vi.useFakeTimers()
    const rank = vi.mocked(endpoints.rankResearchExperiment)
    let signal: AbortSignal | undefined
    rank.mockImplementation((_code, _body, options) => {
      signal = options?.signal
      return new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new ApiError(0, 'ABORTED', 'aborted'))))
    })
    const pending = requestStudySlate('CODE', { participantId: 'p-1', preview: false, limit: 1 }).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(RANK_REQUEST_TIMEOUT_MS)
    expect(signal?.aborted).toBe(true)
    // A timeout is transient: two more attempts, then the error reaches the page.
    await vi.advanceTimersByTimeAsync(3 * RANK_REQUEST_TIMEOUT_MS)
    expect(await pending).toMatchObject({ code: 'TIMEOUT' })
    expect(rank).toHaveBeenCalledTimes(3)
  })

  it('caps the wait; the flagged local order exists for owner previews only', () => {
    expect(rankRetryDelayMs(new ApiError(429, 'RATE_LIMITED', '', 600), 0)).toBe(30_000)
    expect(rankRetryDelayMs(new ApiError(429, 'RATE_LIMITED', ''), 1)).toBe(2_000)
    expect(localFallbackSlate(['a', 'b', 'a', 'c'], 2, 'failed')).toEqual({
      slateId: '', videoIds: ['a', 'b'], scores: {}, fallback: true, noCandidates: false, warnings: ['failed'], requestFailed: true,
    })
  })
})
