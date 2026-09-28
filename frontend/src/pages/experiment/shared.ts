import { useCallback, useEffect, useState } from 'react'
import { ApiError } from '../../api/client.ts'
import type { ExperimentDraft } from '../../lib/experiments.ts'

export function errorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Could not reach the server. Check your connection and try again.'
}

/**
 * Inline replacement for blocking alerts: the message is shown next to the
 * controls and clears itself as soon as the required feedback is complete.
 */
export function useGuardNotice(feedbackComplete: boolean) {
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    if (feedbackComplete) setNotice(null)
  }, [feedbackComplete])
  const show = useCallback((message: string) => setNotice(message), [])
  return { notice, show }
}

export function metadataNumber(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function orderByRecommendationRank<T>(
  items: T[],
  recommendations: Array<{ videoId: string }>,
  getId: (item: T) => string,
): T[] {
  const byId = new Map(items.map((item) => [getId(item), item]))
  const ranked = recommendations.map((recommendation) => byId.get(recommendation.videoId)).filter((item): item is T => Boolean(item))
  return ranked
}

export function experimentRecommendationLimit(experiment: ExperimentDraft, available: number): number {
  return Math.max(0, Math.min(available, Math.max(1, experiment.recommendationLimit || 20)))
}

export function playerClassName(variant: 'long' | 'short'): string {
  return variant === 'short' ? 'external-player external-player--short' : 'external-player external-player--long'
}
