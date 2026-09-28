import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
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
import type {
  ExperimentDisplayVideoItem,
  ExperimentDraft,
  ExperimentRecommendationCandidate,
  VideoFormat,
} from '../../lib/experiments.ts'
import { formatViews, timeAgo } from '../../lib/format.ts'
import { useExperimentRanking } from '../../lib/useExperimentRanking.ts'
import { ChevronIcon } from '../watch/icons.tsx'
import { PAGE_CSS } from './ExperimentStyles.ts'
import GuardNotice from './GuardNotice.tsx'
import { ExternalVideoPlayer } from './players.tsx'
import { experimentRecommendationLimit, metadataNumber, orderByRecommendationRank, useGuardNotice } from './shared.ts'

function sourceLabel(item: ExperimentDisplayVideoItem): string {
  if (item.source === 'youtube') return 'YouTube'
  if (item.source === 'directUrl') return 'Direct video URL'
  if (item.source === 'platform') return 'Platform'
  return 'Unsupported source'
}

function externalMetaLabel(item: ExperimentDisplayVideoItem): string {
  const viewCount = metadataNumber(item.viewCount)
  const parts = [
    item.channelTitle,
    item.viewCount ? `${viewCount === undefined ? item.viewCount : formatViews(viewCount)} ${item.viewCount === '1' ? 'view' : 'views'}` : '',
    item.publishedAt ? timeAgo(item.publishedAt) : '',
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' | ') : `${sourceLabel(item)} | ${item.sourceId}`
}

function limitWithRequiredItem<T>(
  items: T[],
  limit: number,
  requiredId: string,
  getId: (item: T) => string,
): T[] {
  const capped = items.slice(0, limit)
  if (!requiredId || capped.some((item) => getId(item) === requiredId)) return capped
  const required = items.find((item) => getId(item) === requiredId)
  if (!required) return capped
  return [required, ...capped].slice(0, limit)
}

function externalCandidates(items: ExperimentDisplayVideoItem[]): ExperimentRecommendationCandidate[] {
  return items.map((item, index) => ({
    videoId: item.id,
    title: item.title,
    position: index + 1,
    providerId: item.channelTitle || item.source,
    hasEngagementData: Boolean(item.viewCount || item.likeCount || item.commentCount),
    tags: [
      item.source,
      item.sourceId,
      ...item.tags.split('|').filter(Boolean),
    ],
    publishedAt: item.publishedAt,
    viewCount: metadataNumber(item.viewCount) ?? 0,
    likeCount: metadataNumber(item.likeCount),
    commentCount: metadataNumber(item.commentCount),
  }))
}

function progressValues(experiment: ExperimentDraft, activeIndex: number, availableVideos: number) {
  const target = Math.max(1, Math.min(experiment.interactionDepth, availableVideos))
  const value = Math.min(activeIndex + 1, target)
  const pct = Math.min(100, Math.round((value / target) * 100))
  return { target, value, pct }
}

function ExternalExperimentMeta({
  experiment,
  activeIndex,
  availableVideos,
}: {
  experiment: ExperimentDraft
  activeIndex: number
  availableVideos: number
}) {
  const progress = progressValues(experiment, activeIndex, availableVideos)
  return (
    <div className="shorts-meter">
      <div className="shorts-meter__track" aria-hidden="true">
        <div className="shorts-meter__fill" style={{ width: `${progress.pct}%` }} />
      </div>
      <div className="shorts-meter__label">
        <span>Interaction {progress.value}</span>
        <span>{progress.target}</span>
      </div>
    </div>
  )
}

function useExternalNavigation(items: ExperimentDisplayVideoItem[], initialVideoId = '') {
  const [activeIndex, setActiveIndex] = useState(() => {
    const initialIndex = initialVideoId ? items.findIndex((item) => item.id === initialVideoId) : -1
    return Math.max(0, initialIndex)
  })
  useEffect(() => {
    const initialIndex = initialVideoId ? items.findIndex((item) => item.id === initialVideoId) : -1
    setActiveIndex((index) => initialIndex >= 0 ? initialIndex : Math.min(index, Math.max(0, items.length - 1)))
  }, [initialVideoId, items])
  const goPrev = useCallback(() => {
    setActiveIndex((index) => Math.max(0, index - 1))
  }, [])
  const goNext = useCallback(() => {
    setActiveIndex((index) => Math.min(items.length - 1, index + 1))
  }, [items.length])
  return { activeIndex, setActiveIndex, goPrev, goNext }
}

