import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getVideo, postView } from '../../api/endpoints.ts'
import type { VideoFull } from '../../api/types.ts'
import EmptyState from '../../components/EmptyState.tsx'
import ExperimentFeedbackPanel from '../../components/ExperimentFeedbackPanel.tsx'
import Spinner from '../../components/Spinner.tsx'
import {
  experimentFeedbackRequirementMessage,
  feedbackForVideo,
  isExperimentFeedbackComplete,
  patchFeedbackForVideo,
  useFeedbackNavigationGuard,
  type ExperimentFeedbackStatus,
} from '../../lib/experimentFeedback.ts'
import { useExperimentParticipant, useExperimentRecorder } from '../../lib/experimentParticipant.ts'
import type { ExperimentDisplayVideoItem, ExperimentDraft, FeedbackType } from '../../lib/experiments.ts'
import { IMPLICIT_WATCH_THRESHOLD_MS, usePlaybackWatchTime } from '../../lib/watchTime.ts'
import { ChevronIcon } from '../watch/icons.tsx'
import { PAGE_CSS } from './ExperimentStyles.ts'
import GuardNotice from './GuardNotice.tsx'
import { ExternalVideoPlayer } from './players.tsx'
import { errorMessage, playerClassName, useGuardNotice } from './shared.ts'

