import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getVideo } from '../../api/endpoints.ts'
import type { VideoFull } from '../../api/types.ts'
import EmptyState from '../../components/EmptyState.tsx'
import ExperimentFeedbackPanel from '../../components/ExperimentFeedbackPanel.tsx'
import Spinner from '../../components/Spinner.tsx'
import {
  experimentFeedbackRequirementMessage,
  feedbackForVideo,
  isExperimentFeedbackComplete,
  patchFeedbackForVideo,
  requiredFeedbackTypes,
  useFeedbackNavigationGuard,
  type ExperimentFeedbackStatus,
} from '../../lib/experimentFeedback.ts'
import { useCompletedVideoSet, useExperimentParticipant, useExperimentRecorder } from '../../lib/experimentParticipant.ts'
import { impressionInteractionId, isStoredDatasetMode, type ExperimentDisplayVideoItem, type ExperimentDraft } from '../../lib/experiments.ts'
import { useParticipantLanguage, useParticipantStrings } from '../../lib/i18n/participant.ts'
import { IMPLICIT_WATCH_THRESHOLD_MS, usePlaybackWatchTime, watchEventMetadata, watchThresholdForDuration, type WatchReport } from '../../lib/watchTime.ts'
import { warmupWatchRequirementMs } from '../../lib/experimentContract.ts'
import { ChevronIcon } from '../watch/icons.tsx'
import { PAGE_CSS } from './ExperimentStyles.ts'
import AllVideosWatched from './AllVideosWatched.tsx'
import GuardNotice from './GuardNotice.tsx'
import { ExternalVideoPlayer } from './players.tsx'
import { playerClassName, useGuardNotice } from './shared.ts'

/**
 * Fixed video sequence (warm-up before the recommendations, or the collection
 * phase of a training study). Videos the participant completed on an earlier
 * visit (server progress, contract C12) are skipped. The warm-up's minimum
 * watch time is capped by the video's duration (a 20 s video never requires
 * 30 s), and counts only while the video plays in a visible, focused page.
 */
