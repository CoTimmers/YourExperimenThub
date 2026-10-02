import { useCallback, useEffect, useMemo, useRef } from 'react'
import { STUDY_COMPLETION, watchRequirementDurationMs } from './experimentContract.ts'

/*
 * Watch time of one study video (implicit feedback, warm-up minimum). Time is
 * counted only while all of these hold:
 * - the media is actually playing (not paused, buffering, seeking or ended);
 * - the page is visible (Page Visibility API);
 * - the window has focus — focus moving into the embedded player (an iframe
 *   of this page) still counts, focus leaving for another window does not.
 * Seeking forward skips content without adding time: time is measured on the
 * wall clock while the conditions hold, never from the media position.
 *
 * A required minimum (`thresholdMs`) is capped by the video duration once it
 * is known (`watchThresholdForDuration`), so a 20 s video never requires 30 s.
 * The duration is the server's (`watchRequirementDurationMs`): the dataset's
 * `durationSeconds` when the study row has one, else what the player reports —
 * so the page never lets a participant move on while the server still counts
 * the video as not completed. The server applies the same rule to decide that
 * a video is completed (`STUDY_COMPLETION`, API-CONTRACT.md "Completion"):
 * every `watch_time` event carries the duration the page knew
 * (`watchEventMetadata`), which the server uses when its video row has none.
 *
 * Reports (`onComplete`) carry the cumulative watch time of one viewing (one
 * tracker, `viewId`): when the requirement is reached (`threshold`), when the
 * page is hidden or goes to the back/forward cache (`hidden`, the tab may
 * never come back — mobile browsers discard background tabs without
 * `pagehide`), and when the viewing ends (`final`: another video, unmount,
 * page unload). A report is only made when the time grew since the last one.
 * Every report of a viewing carries the same `interactionId` (derived from the
 * participant and `viewId`, `watchTimeInteractionId`): the server keeps one row
 * per viewing with the largest `watchTimeMs`, so ranking signals and exports
 * never count a viewing twice.
 */

export const IMPLICIT_WATCH_THRESHOLD_MS: number = STUDY_COMPLETION.implicitWatchThresholdMs

/**
 * The effective watch requirement of a video: the requested one, capped at
 * the duration minus a tolerance (the larger of 1 s and 10 %) for timer
 * granularity and start-up, and never below a quarter second.
 */
export function watchThresholdForDuration(requestedMs: number, durationMs: number | null | undefined): number {
  const requested = Math.max(0, requestedMs)
  if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return requested
  const cap = Math.max(
    STUDY_COMPLETION.minimumWatchThresholdMs,
    Math.max(durationMs * STUDY_COMPLETION.durationCapRatio, durationMs - STUDY_COMPLETION.durationCapSlackMs),
  )
  return Math.min(requested, Math.round(cap))
}

/**
 * The metadata of a `watch_time` event: the duration the page used to cap the
 * requirement (dataset, else player; milliseconds; omitted when unknown), so
 * the server caps it the same way when its row has none, plus the viewing the
 * report belongs to (`watchViewId`) and why it was made (`watchCheckpoint`:
 * `threshold`, `hidden`, `final`). The watch time of a viewing is its largest report.
 */
export function watchEventMetadata(report: Pick<WatchReport, 'durationMs' | 'checkpoint' | 'viewId'>): Record<string, number | string> {
  const { durationMs } = report
  return {
    ...(durationMs && Number.isFinite(durationMs) && durationMs > 0
      ? { [STUDY_COMPLETION.mediaDurationMetadataKey]: Math.round(durationMs) }
      : {}),
    watchViewId: report.viewId,
    watchCheckpoint: report.checkpoint,
  }
}

export type WatchCheckpoint = 'threshold' | 'hidden' | 'final'

export interface WatchReport {
  /** Cumulative attentive watch time of this viewing. */
  watchTimeMs: number
  /** The duration capping the requirement (dataset, else player), null when unknown. */
  durationMs: number | null
  checkpoint: WatchCheckpoint
  /** One id per viewing (tracker): its reports share it. */
  viewId: string
}

interface WatchTimeCallbacks {
  onThreshold: () => void
  onComplete: (report: WatchReport) => void
}