export default function MandatoryWarmupPhase({
  experiment,
  videoIds,
  externalItems,
  phase = 'warmup',
  onComplete,
}: {
  experiment: ExperimentDraft
  videoIds: string[]
  externalItems: ExperimentDisplayVideoItem[]
  phase?: 'warmup' | 'collection'
  onComplete: () => void
}) {
  const participant = useExperimentParticipant(experiment)
  const recordExperimentEvent = useExperimentRecorder(experiment, participant)
  const [activeIndex, setActiveIndex] = useState(0)
  const [feedbackByVideo, setFeedbackByVideo] = useState<Record<string, ExperimentFeedbackStatus>>({})
  const [platformVideo, setPlatformVideo] = useState<VideoFull | null>(null)
  const [platformLoading, setPlatformLoading] = useState(false)
  const [platformError, setPlatformError] = useState<string | null>(null)
  const [platformAttempt, setPlatformAttempt] = useState(0)
  const seenImpressions = useRef<Set<string>>(new Set())
  const unavailableEvents = useRef<Set<string>>(new Set())
  const activeId = videoIds[activeIndex] ?? ''
  const externalById = useMemo(() => new Map(externalItems.map((item) => [item.id, item])), [externalItems])
  const externalItem = externalById.get(activeId) ?? null
  const isWarmup = phase === 'warmup'
  const feedbackExperiment = useMemo<ExperimentDraft>(
    () => ({
      ...experiment,
      feedbackTypes: isWarmup
        ? Array.from(new Set<FeedbackType>([...experiment.feedbackTypes, 'implicit']))
        : experiment.feedbackTypes,
    }),
    [experiment, isWarmup],
  )
  const requiresImplicit = feedbackExperiment.feedbackTypes.includes('implicit')
  const activeFeedback = feedbackForVideo(feedbackByVideo, activeId)
  const feedbackComplete = isExperimentFeedbackComplete(feedbackExperiment, activeFeedback)
  const feedbackRequirementMessage = experimentFeedbackRequirementMessage(feedbackExperiment, activeFeedback)
  const title = externalItem?.title ?? platformVideo?.title ?? `Study video ${activeIndex + 1}`
  const source = externalItem?.source ?? 'platform'
  const sourceId = externalItem?.sourceId ?? activeId
  const progressPct = Math.round(((activeIndex + 1) / Math.max(1, videoIds.length)) * 100)
  const phaseName = isWarmup ? 'warmup' : 'collection'
  const feedbackHint = isWarmup
    ? `Watch at least ${experiment.warmupMinWatchSeconds} seconds and complete the required feedback.`
    : requiresImplicit
      ? 'Watch the video briefly and complete the required feedback.'
      : 'Complete the required feedback before continuing.'
  const { notice: guardNotice, show: showGuardNotice } = useGuardNotice(feedbackComplete)
  useFeedbackNavigationGuard(!feedbackComplete, feedbackRequirementMessage, showGuardNotice)

  const patchActiveFeedback = useCallback(
    (patch: Partial<ExperimentFeedbackStatus>) => {
      patchFeedbackForVideo(setFeedbackByVideo, activeId, patch)
    },
    [activeId],
  )

  const markActiveUnavailable = useCallback(
    (reason: string) => {
      if (!activeId) return
      patchFeedbackForVideo(setFeedbackByVideo, activeId, {
        unavailable: true,
        unavailableReason: reason,
      })
      if (unavailableEvents.current.has(activeId)) return
      unavailableEvents.current.add(activeId)
      recordExperimentEvent({
        videoId: activeId,
        eventType: 'video_unavailable',
        algorithmId: participant.algorithmId,
        rank: activeIndex + 1,
        metadata: {
          phase: phaseName,
          studyPosition: activeIndex + 1,
          studyTotal: videoIds.length,
          selection: isWarmup ? 'predefined' : experiment.trainingVideoSelection,
          format: experiment.videoFormat,
          source,
          sourceId,
          title,
          availabilityReason: reason,
        },
      })
    },
    [
      activeId,
      activeIndex,
      experiment.trainingVideoSelection,
      experiment.videoFormat,
      isWarmup,
      participant.algorithmId,
      phaseName,
      recordExperimentEvent,
      source,
      sourceId,
      title,
      videoIds.length,
    ],
  )
  const markActiveUnavailableRef = useRef(markActiveUnavailable)
  useEffect(() => {
    markActiveUnavailableRef.current = markActiveUnavailable
  }, [markActiveUnavailable])

  const recordWarmupWatch = useCallback(
    (watchTimeMs: number) => {
      recordExperimentEvent({
        videoId: activeId,
        eventType: 'watch_time',
        watchTimeMs,
        algorithmId: participant.algorithmId,
        rank: activeIndex + 1,
        metadata: {
          phase: phaseName,
          studyPosition: activeIndex + 1,
          studyTotal: videoIds.length,
          selection: isWarmup ? 'predefined' : experiment.trainingVideoSelection,
          ...(isWarmup ? {
            warmupPosition: activeIndex + 1,
            warmupTotal: videoIds.length,
          } : {}),
          format: experiment.videoFormat,
          source,
          sourceId,
          title,
          feedbackType: 'implicit',
        },
      })
    },
    [
      activeId,
      activeIndex,
      experiment.trainingVideoSelection,
      experiment.videoFormat,
      isWarmup,
      participant.algorithmId,
      phaseName,
      recordExperimentEvent,
      source,
      sourceId,
      title,
      videoIds.length,
    ],
  )

  const {
    onPlaying: onPlatformPlaying,
    onNotPlaying: onPlatformNotPlaying,
  } = usePlaybackWatchTime({
    videoId: experiment.datasetMode === 'existing' && !externalItem ? activeId : '',
    enabled: experiment.datasetMode === 'existing' && !externalItem && Boolean(platformVideo) && requiresImplicit,
    thresholdMs: isWarmup ? experiment.warmupMinWatchSeconds * 1000 : IMPLICIT_WATCH_THRESHOLD_MS,
    onThreshold: () => {
      patchActiveFeedback({ implicit: true })
      if (!participant.preview) {
        postView(activeId).catch(() => {
          /* View counting is best-effort. */
        })
      }
    },
    onComplete: recordWarmupWatch,
  })

  useEffect(() => {
    if (experiment.datasetMode !== 'existing' || !activeId || externalItem) {
      setPlatformVideo(null)
      setPlatformError(null)
      return
    }
    let cancelled = false
    setPlatformLoading(true)
    setPlatformError(null)
    setPlatformVideo(null)
    getVideo(activeId)
      .then((video) => {
        if (!cancelled) {
          setPlatformVideo(video)
          patchFeedbackForVideo(setFeedbackByVideo, activeId, {
            unavailable: false,
            unavailableReason: undefined,
          })
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setPlatformError(errorMessage(error))
          markActiveUnavailableRef.current('platform-video-load-error')
        }
      })
      .finally(() => {
        if (!cancelled) setPlatformLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeId, experiment.datasetMode, externalItem, platformAttempt])

  useEffect(() => {
    if (!participant.ready || !activeId || seenImpressions.current.has(activeId)) return
    if (!platformVideo && !externalItem) return
    seenImpressions.current.add(activeId)
    recordExperimentEvent({
      videoId: activeId,
      eventType: 'impression',
      algorithmId: participant.algorithmId,
      rank: activeIndex + 1,
      recommendedVideos: [],
      metadata: {
        phase: phaseName,
        studyPosition: activeIndex + 1,
        studyTotal: videoIds.length,
        selection: isWarmup ? 'predefined' : experiment.trainingVideoSelection,
        ...(isWarmup ? {
          warmupPosition: activeIndex + 1,
          warmupTotal: videoIds.length,
        } : {}),
        format: experiment.videoFormat,
        source,
        sourceId,
        title,
      },
    })
  }, [
    activeId,
    activeIndex,
    experiment.datasetMode,
    experiment.trainingVideoSelection,
    experiment.videoFormat,
    externalItem,
    isWarmup,
    participant.algorithmId,
    participant.ready,
    phaseName,
    platformVideo,
    recordExperimentEvent,
    source,
    sourceId,
    title,
    videoIds.length,
  ])

  function goPrevious() {
    if (!feedbackComplete) {
      showGuardNotice(feedbackRequirementMessage)
      return
    }
    setActiveIndex((index) => Math.max(0, index - 1))
  }

  function continueWarmup() {
    if (!feedbackComplete) {
      showGuardNotice(feedbackRequirementMessage)
      return
    }
    if (activeIndex >= videoIds.length - 1) {
      onComplete()
      return
    }
    setActiveIndex((index) => Math.min(videoIds.length - 1, index + 1))
  }

  const player = externalItem ? (
    <ExternalVideoPlayer
      item={externalItem}
      variant={experiment.videoFormat}
      trackingEnabled={requiresImplicit}
      watchThresholdMs={isWarmup ? experiment.warmupMinWatchSeconds * 1000 : IMPLICIT_WATCH_THRESHOLD_MS}
      onWatchThreshold={() => patchActiveFeedback({ implicit: true })}
      onWatchComplete={recordWarmupWatch}
      onUnavailable={markActiveUnavailable}
    />
  ) : platformVideo?.streamUrl ? (
    <div className={playerClassName(experiment.videoFormat)}>
      <video
        key={platformVideo.streamUrl}
        src={platformVideo.streamUrl}
        poster={platformVideo.thumbnailUrl ?? undefined}
        controls
        autoPlay
        muted
        playsInline
        onPlaying={onPlatformPlaying}
        onPause={onPlatformNotPlaying}
        onWaiting={onPlatformNotPlaying}
        onEnded={onPlatformNotPlaying}
        onError={() => {
          onPlatformNotPlaying()
          markActiveUnavailable('platform-video-playback-error')
        }}
      />
    </div>
  ) : (
    <div className={playerClassName(experiment.videoFormat)}>
      <div className="external-player__state">
        {platformLoading ? <Spinner size={36} /> : (
          <>
            <strong>{platformError ?? 'Warmup video unavailable'}</strong>
            {platformError && <button type="button" className="btn" onClick={() => setPlatformAttempt((value) => value + 1)}>Retry</button>}
          </>
        )}
      </div>
    </div>
  )

  const progress = (
    <div className="shorts-meter">
      <div className="shorts-meter__track" aria-hidden="true">
        <div className="shorts-meter__fill" style={{ width: `${progressPct}%` }} />
      </div>
      <div className="shorts-meter__label">
        <span>{isWarmup ? 'Warmup' : 'Video'} {activeIndex + 1}</span>
        <span>{videoIds.length}</span>
      </div>
    </div>
  )

  const feedbackPanel = (
    <ExperimentFeedbackPanel
      experiment={feedbackExperiment}
      videoId={activeId}
      title={title}
      algorithmId={participant.algorithmId}
      rank={activeIndex + 1}
      format={experiment.videoFormat}
      source={source}
      sourceId={sourceId}
      status={activeFeedback}
      onStatusChange={patchActiveFeedback}
      onRecord={(input) => recordExperimentEvent({
        ...input,
        metadata: {
          phase: phaseName,
          studyPosition: activeIndex + 1,
          studyTotal: videoIds.length,
          selection: isWarmup ? 'predefined' : experiment.trainingVideoSelection,
          ...(isWarmup ? {
            warmupPosition: activeIndex + 1,
            warmupTotal: videoIds.length,
          } : {}),
          ...input.metadata,
        },
      })}
    />
  )

  // Nothing is shown until the server assignment exists: feedback given before
  // that point could not be attributed to an arm, and the panel must never
  // claim it was saved.
  if (participant.assignmentError) {
    return <EmptyState title="Could not prepare the study" message={participant.assignmentError} />
  }
  if (!participant.ready) {
    return <div className="page-fallback" role="status"><Spinner size={40} /><span>Preparing your study session…</span></div>
  }

  if (experiment.videoFormat === 'short') {
    return (
      <div className="shorts-experiment">
        <style>{PAGE_CSS}</style>
        <div className="shorts-stage">
          <div className="shorts-frame">{player}</div>
          <div className="shorts-rail">
            <button type="button" className="shorts-action" onClick={goPrevious} disabled={activeIndex === 0} aria-label="Previous video">
              <ChevronIcon up size={22} />
              <span>Prev</span>
            </button>
            <button type="button" className="shorts-action" onClick={continueWarmup} aria-label="Continue">
              <ChevronIcon size={22} />
              <span>Next</span>
            </button>
          </div>
        </div>
        <aside className="shorts-study">
          <div className="shorts-study__eyebrow">{isWarmup ? 'Initial preference phase' : 'Study video'}</div>
          <h1>{title}</h1>
          <p className="muted" style={{ marginTop: 8 }}>{feedbackHint}</p>
          {progress}
          {feedbackPanel}
          <GuardNotice notice={guardNotice} />
          <div className="shorts-footer">
            <button type="button" className="btn btn-primary" onClick={continueWarmup}>
              {activeIndex >= videoIds.length - 1
                ? isWarmup
                  ? 'Continue study'
                  : experiment.endFormEnabled && experiment.questions.length > 0
                    ? 'Continue to final questions'
                    : 'Complete study'
                : 'Continue'}
            </button>
          </div>
        </aside>
      </div>
    )
  }

  return (
    <div className="external-study">
      <style>{PAGE_CSS}</style>
      <main className="external-main">
        {player}
        <h1 className="external-title">{title}</h1>
        <div className="external-subtitle">{feedbackHint}</div>
        {feedbackPanel}
        <GuardNotice notice={guardNotice} />
        <div className="external-actions">
          <button type="button" className="btn" onClick={goPrevious} disabled={activeIndex === 0}>Previous</button>
          <button type="button" className="btn btn-primary" onClick={continueWarmup}>
            {activeIndex >= videoIds.length - 1
              ? isWarmup
                ? 'Continue study'
                : experiment.endFormEnabled && experiment.questions.length > 0
                  ? 'Continue to final questions'
                  : 'Complete study'
              : 'Continue'}
          </button>
        </div>
      </main>
      <aside className="external-sidebar">
        <section className="external-panel">
          <div className="shorts-study__eyebrow">{isWarmup ? 'Initial preference phase' : 'Study progress'}</div>
          <h2>{experiment.name}</h2>
          <div className="shorts-code">Code {experiment.code}</div>
          {progress}
        </section>
      </aside>
    </div>
  )
}
