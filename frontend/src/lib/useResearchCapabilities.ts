import { useEffect, useState } from 'react'
import { getResearchCapabilities } from '../api/endpoints.ts'
import type { ResearchCapabilities } from './researchCapabilities.ts'

/**
 * Loads `GET /research/capabilities` once for a researcher page. `capabilities`
 * stays null while loading or after a failure so callers can distinguish
 * "unknown" from "unavailable" (see pythonProjectAvailability()).
 */
export function useResearchCapabilities(enabled = true): {
  capabilities: ResearchCapabilities | null
  loading: boolean
  error: string | null
} {
  const [capabilities, setCapabilities] = useState<ResearchCapabilities | null>(null)
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    getResearchCapabilities({ signal: controller.signal })
      .then((result) => {
        if (!cancelled) setCapabilities(result)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : 'Could not load the server capabilities.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [enabled])

  return { capabilities, loading, error }
}
