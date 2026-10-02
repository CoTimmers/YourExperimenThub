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
  requiredFeedbackTypes,
  useFeedbackNavigationGuard,
  type ExperimentFeedbackStatus,
} from '../../lib/experimentFeedback.ts'
import { useCompletedVideoSet, useExperimentParticipant, useExperimentRecorder, useSkippedVideoSet } from '../../lib/experimentParticipant.ts'
import {
  impressionInteractionId,
  type ExperimentDisplayVideoItem,
  type ExperimentDraft,
  type VideoFormat,
} from '../../lib/experiments.ts'
import { RANKING_LIMITS } from '../../lib/experimentContract.ts'
import {
  formatCompactCount,
  formatTimeAgo,
  useParticipantLanguage,
  useParticipantStrings,
  type ParticipantStrings,
} from '../../lib/i18n/participant.ts'
import type { ParticipantLanguage } from '../../lib/experimentContract.ts'
import { useStudySlate } from '../../lib/useExperimentRanking.ts'
import { watchEventMetadata } from '../../lib/watchTime.ts'
import { ChevronIcon } from '../watch/icons.tsx'
import { PAGE_CSS } from './ExperimentStyles.ts'
import GuardNotice from './GuardNotice.tsx'
import AllVideosWatched from './AllVideosWatched.tsx'
import NoPlayableVideosLeft from './NoPlayableVideosLeft.tsx'
import { ExternalVideoPlayer } from './players.tsx'
import RankingDiagnostics from './RankingDiagnostics.tsx'
import RankingRetry from './RankingRetry.tsx'
import { metadataNumber, orderByRecommendationRank, remainingStudyVideos, useGuardNotice } from './shared.ts'

/** Channel · views · age of a study video, in the study language (never the raw source id). */
function externalMetaLabel(item: ExperimentDisplayVideoItem, t: ParticipantStrings, language: ParticipantLanguage): string {
  const viewCount = metadataNumber(item.viewCount)
  const parts = [
    item.channelTitle,
    viewCount === undefined ? '' : t.format.views(viewCount, formatCompactCount(language, viewCount)),
    item.publishedAt ? formatTimeAgo(language, item.publishedAt, t.format.justNow) : '',
  ].filter(Boolean)
  return parts.join(' · ')
}

function progressValues(target: number, done: number, activeIndex: number) {
  const total = Math.max(1, target)
  const value = Math.min(done + activeIndex + 1, total)
  const pct = Math.min(100, Math.round((value / total) * 100))
  return { target: total, value, pct }
}

function ExternalExperimentMeta({ target, done, activeIndex }: { target: number; done: number; activeIndex: number }) {
  const t = useParticipantStrings()
  const progress = progressValues(target, done, activeIndex)
  const label = t.study.videoCounter(progress.value, progress.target)
  return (
    <div className="shorts-meter">
      <div className="shorts-meter__track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={progress.target} aria-valuenow={progress.value}>
        <div className="shorts-meter__fill" style={{ width: `${progress.pct}%` }} />
      </div>
      <div className="shorts-meter__label">
        <span>{label}</span>
      </div>
    </div>
  )
}

function useExternalNavigation(items: ExperimentDisplayVideoItem[]) {
  const [activeIndex, setActiveIndex] = useState(0)
  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, items.length - 1)))
  }, [items])
  const goPrev = useCallback(() => {
    setActiveIndex((index) => Math.max(0, index - 1))
  }, [])
  const goNext = useCallback(() => {
    setActiveIndex((index) => Math.min(items.length - 1, index + 1))
  }, [items.length])
  return { activeIndex, setActiveIndex, goPrev, goNext }
}

/**
 * Sequential study (YouTube / direct URL / mixed dataset rows) for both video
 * formats. One server slate (contract C13) orders the videos the participant
 * has not completed yet; every impression carries that slate's id and is
 * recorded once per (slate, video, position). The order always comes from the
 * server for participants (a failed ranking shows a retry state, never a
 * local order); no query parameter picks the starting video. `variant` only
 * selects the long (player + sidebar list) or short (vertical stage + rail,
 * ArrowUp/ArrowDown navigation) layout.
 */
