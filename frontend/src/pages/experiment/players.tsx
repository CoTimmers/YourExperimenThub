import { useCallback, useEffect, useRef, useState } from 'react'
import { getVideo } from '../../api/endpoints.ts'
import type { VideoFull } from '../../api/types.ts'
import Spinner from '../../components/Spinner.tsx'
import { useExperimentParticipant } from '../../lib/experimentParticipant.ts'
import { youtubeEmbedUrl, type ExperimentDisplayVideoItem } from '../../lib/experiments.ts'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { IMPLICIT_WATCH_THRESHOLD_MS, usePlaybackWatchTime, type WatchReport } from '../../lib/watchTime.ts'
import { playerClassName } from './shared.ts'

interface YouTubePlayer {
  destroy: () => void
  mute: () => void
  playVideo: () => void
  getDuration?: () => number
}

interface YouTubePlayerEvent {
  target: YouTubePlayer
}

interface YouTubePlayerStateEvent extends YouTubePlayerEvent {
  data: number
}

interface YouTubePlayerErrorEvent extends YouTubePlayerEvent {
  data: number
}

interface YouTubeIframeApi {
  Player: new (
    element: HTMLIFrameElement,
    options: {
      events: {
        onReady: (event: YouTubePlayerEvent) => void
        onStateChange: (event: YouTubePlayerStateEvent) => void
        onError: (event: YouTubePlayerErrorEvent) => void
      }
    },
  ) => YouTubePlayer
  PlayerState: { PLAYING: number; BUFFERING: number }
}

declare global {
  interface Window {
    YT?: YouTubeIframeApi
    onYouTubeIframeAPIReady?: () => void
  }
}

let youtubeApiPromise: Promise<YouTubeIframeApi> | null = null

function loadYouTubeIframeApi(): Promise<YouTubeIframeApi> {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (youtubeApiPromise) return youtubeApiPromise

  youtubeApiPromise = new Promise((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.()
      if (window.YT?.Player) resolve(window.YT)
      else reject(new Error('YouTube IFrame API did not initialize.'))
    }

    if (document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) return
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.async = true
    script.addEventListener('error', () => {
      youtubeApiPromise = null
      reject(new Error('Could not load the YouTube IFrame API.'))
    }, { once: true })
    document.head.appendChild(script)
  })

  return youtubeApiPromise
}

/**
 * The iframe source is rebuilt from the validated 11-character YouTube id on
 * the fixed embed origin; stored URLs are never used, so a tampered
 * `javascript:` or third-party value cannot reach `src`.
 */
function externalEmbedUrl(item: ExperimentDisplayVideoItem): string {
  return youtubeEmbedUrl(item.sourceId, {
    autoplay: '1',
    mute: '1',
    enablejsapi: '1',
    origin: window.location.origin,
  }) ?? ''
}

/** Keeps the latest callback in a ref so effects can call it without re-running on identity changes. */
function useLatestCallback<T extends (...args: never[]) => void>(callback: T): T {
  const ref = useRef(callback)
  useEffect(() => {
    ref.current = callback
  }, [callback])
  return useCallback(((...args: Parameters<T>) => ref.current(...args)) as T, [])
}

interface TrackedExternalPlayerProps {
  item: ExperimentDisplayVideoItem
  variant: 'long' | 'short'
  trackingEnabled: boolean
  watchThresholdMs?: number
  onWatchThreshold: () => void
  /** A cumulative watch-time report of the viewing (`watchEventMetadata` turns it into event metadata). */
  onWatchComplete: (report: WatchReport) => void
  onUnavailable: (reason: string) => void
}

function youtubePlaybackError(code: number): string {
  if (code === 2) return 'invalid-youtube-video-id'
  if (code === 5) return 'youtube-html5-player-error'
  if (code === 100) return 'youtube-video-not-found-or-private'
  if (code === 101 || code === 150) return 'youtube-embedding-disabled'
  if (code === 153) return 'youtube-player-configuration-error'
  return `youtube-player-error-${code}`
}

function TrackedYouTubePlayer({
  item,
  variant,
  trackingEnabled,
  watchThresholdMs,
  onWatchThreshold,
  onWatchComplete,
  onUnavailable,
}: TrackedExternalPlayerProps) {
  const t = useParticipantStrings()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const { onPlaying, onNotPlaying, onDuration } = usePlaybackWatchTime({
    videoId: item.id,
    enabled: trackingEnabled,
    thresholdMs: watchThresholdMs ?? IMPLICIT_WATCH_THRESHOLD_MS,
    durationSeconds: item.durationSeconds,
    onThreshold: onWatchThreshold,
    onComplete: onWatchComplete,
  })
  // onUnavailable changes identity whenever the participant assignment resolves;
  // reading it through a ref keeps the player alive across those renders.
  const reportUnavailable = useLatestCallback(onUnavailable)
  const embedSrc = externalEmbedUrl(item)

  useEffect(() => {
    if (!embedSrc) return
    let cancelled = false
    let player: YouTubePlayer | null = null
    loadYouTubeIframeApi()
      .then((api) => {
        if (cancelled || !iframeRef.current) return
        player = new api.Player(iframeRef.current, {
          events: {
            onReady: (event) => {
              event.target.mute()
              event.target.playVideo()
            },
            // Buffering (also after a seek), paused, ended, cued: not watching.
            onStateChange: (event) => {
              if (event.data === api.PlayerState.PLAYING) {
                onDuration(event.target.getDuration?.() ?? 0)
                onPlaying()
              } else {
                onNotPlaying()
              }
            },
            onError: (event) => {
              onNotPlaying()
              reportUnavailable(youtubePlaybackError(event.data))
            },
          },
        })
      })
      .catch(() => {
        /* The embed remains usable when playback tracking is blocked. */
      })

    return () => {
      cancelled = true
      onNotPlaying()
      player?.destroy()
    }
  }, [embedSrc, item.id, onDuration, onNotPlaying, onPlaying, reportUnavailable])

  useEffect(() => {
    if (!embedSrc) reportUnavailable('invalid-youtube-video-id')
  }, [embedSrc, reportUnavailable])

  if (!embedSrc) {
    return (
      <div className={playerClassName(variant)}>
        <div className="external-player__state">
          <strong>{t.player.unavailable}</strong>
          <span>{t.player.cannotPlay}</span>
        </div>
      </div>
    )
  }

  return (
    <div className={playerClassName(variant)}>
      <iframe
        ref={iframeRef}
        src={embedSrc}
        title={item.title}
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
      />
    </div>
  )
}

