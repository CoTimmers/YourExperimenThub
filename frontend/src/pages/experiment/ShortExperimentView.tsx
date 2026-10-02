import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { getVideo } from '../../api/endpoints.ts'
import type { VideoCard, VideoFull } from '../../api/types.ts'
import Avatar from '../../components/Avatar.tsx'
import EmptyState from '../../components/EmptyState.tsx'
import ExperimentFeedbackPanel from '../../components/ExperimentFeedbackPanel.tsx'
import Spinner from '../../components/Spinner.tsx'
import {
  experimentFeedbackRequirementMessage,
  feedbackForVideo,
  isExperimentFeedbackComplete,
  requiredFeedbackTypes,
  patchFeedbackForVideo,
  useFeedbackNavigationGuard,
  type ExperimentFeedbackStatus,
} from '../../lib/experimentFeedback.ts'
import { useCompletedVideoSet, useExperimentParticipant, useExperimentRecorder, useSkippedVideoSet } from '../../lib/experimentParticipant.ts'
import { RANKING_LIMITS } from '../../lib/experimentContract.ts'
import {
  experimentWarmupVideoIds,
  impressionInteractionId,
  type ExperimentDisplayVideoItem,
  type ExperimentDraft,
} from '../../lib/experiments.ts'
import { formatCompactCount, formatTimeAgo, useParticipantLanguage, useParticipantStrings } from '../../lib/i18n/participant.ts'
import { useStudySlate } from '../../lib/useExperimentRanking.ts'
import { IMPLICIT_WATCH_THRESHOLD_MS, usePlaybackWatchTime, watchEventMetadata } from '../../lib/watchTime.ts'
import { ChevronIcon } from '../watch/icons.tsx'
import AllVideosWatched from './AllVideosWatched.tsx'
import NoPlayableVideosLeft from './NoPlayableVideosLeft.tsx'
import { PAGE_CSS } from './ExperimentStyles.ts'
import GuardNotice from './GuardNotice.tsx'
import RankingDiagnostics from './RankingDiagnostics.tsx'
import RankingRetry from './RankingRetry.tsx'
import { metadataNumber, orderByRecommendationRank, remainingStudyVideos, useGuardNotice } from './shared.ts'

/** The study's platform videos as cards: title, channel and counts from the study's video table (a fixed snapshot). */
function platformDatasetCards(items: ExperimentDisplayVideoItem[]): VideoCard[] {
  return items.filter((item) => item.playable).map((item) => ({
    id: item.id,
    title: item.title,
    thumbnailUrl: item.thumbnailUrl,
    durationSec: item.durationSeconds,
    viewCount: metadataNumber(item.viewCount) ?? 0,
    publishedAt: item.publishedAt,
    channel: {
      id: item.channelTitle || 'research-dataset',
      handle: 'research-dataset',
      displayName: item.channelTitle || '',
      avatarColor: '#6b7280',
    },
  }))
}

/**
 * Short-video study over the platform videos of an existing dataset. One
 * server slate (contract C13) orders the videos the participant has not
 * completed; every impression carries that slate's id and is recorded once
 * per (slate, video, position). Nothing of the platform's social layer is
 * shown or written: counts come from the study's video table (never the live
 * counters other participants change), and no platform reaction or view is
 * recorded — the study's feedback is the only signal.
 */
