import { useCallback, useEffect, useState } from 'react'
import { getPlatformCapabilities } from '../api/endpoints.ts'
import type { PlatformCapabilities } from './platformCapabilities.ts'

/*
 * `GET /capabilities` is operator configuration: it does not change while the
 * page is open, so one request serves every component of the page load
 * (navigation, upload routes, the experiment builder). A failed request is
 * not remembered: the next component that asks tries again.
 */
let cached: PlatformCapabilities | null = null
let inFlight: Promise<PlatformCapabilities> | null = null

export function loadPlatformCapabilities(): Promise<PlatformCapabilities> {
  if (cached) return Promise.resolve(cached)
  inFlight ??= Promise.resolve()
    .then(() => getPlatformCapabilities())
    .then((capabilities) => {
      cached = capabilities
      return capabilities
    })
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

/** Test hook: forget the answer of this page load. */
export function resetPlatformCapabilitiesForTests(): void {
  cached = null
  inFlight = null
}

export interface PlatformCapabilitiesState {
  /** Null while loading and after a failure ("unknown", not "unavailable"). */
  capabilities: PlatformCapabilities | null
  /** The request failed: callers let the server decide (it refuses what it does not offer). */
  failed: boolean
  retry: () => void
}

export function usePlatformCapabilities(): PlatformCapabilitiesState {
  const [capabilities, setCapabilities] = useState<PlatformCapabilities | null>(cached)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    loadPlatformCapabilities()
      .then((result) => {
        if (!cancelled) setCapabilities(result)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [attempt])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  return { capabilities, failed, retry }
}