export default function ExternalSequenceView({
  experiment,
  items,
  variant,
  onComplete,
}: {
  experiment: ExperimentDraft
  items: ExperimentDisplayVideoItem[]
  variant: VideoFormat
  onComplete: () => void
}) {
  const t = useParticipantStrings()
  const language = useParticipantLanguage()
  const participant = useExperimentParticipant()
  const completed = useCompletedVideoSet(participant)
  const skipped = useSkippedVideoSet(participant)
  const { remaining, target, done } = useMemo(
    () => remainingStudyVideos(items, completed, experiment.interactionDepth, (item) => item.id, skipped),
    [completed, experiment.interactionDepth, items, skipped],
  )
  const slateInput = useMemo(() => participant.ready && remaining.length > 0 && target - done > 0 ? ({
    code: experiment.code,
    preview: participant.preview,
    participantId: participant.userId,
    algorithmId: participant.preview ? participant.algorithmId : '',
    limit: Math.min(RANKING_LIMITS.maxCandidates, remaining.length),
    localOrder: remaining.map((item) => item.id),
  }) : null, [done, experiment.code, participant.algorithmId, participant.preview, participant.ready, participant.userId, remaining, target])
  const { slate, loading: rankingLoading, failed: rankingFailed, retry: retryRanking } = useStudySlate(slateInput)
  const displayItems = useMemo(
    () => orderByRecommendationRank(remaining, slate?.videoIds ?? [], (item) => item.id).slice(0, Math.max(0, target - done)),
    [done, remaining, slate, target],
  )
  const { activeIndex, setActiveIndex, goPrev, goNext } = useExternalNavigation(displayItems)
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
  const shownSlate = useMemo(
    () => displayItems.map((item) => ({ videoId: item.id, title: item.title })),
    [displayItems],
  )
  // A study without configured feedback requires the watch threshold (the server completion rule).
  const requiresImplicit = requiredFeedbackTypes(experiment).includes('implicit')
  const feedbackRequirementMessage = experimentFeedbackRequirementMessage(experiment, activeFeedback, t, language)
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
        showGuardNotice(t.study.completeEveryVideo)
        return
      }
      onComplete()
      return
    }
    goNext()
  }, [activeIndex, allVideosComplete, displayItems.length, feedbackComplete, feedbackRequirementMessage, goNext, onComplete, showGuardNotice, t])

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
    if (!active || !participant.ready || rankingLoading || !slate) return
    const slateKey = slate.slateId || 'preview-local-order'
    const impressionKey = `${slateKey}\u0000${active.id}\u0000${activeIndex + 1}`
    if (seenImpressions.current.has(impressionKey)) return
    seenImpressions.current.add(impressionKey)
    recordExperimentEvent({
      // One impression per (slate, video, position): revisits and reloads are deduplicated by the server.
      interactionId: impressionInteractionId({ participantId: participant.userId, slateId: slateKey, videoId: active.id, position: activeIndex + 1 }),
      videoId: active.id,
      eventType: 'impression',
      algorithmId,
      rank: activeIndex + 1,
      // The server slate this list comes from (contract C13).
      recommendationSetId: slate.slateId || undefined,
      recommendedVideos: shownSlate,
      metadata: {
        format: variant,
        source: active.source,
        sourceId: active.sourceId,
        title: active.title,
      },
    })
  }, [active, activeIndex, algorithmId, participant.ready, participant.userId, rankingLoading, recordExperimentEvent, shownSlate, slate, variant])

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
    return <EmptyState title={t.study.joinErrorTitle} message={participant.assignmentError} />
  }
  if (done > 0 && (target - done <= 0 || remaining.length === 0)) {
    return <AllVideosWatched onContinue={onComplete} />
  }
  // Nothing playable left for this participant (the ranking has no candidate, or every study video
  // is already resolved on a return visit): the server progress says whether the phase is complete.
  const nothingLeft = slate?.noCandidates || (participant.ready && remaining.length === 0)
  if (nothingLeft && displayItems.length === 0 && !participant.preview) {
    return <NoPlayableVideosLeft experimentId={experiment.id} studyCode={experiment.code} onContinue={onComplete} />
  }
  if (rankingFailed) return <RankingRetry onRetry={retryRanking} />
  if (!participant.ready || rankingLoading) {
    return <div className="page-fallback" role="status"><Spinner size={40} label={t.ranking.preparing} /><span>{t.ranking.preparing}</span></div>
  }
  if (!active) {
    return participant.researcher ? (
      <EmptyState title="No recommendations matched" message="The ranking returned no playable study video (check the pre-filters and the video list)." />
    ) : (
      <EmptyState title={t.study.noVideosNowTitle} message={t.study.noVideosNowMessage} />
    )
  }

  const isLast = activeIndex >= displayItems.length - 1
  const meta = externalMetaLabel(active, t, language)
  // Ranking diagnostics stay out of participant view (research integrity, contract C9); the
  // server records every outcome for the dashboard. Owner previews still see them.
  const diagnostics = participant.researcher ? <RankingDiagnostics slate={slate} /> : null
  const player = (
    <ExternalVideoPlayer
      item={active}
      variant={variant}
      trackingEnabled={requiresImplicit}
      onWatchThreshold={() => patchActiveFeedback({ implicit: true })}
      onUnavailable={markActiveUnavailable}
      onWatchComplete={(report) => {
        recordExperimentEvent({
          videoId: active.id,
          eventType: 'watch_time',
          watchTimeMs: report.watchTimeMs,
          algorithmId,
          rank: activeIndex + 1,
          metadata: {
            format: variant,
            source: active.source,
            sourceId: active.sourceId,
            title: active.title,
            feedbackType: 'implicit',
            ...watchEventMetadata(report),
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
  const progress = <ExternalExperimentMeta target={Math.min(target, done + displayItems.length)} done={done} activeIndex={activeIndex} />

  if (variant === 'short') {
    return (
      <div className="shorts-experiment">
        <style>{PAGE_CSS}</style>
        <div className="shorts-stage">
          <div className="shorts-frame" aria-live="polite">
            {player}
            <div className="shorts-overlay">
              {active.channelTitle && (
                <div className="shorts-channel">
                  <span>{active.channelTitle}</span>
                </div>
              )}
              <h2 className="shorts-title">{active.title}</h2>
              {meta && <div className="shorts-stats">{meta}</div>}
            </div>
          </div>

          <div className="shorts-rail" aria-label={t.study.controlsLabel}>
            <button type="button" className="shorts-action" onClick={guardedGoPrev} disabled={activeIndex === 0} aria-disabled={!feedbackComplete} aria-label={t.study.previousVideo}>
              <ChevronIcon up size={22} />
              <span>{t.common.previous}</span>
            </button>
            <button type="button" className="shorts-action" onClick={guardedGoNext} aria-disabled={!feedbackComplete} aria-label={isLast ? t.common.finish : t.study.nextVideo}>
              <ChevronIcon size={22} />
              <span>{isLast ? t.common.finish : t.common.next}</span>
            </button>
          </div>
        </div>

        <aside className="shorts-study" aria-label={t.study.detailsLabel}>
          {diagnostics}
          <div className="shorts-study__eyebrow">{t.study.shortsEyebrow}</div>
          <h1>{experiment.name}</h1>
          {progress}
          {feedbackPanel}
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

  return (
    <div className="external-study">
      <style>{PAGE_CSS}</style>
      <main className="external-main">
        {diagnostics}
        {player}
        <h1 className="external-title">{active.title}</h1>
        {meta && <div className="external-subtitle">{meta}</div>}
        <div className="external-actions" aria-label={t.study.controlsLabel}>
          <button type="button" className="btn" onClick={guardedGoPrev} disabled={activeIndex === 0} aria-disabled={!feedbackComplete}>
            {t.common.previous}
          </button>
          <button type="button" className="btn btn-primary" onClick={guardedGoNext} aria-disabled={!feedbackComplete}>
            {isLast ? t.common.continue : t.common.next}
          </button>
        </div>
        <GuardNotice notice={guardNotice} />
        {feedbackPanel}
      </main>

      <aside className="external-sidebar">
        <section className="external-panel" aria-label={t.study.detailsLabel}>
          <div className="shorts-study__eyebrow">{t.study.videosEyebrow}</div>
          <h2>{experiment.name}</h2>
          {progress}
        </section>
        <section className="external-panel" aria-labelledby="study-video-list-title">
          <h2 id="study-video-list-title">{t.study.videoListTitle}</h2>
          <div className="external-list">
            {displayItems.map((item, index) => (
              <button
                key={item.id}
                type="button"
                className={index === activeIndex ? 'external-row active' : 'external-row'}
                aria-current={index === activeIndex ? 'true' : undefined}
                aria-disabled={!feedbackComplete && index !== activeIndex}
                onClick={() => selectStudyVideo(index)}
              >
                <span className="external-thumb">
                  {item.thumbnailUrl ? <img src={item.thumbnailUrl} alt="" loading="lazy" /> : t.study.source}
                </span>
                <span>
                  <strong>{item.title}</strong>
                  {item.channelTitle && <span>{item.channelTitle}</span>}
                </span>
              </button>
            ))}
          </div>
        </section>
      </aside>
    </div>
  )
}
