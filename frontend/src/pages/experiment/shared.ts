import { useCallback, useEffect, useState } from 'react'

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

/** The items in slate order; ids the page does not show are dropped. */
export function orderByRecommendationRank<T>(
  items: readonly T[],
  rankedVideoIds: readonly string[],
  getId: (item: T) => string,
): T[] {
  const byId = new Map(items.map((item) => [getId(item), item]))
  return rankedVideoIds.map((videoId) => byId.get(videoId)).filter((item): item is T => Boolean(item))
}

/**
 * Resume arithmetic of one list of study videos (contract C12): the videos
 * still to show (completed ones removed), how many the participant should see
 * in this list (`target`, at most `interactionDepth`) and how many of those
 * they already completed (`done`).
 */
export function remainingStudyVideos<T>(
  items: readonly T[],
  resolved: ReadonlySet<string>,
  interactionDepth: number,
  getId: (item: T) => string,
  /** Videos reported unavailable (part of `resolved`): not completable, so they lower the target (as on the server). */
  skipped: ReadonlySet<string> = new Set(),
): { remaining: T[]; target: number; done: number } {
  const completable = items.filter((item) => !skipped.has(getId(item))).length
  const target = Math.min(Math.max(1, interactionDepth), Math.max(1, completable))
  const done = Math.min(target, items.filter((item) => resolved.has(getId(item)) && !skipped.has(getId(item))).length)
  const remaining = items.filter((item) => !resolved.has(getId(item)))
  return { remaining, target, done }
}

export function playerClassName(variant: 'long' | 'short'): string {
  return variant === 'short' ? 'external-player external-player--short' : 'external-player external-player--long'
}