interface PlaybackTracker extends WatchTimeCallbacks {
  videoId: string
  viewId: string
  elapsedMs: number
  /** Start of the current counted stretch (performance.now()), null while not counting. */
  countingSince: number | null
  intervalId: number | null
  requestedThresholdMs: number
  /** The study row's duration (seconds; 0 when unknown): it wins over the player's. */
  datasetDurationSeconds: number
  playerDurationMs: number | null
  /** Watch time of the last report (reports only grow). */
  reportedMs: number
  thresholdReached: boolean
  completed: boolean
  /** Media state reported by the player. */
  playing: boolean
  seeking: boolean
  /** Page visible and window focused. */
  attentive: boolean
}

interface UsePlaybackWatchTimeOptions extends WatchTimeCallbacks {
  videoId: string
  enabled?: boolean
  thresholdMs?: number
  /** The duration from the dataset, when known before the player reports it (seconds). */
  durationSeconds?: number | null
}

/** Is the participant looking at this page? (visible tab, window focused or focus inside an embedded player) */
export function pageIsAttentive(): boolean {
  if (typeof document === 'undefined') return true
  if (document.visibilityState === 'hidden') return false
  return typeof document.hasFocus === 'function' ? document.hasFocus() : true
}

function elapsedWatchTime(tracker: PlaybackTracker, now = performance.now()): number {
  return tracker.elapsedMs + (tracker.countingSince === null ? 0 : Math.max(0, now - tracker.countingSince))
}

function trackerDurationMs(tracker: PlaybackTracker): number | null {
  return watchRequirementDurationMs(tracker.datasetDurationSeconds, tracker.playerDurationMs)
}

function effectiveThreshold(tracker: PlaybackTracker): number {
  return watchThresholdForDuration(tracker.requestedThresholdMs, trackerDurationMs(tracker))
}

/** Reports the cumulative watch time when it grew since the last report. */
function report(tracker: PlaybackTracker, checkpoint: WatchCheckpoint): void {
  const watchTimeMs = Math.round(elapsedWatchTime(tracker))
  if (watchTimeMs <= 0 || watchTimeMs <= tracker.reportedMs) return
  tracker.reportedMs = watchTimeMs
  tracker.onComplete({ watchTimeMs, durationMs: trackerDurationMs(tracker), checkpoint, viewId: tracker.viewId })
}

function notifyThreshold(tracker: PlaybackTracker): void {
  if (tracker.thresholdReached || elapsedWatchTime(tracker) < effectiveThreshold(tracker)) return
  tracker.thresholdReached = true
  tracker.onThreshold()
  // The server learns at once that the requirement is met (not only when the viewing ends).
  report(tracker, 'threshold')
}

/** Starts or stops counting after any change of the playing / seeking / attentive flags. */
function refreshCounting(tracker: PlaybackTracker): void {
  if (tracker.completed) return
  const shouldCount = tracker.playing && !tracker.seeking && tracker.attentive
  if (shouldCount && tracker.countingSince === null) {
    tracker.countingSince = performance.now()
    tracker.intervalId = window.setInterval(() => notifyThreshold(tracker), 200)
    return
  }
  if (!shouldCount && tracker.countingSince !== null) {
    tracker.elapsedMs = elapsedWatchTime(tracker)
    tracker.countingSince = null
    if (tracker.intervalId !== null) {
      window.clearInterval(tracker.intervalId)
      tracker.intervalId = null
    }
    notifyThreshold(tracker)
  }
}

function completeTracker(tracker: PlaybackTracker): void {
  if (tracker.completed) return
  tracker.playing = false
  refreshCounting(tracker)
  tracker.completed = true
  report(tracker, 'final')
}

