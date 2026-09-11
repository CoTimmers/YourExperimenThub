import { useEffect, useMemo, useState } from 'react'
import {
  rankExperimentCandidates,
  rankExperimentCandidatesWithPython,
  type ExperimentDraft,
  type ExperimentRecommendationCandidate,
  type RecommendationVideoInput,
} from './experiments.ts'

export function useExperimentRanking(
  experiment: ExperimentDraft | null,
  input: {
    userId: string
    algorithmId: string
    candidates: ExperimentRecommendationCandidate[]
    sourceVideoId?: string
    limit?: number
  } | null,
): {
  recommendations: RecommendationVideoInput[]
  loading: boolean
  settled: boolean
  fallbackUsed: boolean
  warnings: string[]
} {
  const fallback = useMemo(
    () => experiment && input ? rankExperimentCandidates(experiment, input) : [],
    [experiment, input],
  )
  const [recommendations, setRecommendations] = useState<RecommendationVideoInput[]>(fallback)
  const [loading, setLoading] = useState(false)
  const [settled, setSettled] = useState(!experiment || !input)
  const [fallbackUsed, setFallbackUsed] = useState(false)
  const [warnings, setWarnings] = useState<string[]>([])

  useEffect(() => {
    setRecommendations(fallback)
    setFallbackUsed(false)
    setWarnings([])
    if (!experiment || !input) {
      setLoading(false)
      setSettled(true)
      return
    }
    let cancelled = false
    setLoading(true)
    setSettled(false)
    void rankExperimentCandidatesWithPython(experiment, input)
      .then((outcome) => {
        if (!cancelled) {
          setRecommendations(outcome.recommendations)
          setFallbackUsed(outcome.fallbackUsed)
          setWarnings(outcome.warnings)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
          setSettled(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [experiment, fallback, input])

  return { recommendations, loading, settled, fallbackUsed, warnings }
}