/**
 * Sequential external-video study (YouTube / direct URL / mixed dataset rows)
 * for both video formats. The ranking, feedback gating and event recording are
 * identical; `variant` only selects the long (player + sidebar list) or short
 * (vertical stage + rail, ArrowUp/ArrowDown navigation) layout.
 */
export default function ExternalSequenceView({
  experiment,
  items,
  variant,
  initialVideoId = '',
  onComplete,
}: {
  experiment: ExperimentDraft
  items: ExperimentDisplayVideoItem[]
  variant: VideoFormat
  initialVideoId?: string
  onComplete: () => void
}) {
  const participant = useExperimentParticipant(experiment)
  const displayLimit = Math.min(items.length, Math.max(1, experiment.interactionDepth))
  const rankingCandidates = useMemo(() => externalCandidates(items), [items])
  const rankingInput = useMemo(() => participant.ready ? ({
    userId: participant.userId,
    algorithmId: participant.algorithmId,
    candidates: rankingCandidates,
    limit: items.length,
  }) : null, [items.length, participant.algorithmId, participant.ready, participant.userId, rankingCandidates])
  const {
    recommendations: rankedItems,
    loading: rankingLoading,
    fallbackUsed,
    warnings: rankingWarnings,
  } = useExperimentRanking(experiment, rankingInput)
  const displayItems = useMemo(
    () => limitWithRequiredItem(
      orderByRecommendationRank(items, rankedItems, (item) => item.id),
      displayLimit,
      initialVideoId,
      (item) => item.id,
    ),
    [displayLimit, initialVideoId, items, rankedItems],
  )
  const { activeIndex, setActiveIndex, goPrev, goNext } = useExternalNavigation(displayItems, initialVideoId)
  const [feedbackByVideo, setFeedbackByVideo] = useState<Record<string, ExperimentFeedbackStatus>>({})
  const active = displayItems[activeIndex] ?? displayItems[0] ?? null
  const activeFeedback = active ? feedbackForVideo(feedbackByVideo, active.id) : {}
  const feedbackComplete = isExperimentFeedbackComplete(experiment, activeFeedback)
  const allVideosComplete = displayItems.every((item) =>
    isExperimentFeedbackComplete(experiment, feedbackForVideo(feedbackByVideo, item.id)),
  )
  const recordExperimentEvent = useExperimentRecorder(experiment, participant)
  const seenImpressions = useRef<Set<string>>(new Set())
  const unavailableEvents = useRef<Set<string>>(new Set())
  const algorithmId = participant.algorithmId
  const recommendationInput = useMemo(() => active && participant.ready ? ({
    userId: participant.userId,
    algorithmId: participant.algorithmId,
    candidates: externalCandidates(displayItems),
    sourceVideoId: active.id,
    limit: experimentRecommendationLimit(experiment, Math.max(0, displayItems.length - 1)),
  }) : null, [active, displayItems, experiment, participant.algorithmId, participant.ready, participant.userId])
  const { recommendations: activeRecommendations, loading: recommendationLoading } = useExperimentRanking(
    experiment,
    recommendationInput,
  )
  const requiresImplicit = experiment.feedbackTypes.includes('implicit')
  const feedbackRequirementMessage = experimentFeedbackRequirementMessage(experiment, activeFeedback)
  const { notice: guardNotice, show: showGuardNotice } = useGuardNotice(feedbackComplete)
  useFeedbackNavigationGuard(Boolean(active && !feedbackComplete), feedbackRequirementMessage, showGuardNotice)

  const patchActiveFeedback = useCallback(
    (patch: Partial<ExperimentFeedbackStatus>) => {
      if (!active) return
      patchFeedbackForVideo(setFeedbackByVideo, active.id, patch)
    },
    [active],
  )
  const markActiveUnavailable = useCallback(
    (reason: string) => {
      if (!active) return
      patchFeedbackForVideo(setFeedbackByVideo, active.id, {
        unavailable: true,
        unavailableReason: reason,
      })
      if (unavailableEvents.current.has(active.id)) return
      unavailableEvents.current.add(active.id)
      recordExperimentEvent({
        videoId: active.id,
        eventType: 'video_unavailable',
        algorithmId,
        rank: activeIndex + 1,
        metadata: {
          phase: 'recommendation',
          format: variant,
          source: active.source,
          sourceId: active.sourceId,
          title: active.title,
          availabilityReason: reason,
        },
      })
    },
    [active, activeIndex, algorithmId, recordExperimentEvent, variant],
  )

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
    if (activeIndex >= displayItems.length - 1) {
      if (!allVideosComplete) {
        showGuardNotice('Complete the required feedback for every study video before continuing.')
        return
      }
      onComplete()
      return
    }
    goNext()
  }, [activeIndex, allVideosComplete, displayItems.length, feedbackComplete, feedbackRequirementMessage, goNext, onComplete, showGuardNotice])

  const selectStudyVideo = useCallback(
    (index: number) => {
      if (index === activeIndex || feedbackComplete) {
        setActiveIndex(index)
        return
      }
      showGuardNotice(feedbackRequirementMessage)
    },
    [activeIndex, feedbackComplete, feedbackRequirementMessage, setActiveIndex, showGuardNotice],
  )

  useEffect(() => {
    if (!active || !participant.ready || rankingLoading || recommendationLoading) return
    if (seenImpressions.current.has(active.id)) return
    seenImpressions.current.add(active.id)
    recordExperimentEvent({
      videoId: active.id,
      eventType: 'impression',
      algorithmId,
      rank: activeIndex + 1,
      recommendationSetId: `impression-external-${variant}-${active.id}`,
      recommendedVideos: activeRecommendations,
      metadata: {
        format: variant,
        source: active.source,
        sourceId: active.sourceId,
        title: active.title,
      },
    })
  }, [active, activeIndex, activeRecommendations, algorithmId, participant.ready, rankingLoading, recommendationLoading, recordExperimentEvent, variant])

  // Only the short stage is driven from the keyboard.
  useEffect(() => {
    if (variant !== 'short') return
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
  }, [guardedGoNext, guardedGoPrev, variant])

  if (participant.assignmentError) {
    return <EmptyState title="Could not prepare the study" message={participant.assignmentError} />
  }
  if (!participant.ready || rankingLoading) {
    return <div className="page-fallback" role="status"><Spinner size={40} /><span>Preparing your assigned recommendations…</span></div>
  }
  if (!active) {
    return <EmptyState title="No recommendations matched" message="The configured pre-filter removed every available video. Ask the researcher to review the filtering rules." />
  }

  const isLast = activeIndex >= displayItems.length - 1
  // Ranking diagnostics stay out of participant view (research integrity, contract C9); the
  // server records every outcome for the dashboard. Researchers previewing still see them.
  const diagnostics = (participant.preview || participant.researcher) && (fallbackUsed || rankingWarnings.length > 0) ? (
    <div className="form-error" role="status">
      <strong>Researcher preview only: </strong>
      {fallbackUsed ? 'The Python ranking could not run, so dataset order is being shown. ' : ''}
      {rankingWarnings.join(' ')}
    </div>
  ) : null
  const player = (
    <ExternalVideoPlayer
      item={active}
      variant={variant}
      trackingEnabled={requiresImplicit}
      onWatchThreshold={() => patchActiveFeedback({ implicit: true })}
      onUnavailable={markActiveUnavailable}
      onWatchComplete={(watchTimeMs) => {
        recordExperimentEvent({
          videoId: active.id,
          eventType: 'watch_time',
          watchTimeMs,
          algorithmId,
          rank: activeIndex + 1,
          metadata: {
            format: variant,
            source: active.source,
            sourceId: active.sourceId,
            title: active.title,
            feedbackType: 'implicit',
          },
        })
      }}
    />
  )
  const feedbackPanel = (
    <ExperimentFeedbackPanel
      experiment={experiment}
      videoId={active.id}
      title={active.title}
      algorithmId={algorithmId}
      rank={activeIndex + 1}
      format={variant}
      source={active.source}
      sourceId={active.sourceId}
      status={activeFeedback}
      onStatusChange={patchActiveFeedback}
      onRecord={recordExperimentEvent}
    />
  )

  if (variant === 'short') {
    return (
      <div className="shorts-experiment">
        <style>{PAGE_CSS}</style>
        <div className="shorts-stage">
          <div className="shorts-frame" aria-live="polite">
            {player}
            <div className="shorts-overlay">
              <div className="shorts-channel">
                <span>{active.channelTitle || sourceLabel(active)}</span>
              </div>
              <h2 className="shorts-title">{active.title}</h2>
              <div className="shorts-stats">{externalMetaLabel(active)}</div>
            </div>
          </div>

          <div className="shorts-rail" aria-label="Short video controls">
            <button type="button" className="shorts-action" onClick={guardedGoPrev} disabled={activeIndex === 0} aria-disabled={!feedbackComplete} aria-label="Previous video">
              <ChevronIcon up size={22} />
              <span>Prev</span>
            </button>
            <button type="button" className="shorts-action" onClick={guardedGoNext} aria-disabled={!feedbackComplete} aria-label="Next video">
              <ChevronIcon size={22} />
              <span>{isLast ? 'Finish' : 'Next'}</span>
            </button>
          </div>
        </div>

        <aside className="shorts-study" aria-label="Experiment details">
          {diagnostics}
          <div className="shorts-study__eyebrow">External short-video experiment</div>
          <h1>{experiment.name}</h1>
          <div className="shorts-code">Code {experiment.code}</div>
          <ExternalExperimentMeta experiment={experiment} activeIndex={activeIndex} availableVideos={displayItems.length} />
          {feedbackPanel}
          <GuardNotice notice={guardNotice} />
          <div className="shorts-footer">
            {feedbackComplete ? <Link to="/participant" className="btn">Change code</Link> : <button type="button" className="btn" aria-disabled onClick={() => showGuardNotice(feedbackRequirementMessage)}>Change code</button>}
            <button type="button" className="btn btn-primary" onClick={guardedGoNext} aria-disabled={!feedbackComplete}>
              {isLast ? 'Continue' : 'Next'}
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
        {diagnostics}
        {player}
        <h1 className="external-title">{active.title}</h1>
        <div className="external-subtitle">
          {externalMetaLabel(active)}
        </div>
        <div className="external-actions" aria-label="Experiment video controls">
          <button type="button" className="btn" onClick={guardedGoPrev} disabled={activeIndex === 0} aria-disabled={!feedbackComplete}>
            Previous
          </button>
          <button type="button" className="btn btn-primary" onClick={guardedGoNext} aria-disabled={!feedbackComplete}>
            {isLast ? 'Continue' : 'Next'}
          </button>
        </div>
        <GuardNotice notice={guardNotice} />
        {feedbackPanel}
      </main>

      <aside className="external-sidebar">
        <section className="external-panel" aria-label="Experiment details">
          <div className="shorts-study__eyebrow">External video experiment</div>
          <h2>{experiment.name}</h2>
          <div className="shorts-code">Code {experiment.code}</div>
          <ExternalExperimentMeta experiment={experiment} activeIndex={activeIndex} availableVideos={displayItems.length} />
        </section>
        <section className="external-panel" aria-label="Experiment video list">
          <h2>Study videos</h2>
          <div className="external-list">
            {displayItems.map((item, index) => (
              <button
                key={item.id}
                type="button"
                className={index === activeIndex ? 'external-row active' : 'external-row'}
                aria-disabled={!feedbackComplete && index !== activeIndex}
                onClick={() => selectStudyVideo(index)}
              >
                <span className="external-thumb">
                  {item.thumbnailUrl ? <img src={item.thumbnailUrl} alt="" loading="lazy" /> : sourceLabel(item)}
                </span>
                <span>
                  <strong>{item.title}</strong>
                  <span>{item.channelTitle || sourceLabel(item)}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      </aside>
    </div>
  )
}