let viewSequence = 0
function newViewId(): string {
  viewSequence += 1
  return `view-${Date.now().toString(36)}-${viewSequence.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** Handlers for a native `<video>` element. */
export interface MediaWatchHandlers {
  onPlaying: () => void
  onPause: () => void
  onWaiting: () => void
  onEnded: () => void
  onSeeking: () => void
  onSeeked: () => void
  onLoadedMetadata: (event: { currentTarget: HTMLMediaElement }) => void
}

export function usePlaybackWatchTime({
  videoId,
  enabled = true,
  thresholdMs = IMPLICIT_WATCH_THRESHOLD_MS,
  durationSeconds,
  onThreshold,
  onComplete,
}: UsePlaybackWatchTimeOptions) {
  const trackerRef = useRef<PlaybackTracker | null>(null)
  const callbacks = { onThreshold, onComplete }
  const callbacksByVideoRef = useRef(new Map<string, WatchTimeCallbacks>())
  callbacksByVideoRef.current.set(videoId, callbacks)
  const datasetDurationSeconds = durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0
  const datasetDurationRef = useRef(datasetDurationSeconds)
  datasetDurationRef.current = datasetDurationSeconds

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
      viewId: newViewId(),
      elapsedMs: 0,
      countingSince: null,
      intervalId: null,
      requestedThresholdMs: thresholdMs,
      datasetDurationSeconds: datasetDurationRef.current,
      playerDurationMs: null,
      reportedMs: 0,
      thresholdReached: false,
      completed: false,
      playing: false,
      seeking: false,
      attentive: pageIsAttentive(),
      ...videoCallbacks,
    }
    trackerRef.current = tracker
    const onAttentionChange = () => {
      tracker.attentive = pageIsAttentive()
      refreshCounting(tracker)
    }
    // Focus moving into an embedded player blurs this window while the page
    // keeps focus: re-check once the focus change has settled.
    const onBlur = () => {
      window.setTimeout(onAttentionChange, 0)
    }
    const onVisibilityChange = () => {
      onAttentionChange()
      // The tab may never come back (closed from the tab switcher, discarded): report what was watched.
      if (document.visibilityState === 'hidden' && !tracker.completed) report(tracker, 'hidden')
    }
    const onPageHide = (event: PageTransitionEvent) => {
      if (event.persisted) {
        // Into the back/forward cache: the page may come back (Back button) and
        // the viewing goes on — report, but keep the tracker alive.
        tracker.playing = false
        refreshCounting(tracker)
        report(tracker, 'hidden')
        return
      }
      completeTracker(tracker)
    }
    const onPageShow = () => onAttentionChange()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onAttentionChange)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onAttentionChange)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      completeTracker(tracker)
      if (trackerRef.current === tracker) trackerRef.current = null
    }
  }, [enabled, thresholdMs, videoId])

  // The dataset duration (known before or after the tracker starts) caps the requirement.
  useEffect(() => {
    const tracker = trackerRef.current
    if (!tracker || tracker.videoId !== videoId || tracker.datasetDurationSeconds === datasetDurationSeconds) return
    tracker.datasetDurationSeconds = datasetDurationSeconds
    notifyThreshold(tracker)
  }, [enabled, datasetDurationSeconds, thresholdMs, videoId])

  const onPlaying = useCallback(() => {
    const tracker = trackerRef.current
    if (!tracker || tracker.completed) return
    tracker.playing = true
    tracker.seeking = false
    tracker.attentive = pageIsAttentive()
    refreshCounting(tracker)
  }, [])

  const onNotPlaying = useCallback(() => {
    const tracker = trackerRef.current
    if (!tracker) return
    tracker.playing = false
    refreshCounting(tracker)
  }, [])

  const onSeeking = useCallback(() => {
    const tracker = trackerRef.current
    if (!tracker) return
    tracker.seeking = true
    refreshCounting(tracker)
  }, [])

  const onSeeked = useCallback(() => {
    const tracker = trackerRef.current
    if (!tracker) return
    tracker.seeking = false
    refreshCounting(tracker)
  }, [])

  /**
   * The media duration as the player reports it (seconds). It only caps the
   * requirement when the study row has no duration (`watchRequirementDurationMs`).
   */
  const onDuration = useCallback((seconds: number) => {
    const tracker = trackerRef.current
    if (!tracker || !Number.isFinite(seconds) || seconds <= 0) return
    tracker.playerDurationMs = seconds * 1000
    notifyThreshold(tracker)
  }, [])

  const mediaHandlers = useMemo<MediaWatchHandlers>(() => ({
    onPlaying,
    onPause: onNotPlaying,
    onWaiting: onNotPlaying,
    onEnded: onNotPlaying,
    onSeeking,
    onSeeked,
    onLoadedMetadata: (event) => onDuration(event.currentTarget.duration),
  }), [onDuration, onNotPlaying, onPlaying, onSeeking, onSeeked])

  return { onPlaying, onNotPlaying, onSeeking, onSeeked, onDuration, mediaHandlers }
}
