// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import { backoffDelay, isTransientError, startPolling } from './polling'

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flush() {
  for (let index = 0; index < 5; index += 1) await Promise.resolve()
}

describe('startPolling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.useRealTimers()
    setVisibility('visible')
  })

  it('never overlaps requests: the next one is scheduled only after the previous settled', async () => {
    const pending: Array<ReturnType<typeof deferred<number>>> = []
    const run = vi.fn(() => {
      const next = deferred<number>()
      pending.push(next)
      return next.promise
    })
    const results: number[] = []
    const stop = startPolling({ intervalMs: 1_000, run, onResult: (value) => void results.push(value) })

    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(run).toHaveBeenCalledTimes(1)

    pending[0]!.resolve(1)
    await flush()
    expect(results).toEqual([1])
    await vi.advanceTimersByTimeAsync(999)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    stop()
  })

  it('stops when onResult returns false and aborts the request in flight on stop()', async () => {
    const signals: AbortSignal[] = []
    let calls = 0
    const stop = startPolling({
      intervalMs: 500,
      run: (signal) => {
        signals.push(signal)
        calls += 1
        return calls === 1 ? Promise.resolve(calls) : new Promise<number>(() => {})
      },
      onResult: (value) => value < 2,
    })
    await flush()
    await vi.advanceTimersByTimeAsync(500)
    expect(calls).toBe(2)
    stop()
    expect(signals[1]!.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls).toBe(2)

    const run = vi.fn(async () => 1)
    startPolling({ intervalMs: 500, run, onResult: () => false })
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('pauses while the tab is hidden and resumes at once when it is visible again', async () => {
    const run = vi.fn(async () => 'ok')
    const stop = startPolling({ intervalMs: 1_000, run, onResult: () => true })
    await flush()
    expect(run).toHaveBeenCalledTimes(1)

    setVisibility('hidden')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run).toHaveBeenCalledTimes(1)

    setVisibility('visible')
    await flush()
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).toHaveBeenCalledTimes(3)
    stop()
  })

  it('backs off exponentially after transient failures, honours Retry-After, and resets after a success', async () => {
    const outcomes: Array<() => Promise<string>> = [
      () => Promise.reject(new ApiError(503, 'EXECUTOR_BUSY', 'busy')),
      () => Promise.reject(new ApiError(0, 'NETWORK', 'offline')),
      () => Promise.reject(new ApiError(429, 'RATE_LIMITED', 'slow down', 20)),
      () => Promise.resolve('ok'),
      () => Promise.resolve('ok'),
    ]
    const run = vi.fn(() => (outcomes.shift() ?? (() => Promise.resolve('ok')))())
    const errors: number[] = []
    const stop = startPolling({
      intervalMs: 1_000,
      random: () => 0.5,
      run,
      onResult: () => true,
      onError: (_error, failures) => {
        errors.push(failures)
      },
    })
    await flush()
    expect(errors).toEqual([1])
    await vi.advanceTimersByTimeAsync(1_999)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    await flush()
    await vi.advanceTimersByTimeAsync(3_999)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(3)
    await flush()
    // Third failure: 8 s of back-off, but the server asked for 20 s.
    await vi.advanceTimersByTimeAsync(19_999)
    expect(run).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(4)
    await flush()
    // Success: back to the normal interval.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).toHaveBeenCalledTimes(5)
    expect(errors).toEqual([1, 2, 3])
    stop()
  })

  it('stops after a permanent error unless onError asks to keep going', async () => {
    const run = vi.fn(() => Promise.reject(new ApiError(404, 'NOT_FOUND', 'gone')))
    startPolling({ intervalMs: 1_000, run, onResult: () => true })
    await flush()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(run).toHaveBeenCalledTimes(1)

    const keepGoing = vi.fn(() => Promise.reject(new ApiError(404, 'NOT_FOUND', 'gone')))
    const stop = startPolling({ intervalMs: 1_000, random: () => 0.5, run: keepGoing, onResult: () => true, onError: () => true })
    await flush()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(keepGoing).toHaveBeenCalledTimes(2)
    stop()
  })

  it('waits one interval first with delayFirst', async () => {
    const run = vi.fn(async () => 1)
    const stop = startPolling({ intervalMs: 3_000, delayFirst: true, run, onResult: () => true })
    await flush()
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(run).toHaveBeenCalledTimes(1)
    stop()
  })
})

describe('backoffDelay / isTransientError', () => {
  it('doubles per failure, caps, jitters ±20 % and honours Retry-After', () => {
    expect(backoffDelay(1_000, 1, 60_000, () => 0.5)).toBe(2_000)
    expect(backoffDelay(1_000, 3, 60_000, () => 0.5)).toBe(8_000)
    expect(backoffDelay(1_000, 20, 60_000, () => 0.5)).toBe(60_000)
    expect(backoffDelay(1_000, 1, 60_000, () => 0)).toBe(1_600)
    expect(backoffDelay(1_000, 1, 60_000, () => 1)).toBe(2_400)
    expect(backoffDelay(1_000, 1, 60_000, () => 0.5, 30)).toBe(30_000)
    expect(backoffDelay(1_000, 1, 60_000, () => 0.5, 600)).toBe(60_000)
  })

  it('retries network, timeout, rate-limit and server errors only', () => {
    expect(isTransientError(new ApiError(0, 'NETWORK', 'offline'))).toBe(true)
    expect(isTransientError(new ApiError(408, 'TIMEOUT', 'slow'))).toBe(true)
    expect(isTransientError(new ApiError(429, 'RATE_LIMITED', 'slow down'))).toBe(true)
    expect(isTransientError(new ApiError(503, 'EXECUTOR_BUSY', 'busy'))).toBe(true)
    expect(isTransientError(new ApiError(404, 'NOT_FOUND', 'gone'))).toBe(false)
    expect(isTransientError(new ApiError(403, 'FORBIDDEN', 'no'))).toBe(false)
    expect(isTransientError(new ApiError(0, 'ABORTED', 'aborted'))).toBe(false)
    expect(isTransientError(new TypeError('fetch failed'))).toBe(true)
  })
})