export default function ShortExperimentView({
  experiment,
  datasetItems = [],
  onComplete,
}: {
  experiment: ExperimentDraft
  datasetItems?: ExperimentDisplayVideoItem[]
  onComplete: () => void
}) {
  const t = useParticipantStrings()
  const language = useParticipantLanguage()
  const participant = useExperimentParticipant()
  const completed = useCompletedVideoSet(participant)
  const skipped = useSkippedVideoSet(participant)
  const [activeIndex, setActiveIndex] = useState(0)
  const [video, setVideo] = useState<VideoFull | null>(null)
  const [videoLoading, setVideoLoading] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const videoSeq = useRef(0)
  const recordExperimentEvent = useExperimentRecorder(experiment, participant)
  const seenImpressions = useRef<Set<string>>(new Set())
  const unavailableEvents = useRef<Set<string>>(new Set())
  const algorithmId = participant.algorithmId
  const [feedbackByVideo, setFeedbackByVideo] = useState<Record<string, ExperimentFeedbackStatus>>({})
  // A study without configured feedback requires the watch threshold (the server completion rule).
  const requiresImplicit = requiredFeedbackTypes(experiment).includes('implicit')

  const warmupIdSet = useMemo(() => new Set(experimentWarmupVideoIds(experiment)), [experiment])
  const cards = useMemo(
    () => platformDatasetCards(datasetItems).filter((card) => !warmupIdSet.has(card.id)),
    [datasetItems, warmupIdSet],
  )
  const { remaining, target, done } = useMemo(
    () => remainingStudyVideos(cards, completed, experiment.interactionDepth, (card) => card.id, skipped),
    [cards, completed, experiment.interactionDepth, skipped],
  )
  const slateInput = useMemo(() => participant.ready && remaining.length > 0 && target - done > 0 ? {
    code: experiment.code,
    preview: participant.preview,
    participantId: participant.userId,
    algorithmId: participant.preview ? participant.algorithmId : '',
    limit: Math.min(RANKING_LIMITS.maxCandidates, remaining.length),
    localOrder: remaining.map((card) => card.id),
  } : null, [done, experiment.code, participant.algorithmId, participant.preview, participant.ready, participant.userId, remaining, target])
  const { slate, loading: rankingLoading, failed: rankingFailed, retry: retryRanking } = useStudySlate(slateInput)
  const displayCards = useMemo(() => (
    orderByRecommendationRank(remaining, slate?.videoIds ?? [], (card) => card.id).slice(0, Math.max(0, target - done))
  ), [done, remaining, slate, target])
  const activeCard = displayCards[activeIndex] ?? null
  const shownSlate = useMemo(
    () => displayCards.map((card) => ({ videoId: card.id, title: card.title })),
    [displayCards],
  )
  const activeFeedback = activeCard ? feedbackForVideo(feedbackByVideo, activeCard.id) : {}
  const feedbackComplete = activeCard ? isExperimentFeedbackComplete(experiment, activeFeedback) : true
  const feedbackRequirementMessage = experimentFeedbackRequirementMessage(experiment, activeFeedback, t, language)
  const { notice: guardNotice, show: showGuardNotice } = useGuardNotice(feedbackComplete)
  useFeedbackNavigationGuard(Boolean(activeCard && !feedbackComplete), feedbackRequirementMessage, showGuardNotice)

  const patchActiveFeedback = useCallback(
    (patch: Partial<ExperimentFeedbackStatus>) => {
      if (activeCard) patchFeedbackForVideo(setFeedbackByVideo, activeCard.id, patch)
    },
    [activeCard],
  )
  const markActiveUnavailable = useCallback(
    (reason: string) => {
      if (!activeCard) return
      patchFeedbackForVideo(setFeedbackByVideo, activeCard.id, {
        unavailable: true,
        unavailableReason: reason,
      })
      if (unavailableEvents.current.has(activeCard.id)) return
      unavailableEvents.current.add(activeCard.id)
      recordExperimentEvent({
        videoId: activeCard.id,
        eventType: 'video_unavailable',
        algorithmId,
        rank: activeIndex + 1,
        metadata: {
          phase: 'recommendation',
          format: 'short',
          source: 'platform',
          title: activeCard.title,
          availabilityReason: reason,
        },
      })
    },
    [activeCard, activeIndex, algorithmId, recordExperimentEvent],
  )
  const markActiveUnavailableRef = useRef(markActiveUnavailable)
  useEffect(() => {
    markActiveUnavailableRef.current = markActiveUnavailable
  }, [markActiveUnavailable])

  const { onNotPlaying: onShortVideoNotPlaying, mediaHandlers } = usePlaybackWatchTime({
    videoId: activeCard?.id ?? '',
    enabled: Boolean(activeCard),
    thresholdMs: IMPLICIT_WATCH_THRESHOLD_MS,
    // The study row's duration (the card's) wins, as on the server (`watchRequirementDurationMs`).
    durationSeconds: activeCard?.durationSec || video?.durationSec,
    onThreshold: () => {
      if (activeCard && requiresImplicit) patchFeedbackForVideo(setFeedbackByVideo, activeCard.id, { implicit: true })
    },
    onComplete: (report) => {
      if (!requiresImplicit || !activeCard) return
      recordExperimentEvent({
        videoId: activeCard.id,
        eventType: 'watch_time',
        watchTimeMs: report.watchTimeMs,
        algorithmId,
        rank: activeIndex + 1,
        metadata: {
          format: 'short',
          source: 'platform',
          title: activeCard.title,
          feedbackType: 'implicit',
          ...watchEventMetadata(report),
        },
      })
    },
  })

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, displayCards.length - 1)))
  }, [displayCards.length])

  useEffect(() => {
    if (!participant.ready || rankingLoading || !slate || !activeCard) return
    const slateKey = slate.slateId || 'preview-local-order'
    const impressionKey = `${slateKey}\u0000${activeCard.id}\u0000${activeIndex + 1}`
    if (seenImpressions.current.has(impressionKey)) return
    seenImpressions.current.add(impressionKey)
    recordExperimentEvent({
      interactionId: impressionInteractionId({ participantId: participant.userId, slateId: slateKey, videoId: activeCard.id, position: activeIndex + 1 }),
      videoId: activeCard.id,
      eventType: 'impression',
      algorithmId,
      rank: activeIndex + 1,
      // The server slate this list comes from (contract C13).
      recommendationSetId: slate.slateId || undefined,
      recommendedVideos: shownSlate,
      metadata: {
        format: 'short',
        source: 'platform',
        title: activeCard.title,
      },
    })
  }, [activeCard, activeIndex, algorithmId, participant.ready, participant.userId, rankingLoading, recordExperimentEvent, shownSlate, slate])

  useEffect(() => {
    if (!activeCard) {
      setVideo(null)
      setVideoFailed(false)
      return
    }

    const seq = ++videoSeq.current
    setVideo(null)
    setVideoFailed(false)
    setVideoLoading(true)

    getVideo(activeCard.id)
      .then((full) => {
        if (seq !== videoSeq.current) return
        setVideo(full)
        if (!full.streamUrl) {
          markActiveUnavailableRef.current('platform-video-has-no-playable-stream')
        } else {
          patchFeedbackForVideo(setFeedbackByVideo, activeCard.id, {
            unavailable: false,
            unavailableReason: undefined,
          })
        }
      })
      .catch(() => {
        if (seq === videoSeq.current) {
          setVideoFailed(true)
          markActiveUnavailableRef.current('platform-video-load-error')
        }
      })
      .finally(() => {
        if (seq === videoSeq.current) setVideoLoading(false)
      })
  }, [activeCard])

  const goPrev = useCallback(() => {
    setActiveIndex((index) => Math.max(0, index - 1))
  }, [])

  const goNext = useCallback(() => {
    if (activeIndex < displayCards.length - 1) {
      setActiveIndex((index) => Math.min(displayCards.length - 1, index + 1))
      return
    }
    onComplete()
  }, [activeIndex, displayCards.length, onComplete])

  const guardedGoPrev = useCallback(() => {
    if (!feedbackComplete) {
      showGuardNotice(feedbackRequirementMessage)
      return
    }
    goPrev()
  }, [feedbackComplete, feedbackRequirementMessage, goPrev, showGuardNotice])

  const guardedGoNext = useCallback(() => {
    if (!feedbackComplete) {
      showGuardNotice(feedbackRequirementMessage)
      return
    }
    goNext()
  }, [feedbackComplete, feedbackRequirementMessage, goNext, showGuardNotice])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT') return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        guardedGoNext()
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        guardedGoPrev()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [guardedGoNext, guardedGoPrev])

  if (participant.assignmentError) {
    return <EmptyState title={t.study.joinErrorTitle} message={participant.assignmentError} />
  }

  if (done > 0 && (target - done <= 0 || remaining.length === 0)) {
    return <AllVideosWatched onContinue={onComplete} />
  }
  // Nothing playable left for this participant (the ranking has no candidate, or every study video
  // is already resolved on a return visit): the server progress says whether the phase is complete.
  const nothingLeft = slate?.noCandidates || (participant.ready && remaining.length === 0)
  if (nothingLeft && displayCards.length === 0 && !participant.preview) {
    return <NoPlayableVideosLeft experimentId={experiment.id} studyCode={experiment.code} onContinue={onComplete} />
  }

  if (rankingFailed) return <RankingRetry onRetry={retryRanking} />

  if (!participant.ready || rankingLoading) {
    return <div className="page-fallback" role="status"><Spinner size={40} label={t.ranking.preparing} /><span>{t.ranking.preparing}</span></div>
  }

  if (cards.length === 0) {
    return <EmptyState title={t.study.noVideosTitle} message={t.study.noVideosMessage} />
  }

  if (displayCards.length === 0) {
    return participant.researcher ? (
      <EmptyState title="No recommendations matched" message="The ranking returned no playable study video (check the pre-filters and the video list)." />
    ) : (
      <EmptyState title={t.study.noVideosNowTitle} message={t.study.noVideosNowMessage} />
    )
  }

  const current = activeCard
  const progressTarget = Math.max(1, Math.min(target, done + displayCards.length))
  const progressValue = Math.min(done + activeIndex + 1, progressTarget)
  const progressPct = Math.min(100, Math.round((progressValue / progressTarget) * 100))
  const progressLabel = t.study.videoCounter(progressValue, progressTarget)
  const isLast = activeIndex >= displayCards.length - 1
  const stats = current
    ? [
        t.format.views(current.viewCount, formatCompactCount(language, current.viewCount)),
        formatTimeAgo(language, current.publishedAt, t.format.justNow),
      ].filter(Boolean).join(' · ')
    : ''

  return (
    <div className="shorts-experiment">
      <style>{PAGE_CSS}</style>
      <div className="shorts-stage">
        <div className="shorts-frame" aria-live="polite">
          {video?.streamUrl ? (
            <video
              key={video.streamUrl}
              src={video.streamUrl}
              poster={video.thumbnailUrl ?? undefined}
              controls
              autoPlay
              muted
              playsInline
              {...mediaHandlers}
              onError={() => {
                onShortVideoNotPlaying()
                markActiveUnavailable('platform-video-playback-error')
              }}
            />
          ) : current?.thumbnailUrl ? (
            <img className="shorts-poster" src={current.thumbnailUrl} alt="" />
          ) : (
            <div className="shorts-player-state">
              <Spinner size={36} label={t.player.loading} />
            </div>
          )}

          {videoLoading && (
            <div className="shorts-player-state">
              <Spinner size={36} label={t.player.loading} />
            </div>
          )}
          {videoFailed && <div className="shorts-error" role="alert">{t.player.loadFailed}</div>}

          {current && (
            <div className="shorts-overlay">
              {current.channel.displayName && (
                <div className="shorts-channel">
                  <Avatar name={current.channel.displayName} color={current.channel.avatarColor} size={32} />
                  <span>{current.channel.displayName}</span>
                </div>
              )}
              <h2 className="shorts-title">{current.title}</h2>
              <div className="shorts-stats">{stats}</div>
            </div>
          )}
        </div>

        <div className="shorts-rail" aria-label={t.study.controlsLabel}>
          <button type="button" className="shorts-action" onClick={guardedGoPrev} disabled={activeIndex === 0} aria-disabled={!feedbackComplete} aria-label={t.study.previousVideo}>
            <ChevronIcon up size={22} />
            <span>{t.common.previous}</span>
          </button>
          <button
            type="button"
            className="shorts-action"
            onClick={guardedGoNext}
            aria-disabled={!feedbackComplete}
            aria-label={isLast ? t.common.finish : t.study.nextVideo}
          >
            <ChevronIcon size={22} />
            <span>{isLast ? t.common.finish : t.common.next}</span>
          </button>
        </div>
      </div>

      <aside className="shorts-study" aria-label={t.study.detailsLabel}>
        {/* Ranking diagnostics stay out of participant view (research integrity, contract C9); the
            server records every outcome for the dashboard. Researchers previewing still see them. */}
        {participant.researcher && <RankingDiagnostics slate={slate} />}
        <div className="shorts-study__eyebrow">{t.study.shortsEyebrow}</div>
        <h1>{experiment.name}</h1>

        <div className="shorts-meter">
          <div className="shorts-meter__track" role="progressbar" aria-label={progressLabel} aria-valuemin={0} aria-valuemax={progressTarget} aria-valuenow={progressValue}>
            <div className="shorts-meter__fill" style={{ width: `${progressPct}%` }} />
          </div>
          <div className="shorts-meter__label">
            <span>{progressLabel}</span>
          </div>
        </div>

        <ExperimentFeedbackPanel
          experiment={experiment}
          videoId={activeCard?.id ?? ''}
          title={current?.title ?? ''}
          algorithmId={algorithmId}
          rank={activeIndex + 1}
          format="short"
          source="platform"
          status={activeFeedback}
          onStatusChange={patchActiveFeedback}
          onRecord={recordExperimentEvent}
        />

        <GuardNotice notice={guardNotice} />
        <div className="shorts-footer">
          {feedbackComplete ? <Link to="/participant" className="btn">{t.study.changeCode}</Link> : <button type="button" className="btn" aria-disabled onClick={() => showGuardNotice(feedbackRequirementMessage)}>{t.study.changeCode}</button>}
          <button type="button" className="btn btn-primary" onClick={guardedGoNext} aria-disabled={!feedbackComplete}>
            {isLast ? t.common.continue : t.common.next}
          </button>
        </div>
      </aside>
    </div>
  )
}