export default function MandatoryWarmupPhase({
  experiment,
  videoIds: configuredVideoIds,
  externalItems,
  rowDurations,
  phase = 'warmup',
  onComplete,
}: {
  experiment: ExperimentDraft
  videoIds: string[]
  externalItems: ExperimentDisplayVideoItem[]
  /** The study rows' `durationSeconds` by video id (the server caps the watch requirement with them). */
  rowDurations?: ReadonlyMap<string, number>
  phase?: 'warmup' | 'collection'
  onComplete: () => void
}) {
  const t = useParticipantStrings()
  const language = useParticipantLanguage()
  const participant = useExperimentParticipant()
  const completed = useCompletedVideoSet(participant)
  const videoIds = useMemo(
    () => configuredVideoIds.filter((videoId) => !completed.has(videoId)),
    [completed, configuredVideoIds],
  )
  const recordExperimentEvent = useExperimentRecorder(experiment, participant)
  const [activeIndex, setActiveIndex] = useState(0)
  const [feedbackByVideo, setFeedbackByVideo] = useState<Record<string, ExperimentFeedbackStatus>>({})
  const [platformVideo, setPlatformVideo] = useState<VideoFull | null>(null)
  const [platformLoading, setPlatformLoading] = useState(false)
  const [platformError, setPlatformError] = useState(false)
  const [platformAttempt, setPlatformAttempt] = useState(0)
  const seenImpressions = useRef<Set<string>>(new Set())
  const unavailableEvents = useRef<Set<string>>(new Set())
  const activeId = videoIds[activeIndex] ?? ''
  // Recorded positions are the video's place in the configured sequence, stable across resumes
  // (the list shown leaves out the videos completed on an earlier visit).
  const configuredPosition = Math.max(1, configuredVideoIds.indexOf(activeId) + 1)
  const configuredTotal = configuredVideoIds.length
  const externalById = useMemo(() => new Map(externalItems.map((item) => [item.id, item])), [externalItems])
  const externalItem = externalById.get(activeId) ?? null
  const isWarmup = phase === 'warmup'
  // The steps the server requires (STUDY_COMPLETION): a warm-up video adds the
  // watch requirement; a study without configured feedback requires it alone.
  const feedbackExperiment = useMemo<ExperimentDraft>(
    () => ({ ...experiment, feedbackTypes: requiredFeedbackTypes(experiment, { warmup: isWarmup }) }),
    [experiment, isWarmup],
  )
  const requiresImplicit = feedbackExperiment.feedbackTypes.includes('implicit')
  const activeFeedback = feedbackForVideo(feedbackByVideo, activeId)
  const feedbackComplete = isExperimentFeedbackComplete(feedbackExperiment, activeFeedback)
  const feedbackRequirementMessage = experimentFeedbackRequirementMessage(feedbackExperiment, activeFeedback, t, language)
  const title = externalItem?.title ?? platformVideo?.title ?? t.study.videoFallbackTitle(activeIndex + 1)
  const source = externalItem?.source ?? 'platform'
  const sourceId = externalItem?.sourceId ?? activeId
  const progressPct = Math.round(((activeIndex + 1) / Math.max(1, videoIds.length)) * 100)
  const phaseName = isWarmup ? 'warmup' : 'collection'
  // The server's rule (contract `warmupWatchRequirementMs`): the warm-up minimum, never below the implicit threshold when implicit feedback is configured.
  const requestedWatchMs = isWarmup ? warmupWatchRequirementMs(experiment.warmupMinWatchSeconds, experiment.feedbackTypes) : IMPLICIT_WATCH_THRESHOLD_MS
  const studyRowDurationSeconds = rowDurations?.get(activeId) || 0
  const knownDurationSeconds = externalItem?.durationSeconds || studyRowDurationSeconds || platformVideo?.durationSec || 0
  const requiredWatchSeconds = Math.max(1, Math.round(watchThresholdForDuration(requestedWatchMs, knownDurationSeconds * 1000) / 1000))
  const feedbackHint = isWarmup
    ? `${t.phase.warmupHint(requiredWatchSeconds)} ${t.phase.realTimeHint}`
    : requiresImplicit
      ? t.phase.watchBrieflyHint
      : t.phase.feedbackHint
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
        rank: configuredPosition,
        metadata: {
          phase: phaseName,
          studyPosition: configuredPosition,
          studyTotal: configuredTotal,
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
      configuredPosition,
      configuredTotal,
      experiment.trainingVideoSelection,
      experiment.videoFormat,
      isWarmup,
      participant.algorithmId,
      phaseName,
      recordExperimentEvent,
      source,
      sourceId,
      title,
    ],
  )
  const markActiveUnavailableRef = useRef(markActiveUnavailable)
  useEffect(() => {
    markActiveUnavailableRef.current = markActiveUnavailable
  }, [markActiveUnavailable])

  const recordWarmupWatch = useCallback(
    (report: WatchReport) => {
      recordExperimentEvent({
        videoId: activeId,
        eventType: 'watch_time',
        watchTimeMs: report.watchTimeMs,
        algorithmId: participant.algorithmId,
        rank: configuredPosition,
        metadata: {
          phase: phaseName,
          studyPosition: configuredPosition,
          studyTotal: configuredTotal,
          selection: isWarmup ? 'predefined' : experiment.trainingVideoSelection,
          ...(isWarmup ? {
            warmupPosition: configuredPosition,
            warmupTotal: configuredTotal,
          } : {}),
          format: experiment.videoFormat,
          source,
          sourceId,
          title,
          feedbackType: 'implicit',
          ...watchEventMetadata(report),
        },
      })
    },
    [
      activeId,
      configuredPosition,
      configuredTotal,
      experiment.trainingVideoSelection,
      experiment.videoFormat,
      isWarmup,
      participant.algorithmId,
      phaseName,
      recordExperimentEvent,
      source,
      sourceId,
      title,
    ],
  )

  // A video that is not an external item is a platform video of a stored dataset (existing or platform study).
  const platformDataset = isStoredDatasetMode(experiment.datasetMode)
  const { onNotPlaying: onPlatformNotPlaying, mediaHandlers: platformMediaHandlers } = usePlaybackWatchTime({
    videoId: platformDataset && !externalItem ? activeId : '',
    enabled: platformDataset && !externalItem && Boolean(platformVideo) && requiresImplicit,
    thresholdMs: requestedWatchMs,
    // The study row's duration wins over the platform's (the server caps with the row, contract `watchRequirementDurationMs`).
    durationSeconds: studyRowDurationSeconds || platformVideo?.durationSec,
    onThreshold: () => patchActiveFeedback({ implicit: true }),
    onComplete: recordWarmupWatch,
  })

  useEffect(() => {
    if (!platformDataset || !activeId || externalItem) {
      setPlatformVideo(null)
      setPlatformError(false)
      return
    }
    let cancelled = false
    setPlatformLoading(true)
    setPlatformError(false)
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
      .catch(() => {
        if (!cancelled) {
          setPlatformError(true)
          markActiveUnavailableRef.current('platform-video-load-error')
        }
      })
      .finally(() => {
        if (!cancelled) setPlatformLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeId, externalItem, platformAttempt, platformDataset])

  useEffect(() => {
    if (!participant.ready || !activeId || seenImpressions.current.has(activeId)) return
    if (!platformVideo && !externalItem) return
    seenImpressions.current.add(activeId)
    recordExperimentEvent({
      // A fixed sequence has no slate: one impression per (phase, video, position).
      interactionId: impressionInteractionId({ participantId: participant.userId, slateId: phaseName, videoId: activeId, position: configuredPosition }),
      videoId: activeId,
      eventType: 'impression',
      algorithmId: participant.algorithmId,
      rank: configuredPosition,
      // No ranking: the phase names the set (API-CONTRACT.md "Participant events").
      recommendationSetId: phaseName,
      recommendedVideos: [],
      metadata: {
        phase: phaseName,
        studyPosition: configuredPosition,
        studyTotal: configuredTotal,
        selection: isWarmup ? 'predefined' : experiment.trainingVideoSelection,
        ...(isWarmup ? {
          warmupPosition: configuredPosition,
          warmupTotal: configuredTotal,
        } : {}),
        format: experiment.videoFormat,
        source,
        sourceId,
        title,
      },
    })
  }, [
    activeId,
    configuredPosition,
    configuredTotal,
    experiment.datasetMode,
    experiment.trainingVideoSelection,
    experiment.videoFormat,
    externalItem,
    isWarmup,
    participant.algorithmId,
    participant.ready,
    participant.userId,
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
      watchThresholdMs={requestedWatchMs}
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
        {...platformMediaHandlers}
        onError={() => {
          onPlatformNotPlaying()
          markActiveUnavailable('platform-video-playback-error')
        }}
      />
    </div>
  ) : (
    <div className={playerClassName(experiment.videoFormat)}>
      <div className="external-player__state">
        {platformLoading ? <Spinner size={36} label={t.player.loading} /> : (
          <>
            <strong>{platformError ? t.player.loadFailed : t.phase.videoUnavailable}</strong>
            {platformError && <button type="button" className="btn" onClick={() => setPlatformAttempt((value) => value + 1)}>{t.common.tryAgain}</button>}
          </>
        )}
      </div>
    </div>
  )

  const progressLabel = isWarmup
    ? t.phase.warmupCounter(activeIndex + 1, videoIds.length)
    : t.study.videoCounter(activeIndex + 1, videoIds.length)
  const progress = (
    <div className="shorts-meter">
      <div className="shorts-meter__track" role="progressbar" aria-label={progressLabel} aria-valuemin={0} aria-valuemax={videoIds.length} aria-valuenow={activeIndex + 1}>
        <div className="shorts-meter__fill" style={{ width: `${progressPct}%` }} />
      </div>
      <div className="shorts-meter__label">
        <span>{progressLabel}</span>
      </div>
    </div>
  )
  const lastLabel = isWarmup
    ? t.phase.continueStudy
    : experiment.endFormEnabled && experiment.questions.length > 0
      ? t.phase.continueToQuestions
      : t.phase.completeStudy
  const continueLabel = activeIndex >= videoIds.length - 1 ? lastLabel : t.common.continue

  const feedbackPanel = (
    <ExperimentFeedbackPanel
      experiment={feedbackExperiment}
      videoId={activeId}
      title={title}
      algorithmId={participant.algorithmId}
      rank={configuredPosition}
      format={experiment.videoFormat}
      source={source}
      sourceId={sourceId}
      status={activeFeedback}
      onStatusChange={patchActiveFeedback}
      onRecord={(input) => recordExperimentEvent({
        ...input,
        metadata: {
          phase: phaseName,
          studyPosition: configuredPosition,
          studyTotal: configuredTotal,
          selection: isWarmup ? 'predefined' : experiment.trainingVideoSelection,
          ...(isWarmup ? {
            warmupPosition: configuredPosition,
            warmupTotal: configuredTotal,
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
    return <EmptyState title={t.study.joinErrorTitle} message={participant.assignmentError} />
  }
  if (videoIds.length === 0) return <AllVideosWatched onContinue={onComplete} />
  if (!participant.ready) {
    return <div className="page-fallback" role="status"><Spinner size={40} label={t.study.preparing} /><span>{t.study.preparing}</span></div>
  }

  if (experiment.videoFormat === 'short') {
    return (
      <div className="shorts-experiment">
        <style>{PAGE_CSS}</style>
        <div className="shorts-stage">
          <div className="shorts-frame">{player}</div>
          <div className="shorts-rail" aria-label={t.study.controlsLabel}>
            <button type="button" className="shorts-action" onClick={goPrevious} disabled={activeIndex === 0} aria-label={t.study.previousVideo}>
              <ChevronIcon up size={22} />
              <span>{t.common.previous}</span>
            </button>
            <button type="button" className="shorts-action" onClick={continueWarmup} aria-label={continueLabel}>
              <ChevronIcon size={22} />
              <span>{t.common.next}</span>
            </button>
          </div>
        </div>
        <aside className="shorts-study" aria-label={t.study.detailsLabel}>
          <div className="shorts-study__eyebrow">{isWarmup ? t.phase.warmupEyebrow : t.phase.studyEyebrow}</div>
          <h1>{title}</h1>
          <p className="muted" style={{ marginTop: 8 }}>{feedbackHint}</p>
          {progress}
          {feedbackPanel}
          <GuardNotice notice={guardNotice} />
          <div className="shorts-footer">
            <button type="button" className="btn btn-primary" onClick={continueWarmup}>
              {continueLabel}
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
        <div className="external-actions" aria-label={t.study.controlsLabel}>
          <button type="button" className="btn" onClick={goPrevious} disabled={activeIndex === 0}>{t.common.previous}</button>
          <button type="button" className="btn btn-primary" onClick={continueWarmup}>
            {continueLabel}
          </button>
        </div>
      </main>
      <aside className="external-sidebar">
        <section className="external-panel" aria-label={t.study.detailsLabel}>
          <div className="shorts-study__eyebrow">{isWarmup ? t.phase.warmupEyebrow : t.phase.progressEyebrow}</div>
          <h2>{experiment.name}</h2>
          {progress}
        </section>
      </aside>
    </div>
  )
}
