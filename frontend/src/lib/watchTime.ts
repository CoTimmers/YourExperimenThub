import { useCallback, useEffect, useRef } from 'react'

export const IMPLICIT_WATCH_THRESHOLD_MS = 1500

interface WatchTimeCallbacks {
  onThreshold: () => void
  onComplete: (watchTimeMs: number) => void
}

interface PlaybackTracker extends WatchTimeCallbacks {
  videoId: string
  elapsedMs: number
  playingSince: number | null
  intervalId: number | null
  thresholdMs: number
  thresholdReached: boolean
  completed: boolean
}

interface UsePlaybackWatchTimeOptions extends WatchTimeCallbacks {
  videoId: string
  enabled?: boolean
  thresholdMs?: number
}

function elapsedWatchTime(tracker: PlaybackTracker, now = performance.now()): number {
  return tracker.elapsedMs + (tracker.playingSince === null ? 0 : Math.max(0, now - tracker.playingSince))
}

function notifyThreshold(tracker: PlaybackTracker): void {
  if (tracker.thresholdReached || elapsedWatchTime(tracker) < tracker.thresholdMs) return
  tracker.thresholdReached = true
  tracker.onThreshold()
}

function stopTracker(tracker: PlaybackTracker): void {
  if (tracker.playingSince !== null) {
    const now = performance.now()
    tracker.elapsedMs = elapsedWatchTime(tracker, now)
    tracker.playingSince = null
  }
  if (tracker.intervalId !== null) {
    window.clearInterval(tracker.intervalId)
    tracker.intervalId = null
  }
  notifyThreshold(tracker)
}

function completeTracker(tracker: PlaybackTracker): void {
  if (tracker.completed) return
  stopTracker(tracker)
  tracker.completed = true
  const watchTimeMs = Math.round(tracker.elapsedMs)
  if (watchTimeMs > 0) tracker.onComplete(watchTimeMs)
}

export function usePlaybackWatchTime({
  videoId,
  enabled = true,
  thresholdMs = 1500,
  onThreshold,
  onComplete,
}: UsePlaybackWatchTimeOptions) {
  const trackerRef = useRef<PlaybackTracker | null>(null)
  const callbacks = { onThreshold, onComplete }
  const callbacksByVideoRef = useRef(new Map<string, WatchTimeCallbacks>())
  callbacksByVideoRef.current.set(videoId, callbacks)

  if (trackerRef.current?.videoId === videoId) {
    trackerRef.current.onThreshold = callbacks.onThreshold
    trackerRef.current.onComplete = callbacks.onComplete
  }

  useEffect(() => {
    if (!enabled || !videoId) {
      trackerRef.current = null
      return
    }

    const videoCallbacks = callbacksByVideoRef.current.get(videoId)
    if (!videoCallbacks) return
    const tracker: PlaybackTracker = {
      videoId,
      elapsedMs: 0,
      playingSince: null,
      intervalId: null,
      thresholdMs,
      thresholdReached: false,
      completed: false,
      ...videoCallbacks,
    }
    trackerRef.current = tracker
    const onPageHide = () => completeTracker(tracker)
    window.addEventListener('pagehide', onPageHide)

    return () => {
      window.removeEventListener('pagehide', onPageHide)
      completeTracker(tracker)
      if (trackerRef.current === tracker) trackerRef.current = null
    }
  }, [enabled, thresholdMs, videoId])

  const onPlaying = useCallback(() => {
    const tracker = trackerRef.current
    if (!tracker || tracker.completed || tracker.playingSince !== null) return
    tracker.playingSince = performance.now()
    tracker.intervalId = window.setInterval(() => notifyThreshold(tracker), 200)
  }, [])

  const onNotPlaying = useCallback(() => {
    const tracker = trackerRef.current
    if (tracker) stopTracker(tracker)
  }, [])

  return { onPlaying, onNotPlaying }
}