function TrackedDirectVideo({
  item,
  variant,
  trackingEnabled,
  watchThresholdMs,
  onWatchThreshold,
  onWatchComplete,
  onUnavailable,
}: TrackedExternalPlayerProps) {
  const { onNotPlaying, mediaHandlers } = usePlaybackWatchTime({
    videoId: item.id,
    enabled: trackingEnabled,
    thresholdMs: watchThresholdMs ?? IMPLICIT_WATCH_THRESHOLD_MS,
    durationSeconds: item.durationSeconds,
    onThreshold: onWatchThreshold,
    onComplete: onWatchComplete,
  })

  return (
    <div className={playerClassName(variant)}>
      <video
        src={item.streamUrl ?? undefined}
        controls
        playsInline
        autoPlay
        muted
        {...mediaHandlers}
        onError={() => {
          onNotPlaying()
          onUnavailable('direct-video-load-error')
        }}
      />
    </div>
  )
}

function TrackedPlatformVideo({
  item,
  variant,
  trackingEnabled,
  watchThresholdMs,
  onWatchThreshold,
  onWatchComplete,
  onUnavailable,
}: TrackedExternalPlayerProps) {
  const t = useParticipantStrings()
  const [video, setVideo] = useState<VideoFull | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const reportUnavailable = useLatestCallback(onUnavailable)
  const { onNotPlaying, mediaHandlers } = usePlaybackWatchTime({
    videoId: item.id,
    enabled: trackingEnabled && Boolean(video),
    thresholdMs: watchThresholdMs ?? IMPLICIT_WATCH_THRESHOLD_MS,
    durationSeconds: video?.durationSec ?? item.durationSeconds,
    onThreshold: onWatchThreshold,
    onComplete: onWatchComplete,
  })

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(false)
    getVideo(item.id)
      .then((loaded) => {
        if (!cancelled) setVideo(loaded)
      })
      .catch(() => {
        if (!cancelled) setLoadError(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      onNotPlaying()
    }
  }, [item.id, onNotPlaying])

  useEffect(() => {
    if (loadError) reportUnavailable('platform-video-load-error')
  }, [loadError, reportUnavailable])

  if (loading) {
    return (
      <div className={playerClassName(variant)}>
        <div className="external-player__state"><Spinner size={32} label={t.player.loading} /><span>{t.player.loading}</span></div>
      </div>
    )
  }
  if (loadError || !video?.streamUrl) {
    return (
      <div className={playerClassName(variant)}>
        <div className="external-player__state"><strong>{t.player.unavailable}</strong><span>{t.player.loadFailed}</span></div>
      </div>
    )
  }

  return (
    <div className={playerClassName(variant)}>
      <video
        src={video.streamUrl}
        poster={video.thumbnailUrl ?? undefined}
        controls
        playsInline
        autoPlay
        muted
        {...mediaHandlers}
        onError={() => {
          onNotPlaying()
          onUnavailable('platform-video-playback-error')
        }}
      />
    </div>
  )
}

export function ExternalVideoPlayer(props: TrackedExternalPlayerProps) {
  const { item } = props
  if (!item.playable) {
    return <UnsupportedExternalPlayer {...props} reason="video-marked-unplayable" />
  }
  if (item.source === 'youtube' && item.embedUrl) return <TrackedYouTubePlayer key={item.id} {...props} />

  if (item.source === 'directUrl' && item.streamUrl) {
    return <TrackedDirectVideo key={item.id} {...props} />
  }

  if (item.source === 'platform') return <TrackedPlatformVideo key={item.id} {...props} />

  return <UnsupportedExternalPlayer {...props} reason="unsupported-video-source" />
}

function UnsupportedExternalPlayer({
  item,
  variant,
  onUnavailable,
  reason,
}: TrackedExternalPlayerProps & { reason: string }) {
  const t = useParticipantStrings()
  // The raw dataset line is for the researcher's preview only.
  const { researcher } = useExperimentParticipant()
  const reportUnavailable = useLatestCallback(onUnavailable)
  useEffect(() => {
    reportUnavailable(reason)
  }, [item.id, reason, reportUnavailable])

  return (
    <div className={playerClassName(variant)}>
      <div className="external-player__state">
        <strong>{t.player.unavailable}</strong>
        <span>{t.player.noFeedbackNeeded}</span>
        {researcher && <code>{item.raw}</code>}
      </div>
    </div>
  )
}
