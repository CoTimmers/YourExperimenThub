import { useEffect, useState } from 'react'
import {
  getResearchEnvironmentBases,
  getResearchEnvironments,
  type ResearchEnvironment,
  type ResearchEnvironmentBase,
} from '../api/endpoints.ts'

export interface ProjectEnvironmentsState {
  /** Shared base images; the executor's list, or an empty array while loading/unavailable. */
  bases: ResearchEnvironmentBase[]
  /** The researcher's environments in every status; null until the first successful load. */
  environments: ResearchEnvironment[] | null
  loading: boolean
  error: string | null
  reload: () => void
}

/**
 * Loads the environment bases and the researcher's environments for the
 * builder's environment selector. Both requests are independent: a failing
 * one leaves the other usable and the base image is always offered.
 */
export function useProjectEnvironments(enabled: boolean): ProjectEnvironmentsState {
  const [bases, setBases] = useState<ResearchEnvironmentBase[]>([])
  const [environments, setEnvironments] = useState<ResearchEnvironment[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    Promise.allSettled([
      getResearchEnvironmentBases({ signal: controller.signal }),
      getResearchEnvironments({ signal: controller.signal }),
    ]).then(([baseResult, environmentResult]) => {
      if (cancelled) return
      const problems: string[] = []
      if (baseResult.status === 'fulfilled') setBases(Array.isArray(baseResult.value.items) ? baseResult.value.items : [])
      else problems.push(baseResult.reason instanceof Error ? baseResult.reason.message : 'Could not load the environment bases.')
      if (environmentResult.status === 'fulfilled') {
        setEnvironments(Array.isArray(environmentResult.value.items) ? environmentResult.value.items : [])
      } else {
        problems.push(environmentResult.reason instanceof Error ? environmentResult.reason.message : 'Could not load your environments.')
      }
      setError(problems.length > 0 ? problems.join(' ') : null)
      setLoading(false)
    })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [attempt, enabled])

  return {
    bases,
    environments,
    loading,
    error,
    reload: () => setAttempt((value) => value + 1),
  }
}
