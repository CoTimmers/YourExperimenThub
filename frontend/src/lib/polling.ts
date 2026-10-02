import { useEffect, useRef } from 'react'
import { ApiError } from '../api/client.ts'

/*
 * Polling of the researcher pages (synthetic run status and live activity,
 * invitation delivery, environment builds). One loop per poller:
 * - sequential: the next request starts only after the previous one settled,
 *   so a slow server never piles requests up;
 * - paused while the tab is hidden, resumed at once when it is visible again;
 * - after a failure, exponential back-off with jitter (the server's
 *   Retry-After is honoured), and a permanent error (4xx other than 408/429)
 *   stops the loop unless the caller decides otherwise;
 * - stop() aborts the request in flight.
 */

export const POLLING_MAX_BACKOFF_MS = 60_000

export interface PollingOptions<T> {
  intervalMs: number
  /** One poll; the signal is aborted when polling stops. */
  run: (signal: AbortSignal) => Promise<T>
  /** Every successful result; return false to stop polling. */
  onResult: (value: T) => boolean | void
  /**
   * Every failure (never for an aborted request) with the number of
   * consecutive failures; return true to keep polling, false to stop.
   * Default: keep polling after transient errors only.
   */
  onError?: (error: unknown, consecutiveFailures: number) => boolean | void
  /** Wait one interval before the first request (the caller just loaded the data). */
  delayFirst?: boolean
  maxBackoffMs?: number
  /** Jitter source (tests). */
  random?: () => number
}

/** Network failures, timeouts, rate limits and server errors are worth retrying; other client errors are not. */
export function isTransientError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true
  if (error.code === 'ABORTED') return false
  return error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500
}

function isAbort(error: unknown): boolean {
  return (error instanceof ApiError && error.code === 'ABORTED')
    || (error instanceof DOMException && error.name === 'AbortError')
}

/** Delay before the next attempt after `failures` consecutive failures: interval × 2^failures, capped, ±20 % jitter. */
export function backoffDelay(
  intervalMs: number,
  failures: number,
  maxMs = POLLING_MAX_BACKOFF_MS,
  random: () => number = Math.random,
  retryAfterSeconds?: number,
): number {
  const exponential = Math.min(maxMs, intervalMs * 2 ** Math.max(0, failures))
  const jittered = Math.round(exponential * (0.8 + 0.4 * random()))
  const serverFloor = retryAfterSeconds && retryAfterSeconds > 0 ? Math.min(maxMs, retryAfterSeconds * 1_000) : 0
  return Math.max(jittered, serverFloor)
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

/** Starts a polling loop; returns stop(). */
export function startPolling<T>(options: PollingOptions<T>): () => void {
  const maxBackoffMs = options.maxBackoffMs ?? POLLING_MAX_BACKOFF_MS
  const random = options.random ?? Math.random
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | null = null
  let failures = 0
  let pausedWhileHidden = false

  const stop = () => {
    if (stopped) return
    stopped = true
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    controller?.abort()
    controller = null
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }

  const schedule = (delayMs: number) => {
    if (stopped) return
    timer = setTimeout(() => {
      timer = undefined
      void tick()
    }, delayMs)
  }

  async function tick(): Promise<void> {
    if (stopped) return
    if (pageHidden()) {
      pausedWhileHidden = true
      return
    }
    controller = new AbortController()
    let keepGoing = true
    let retryAfterSeconds: number | undefined
    try {
      const value = await options.run(controller.signal)
      if (stopped) return
      failures = 0
      keepGoing = options.onResult(value) !== false
    } catch (error) {
      if (stopped || isAbort(error)) return
      failures += 1
      retryAfterSeconds = error instanceof ApiError ? error.retryAfterSeconds : undefined
      const decision = options.onError?.(error, failures)
      keepGoing = typeof decision === 'boolean' ? decision : isTransientError(error)
    } finally {
      controller = null
    }
    if (!keepGoing) {
      stop()
      return
    }
    schedule(failures > 0 ? backoffDelay(options.intervalMs, failures, maxBackoffMs, random, retryAfterSeconds) : options.intervalMs)
  }

  function onVisibilityChange() {
    if (stopped || pageHidden() || !pausedWhileHidden) return
    pausedWhileHidden = false
    void tick()
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  if (options.delayFirst) schedule(options.intervalMs)
  else void tick()
  return stop
}

/**
 * `startPolling` bound to a component: runs while `active`, restarts when
 * `restartKey` changes, stops on unmount. The callbacks are read at call time,
 * so they may close over fresh state without restarting the loop.
 */
export function usePolling<T>(active: boolean, restartKey: unknown, options: PollingOptions<T>): void {
  const optionsRef = useRef(options)
  useEffect(() => {
    optionsRef.current = options
  })
  useEffect(() => {
    if (!active) return
    const current = optionsRef.current
    return startPolling<T>({
      intervalMs: current.intervalMs,
      delayFirst: current.delayFirst,
      maxBackoffMs: current.maxBackoffMs,
      random: current.random,
      run: (signal) => optionsRef.current.run(signal),
      onResult: (value) => optionsRef.current.onResult(value),
      onError: (error, failures) => {
        const onError = optionsRef.current.onError
        return onError ? onError(error, failures) : undefined
      },
    })
  }, [active, restartKey])
}
