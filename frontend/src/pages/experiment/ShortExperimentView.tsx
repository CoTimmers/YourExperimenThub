import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { getFeed, getVideo, postView, setReaction as setVideoReaction } from '../../api/endpoints.ts'
import type { Reaction, VideoCard, VideoFull } from '../../api/types.ts'
import Avatar from '../../components/Avatar.tsx'
import EmptyState from '../../components/EmptyState.tsx'
import ExperimentFeedbackPanel from '../../components/ExperimentFeedbackPanel.tsx'
import Spinner from '../../components/Spinner.tsx'
import { useAuth } from '../../context/useAuth.ts'
import {
  experimentFeedbackRequirementMessage,
  feedbackForVideo,
  isExperimentFeedbackComplete,
  patchFeedbackForVideo,
  useFeedbackNavigationGuard,
  type ExperimentFeedbackStatus,
} from '../../lib/experimentFeedback.ts'
import { useExperimentParticipant, useExperimentRecorder } from '../../lib/experimentParticipant.ts'
import {
  experimentWarmupVideoIds,
  type ExperimentDisplayVideoItem,
  type ExperimentDraft,
  type ExperimentRecommendationCandidate,
  type FeedbackType,
} from '../../lib/experiments.ts'
import { formatViews, timeAgo } from '../../lib/format.ts'
import { useExperimentRanking } from '../../lib/useExperimentRanking.ts'
import { IMPLICIT_WATCH_THRESHOLD_MS, usePlaybackWatchTime } from '../../lib/watchTime.ts'
import { ChevronIcon, ThumbIcon } from '../watch/icons.tsx'
import { PAGE_CSS } from './ExperimentStyles.ts'
import GuardNotice from './GuardNotice.tsx'
import { errorMessage, experimentRecommendationLimit, metadataNumber, orderByRecommendationRank, useGuardNotice } from './shared.ts'

function feedbackLabel(type: FeedbackType): string {
  switch (type) {
    case 'text':
      return 'Text'
    case 'likeDislike':
      return 'Like/dislike'
    case 'rating':
      return 'Rating'
    case 'implicit':
      return 'Watch time'
    case 'clicks':
      return 'Clicks'
  }
}

function platformCandidates(cards: VideoCard[]): ExperimentRecommendationCandidate[] {
  return cards.map((card, index) => ({
    videoId: card.id,
    title: card.title,
    position: index + 1,
    providerId: card.channel.id,
    hasEngagementData: true,
    publishedAt: card.publishedAt,
    viewCount: card.viewCount,
  }))
}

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
      displayName: item.channelTitle || 'Research dataset',
      avatarColor: '#6b7280',
    },
  }))
}

export default function ShortExperimentView({
  experiment,
  datasetItems = [],
  onComplete,
}: {
  experiment: ExperimentDraft
  datasetItems?: ExperimentDisplayVideoItem[]
  onComplete: () => void
}) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const participant = useExperimentParticipant(experiment)
  const [cards, setCards] = useState<VideoCard[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [feedError, setFeedError] = useState<string | null>(null)
  const [video, setVideo] = useState<VideoFull | null>(null)
  const [videoLoading, setVideoLoading] = useState(false)
  const [videoError, setVideoError] = useState<string | null>(null)
  const videoSeq = useRef(0)
  const advanceAfterRanking = useRef(false)
  const recordExperimentEvent = useExperimentRecorder(experiment, participant)
  const seenImpressions = useRef<Set<string>>(new Set())
  const unavailableEvents = useRef<Set<string>>(new Set())
  const algorithmId = participant.algorithmId
  const [feedbackByVideo, setFeedbackByVideo] = useState<Record<string, ExperimentFeedbackStatus>>({})
  const requiresLikeDislike = experiment.feedbackTypes.includes('likeDislike')
  const requiresImplicit = experiment.feedbackTypes.includes('implicit')
  const panelFeedbackTypes = useMemo(
    () => experiment.feedbackTypes.filter((type) => type !== 'likeDislike'),
    [experiment.feedbackTypes],
  )

  useEffect(() => {
    if (experiment.datasetMode === 'existing') {
      setCards(platformDatasetCards(datasetItems))
      setNextCursor(null)
      setFeedError(null)
      setLoading(false)
      setActiveIndex(0)
      return
    }

    let cancelled = false
    setLoading(true)
    setFeedError(null)
    setCards([])
    setActiveIndex(0)
    setNextCursor(null)

    getFeed({ sort: 'recommended', limit: 12 })
      .then((page) => {
        if (cancelled) return
        setCards(page.items)
        setNextCursor(page.nextCursor)
      })
      .catch((err: unknown) => {
        if (!cancelled) setFeedError(errorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [datasetItems, experiment.code, experiment.datasetMode])

  const warmupIdSet = useMemo(() => new Set(experimentWarmupVideoIds(experiment)), [experiment])
  const recommendationCards = useMemo(
    () => cards.filter((card) => !warmupIdSet.has(card.id)),
    [cards, warmupIdSet],
  )
  const displayLimit = Math.min(recommendationCards.length, Math.max(1, experiment.interactionDepth))
  const platformRankingCandidates = useMemo(() => platformCandidates(recommendationCards), [recommendationCards])
  const platformRankingInput = useMemo(() => participant.ready ? ({
    userId: participant.userId,
    algorithmId: participant.algorithmId,
    candidates: platformRankingCandidates,
    limit: displayLimit,
  }) : null, [displayLimit, participant.algorithmId, participant.ready, participant.userId, platformRankingCandidates])
  const {
    recommendations: rankedPlatformCards,
    loading: rankingLoading,
    fallbackUsed,
    warnings: rankingWarnings,
  } = useExperimentRanking(
    experiment,
    platformRankingInput,
  )
  const displayCards = useMemo(() => (
    orderByRecommendationRank(recommendationCards, rankedPlatformCards, (card) => card.id).slice(0, displayLimit)
  ), [displayLimit, rankedPlatformCards, recommendationCards])
  const activeCard = displayCards[activeIndex] ?? null
  const activeRecommendationInput = useMemo(() => activeCard && participant.ready ? {
    userId: participant.userId,
    algorithmId: participant.algorithmId,
    candidates: platformCandidates(displayCards),
    sourceVideoId: activeCard.id,
    limit: experimentRecommendationLimit(experiment, Math.max(0, displayCards.length - 1)),
  } : null, [activeCard, displayCards, experiment, participant.algorithmId, participant.ready, participant.userId])
  const { recommendations: activeRecommendations, loading: recommendationLoading } = useExperimentRanking(
    experiment,
    activeRecommendationInput,
  )
  const activeFeedback = activeCard ? feedbackForVideo(feedbackByVideo, activeCard.id) : {}
  const feedbackComplete = activeCard ? isExperimentFeedbackComplete(experiment, activeFeedback) : true
  const feedbackRequirementMessage = experimentFeedbackRequirementMessage(experiment, activeFeedback)
  const canLoadMoreExperimentVideos = Boolean(nextCursor && displayCards.length < Math.max(1, experiment.interactionDepth))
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

  const {
    onPlaying: onShortVideoPlaying,
    onNotPlaying: onShortVideoNotPlaying,
  } = usePlaybackWatchTime({
    videoId: activeCard?.id ?? '',
    enabled: Boolean(activeCard),
    thresholdMs: IMPLICIT_WATCH_THRESHOLD_MS,
    onThreshold: () => {
      if (!activeCard) return
      if (!participant.preview) {
        postView(activeCard.id).catch(() => {
          /* View counting is best-effort. */
        })
      }
      if (requiresImplicit) patchFeedbackForVideo(setFeedbackByVideo, activeCard.id, { implicit: true })
    },
    onComplete: (watchTimeMs) => {
      if (!requiresImplicit || !activeCard) return
      recordExperimentEvent({
        videoId: activeCard.id,
        eventType: 'watch_time',
        watchTimeMs,
        algorithmId,
        rank: activeIndex + 1,
        metadata: {
          format: 'short',
          source: 'platform',
          title: activeCard.title,
          feedbackType: 'implicit',
        },
      })
    },
  })

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, displayCards.length - 1)))
  }, [displayCards.length])

  useEffect(() => {
    if (!participant.ready || rankingLoading || recommendationLoading) return
    if (!activeCard?.id || seenImpressions.current.has(activeCard.id)) return
    seenImpressions.current.add(activeCard.id)
    recordExperimentEvent({
      videoId: activeCard.id,
      eventType: 'impression',
      algorithmId,
      rank: activeIndex + 1,
      recommendationSetId: `impression-platform-short-${activeCard.id}`,
      recommendedVideos: activeRecommendations,
      metadata: {
        format: 'short',
        source: 'platform',
        title: activeCard.title,
      },
    })
  }, [activeCard?.id, activeCard?.title, activeIndex, activeRecommendations, algorithmId, participant.ready, rankingLoading, recommendationLoading, recordExperimentEvent])

  useEffect(() => {
    if (!activeCard) {
      setVideo(null)
      setVideoError(null)
      return
    }

    const seq = ++videoSeq.current
    setVideo(null)
    setVideoError(null)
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
      .catch((err: unknown) => {
        if (seq === videoSeq.current) {
          setVideoError(errorMessage(err))
          markActiveUnavailableRef.current('platform-video-load-error')
        }
      })
      .finally(() => {
        if (seq === videoSeq.current) setVideoLoading(false)
      })
  }, [activeCard])

  const loadNextPage = useCallback(async () => {
    if (!nextCursor || loadingMore) return
    advanceAfterRanking.current = true
    setLoadingMore(true)
    setFeedError(null)
    try {
      const page = await getFeed({ sort: 'recommended', cursor: nextCursor, limit: 12 })
      setCards((items) => items.concat(page.items))
      setNextCursor(page.nextCursor)
      if (page.items.length === 0) advanceAfterRanking.current = false
    } catch (err) {
      setFeedError(errorMessage(err))
    } finally {
      setLoadingMore(false)
    }
  }, [loadingMore, nextCursor])

  useEffect(() => {
    if (!advanceAfterRanking.current || rankingLoading || loadingMore) return
    advanceAfterRanking.current = false
    if (activeIndex < displayCards.length - 1) setActiveIndex(activeIndex + 1)
  }, [activeIndex, displayCards.length, loadingMore, rankingLoading])

  const goPrev = useCallback(() => {
    setActiveIndex((index) => Math.max(0, index - 1))
  }, [])

  const goNext = useCallback(() => {
    if (activeIndex < displayCards.length - 1) {
      setActiveIndex((index) => Math.min(displayCards.length - 1, index + 1))
      return
    }
    if (canLoadMoreExperimentVideos) {
      void loadNextPage()
      return
    }
    onComplete()
  }, [activeIndex, canLoadMoreExperimentVideos, displayCards.length, loadNextPage, onComplete])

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

  async function react(kind: 'like' | 'dislike') {
    if (!video) return
    if (!user) {
      navigate('/login', { state: { from: location.pathname + location.search, role: 'participant' } })
      return
    }

    const previous = video
    const nextReaction: Reaction = video.myReaction === kind ? 'none' : kind
    let likeCount = video.likeCount
    let dislikeCount = video.dislikeCount
    if (video.myReaction === 'like') likeCount -= 1
    if (video.myReaction === 'dislike') dislikeCount -= 1
    if (nextReaction === 'like') likeCount += 1
    if (nextReaction === 'dislike') dislikeCount += 1

    setVideo({
      ...video,
      myReaction: nextReaction,
      likeCount: Math.max(0, likeCount),
      dislikeCount: Math.max(0, dislikeCount),
    })
    if (requiresLikeDislike) {
      recordExperimentEvent({
        videoId: video.id,
        eventType: 'like_dislike',
        liked: nextReaction === 'none' ? '' : nextReaction === 'like',
        algorithmId,
        rank: activeIndex + 1,
        metadata: {
          format: 'short',
          reaction: nextReaction,
          source: 'platform',
          title: video.title,
        },
      })
      patchFeedbackForVideo(setFeedbackByVideo, video.id, {
        likeDislike: nextReaction === 'like' || nextReaction === 'dislike' ? nextReaction : undefined,
      })
    }

    if (participant.preview) return

    try {
      const res = await setVideoReaction(video.id, nextReaction)
      setVideo((current) =>
        current ? { ...current, myReaction: res.myReaction, likeCount: res.likeCount, dislikeCount: res.dislikeCount } : current,
      )
    } catch {
      if (requiresLikeDislike) {
        patchFeedbackForVideo(setFeedbackByVideo, video.id, {
          likeDislike: previous.myReaction === 'like' || previous.myReaction === 'dislike' ? previous.myReaction : undefined,
        })
      }
      setVideo((current) =>
        current
          ? {
              ...current,
              myReaction: previous.myReaction,
              likeCount: previous.likeCount,
              dislikeCount: previous.dislikeCount,
            }
          : current,
      )
    }
  }

  if (loading) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }

  if (participant.assignmentError) {
    return <EmptyState title="Could not prepare the study" message={participant.assignmentError} />
  }

  if (!participant.ready || rankingLoading) {
    return <div className="page-fallback" role="status"><Spinner size={40} /><span>Preparing your assigned recommendations…</span></div>
  }

  if (feedError && cards.length === 0) {
    return (
      <EmptyState
        title="Could not load the feed"
        message={feedError}
        action={<Link to="/participant" className="btn">Back to code entry</Link>}
      />
    )
  }

  if (cards.length === 0) {
    return <EmptyState title="No videos yet" message="The selected dataset has no available videos." />
  }

  if (displayCards.length === 0) {
    return (
      <EmptyState
        title="No recommendations matched"
        message="The configured pre-filter removed the available videos."
        action={canLoadMoreExperimentVideos ? <button type="button" className="btn" onClick={() => void loadNextPage()}>Check more videos</button> : undefined}
      />
    )
  }

  const current = video ?? activeCard
  const progressTarget = Math.max(1, canLoadMoreExperimentVideos
    ? experiment.interactionDepth
    : Math.min(experiment.interactionDepth, displayCards.length))
  const progressValue = Math.min(activeIndex + 1, progressTarget)
  const progressPct = Math.min(100, Math.round((progressValue / progressTarget) * 100))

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
              onPlaying={onShortVideoPlaying}
              onPause={onShortVideoNotPlaying}
              onWaiting={onShortVideoNotPlaying}
              onEnded={onShortVideoNotPlaying}
              onError={() => {
                onShortVideoNotPlaying()
                markActiveUnavailable('platform-video-playback-error')
              }}
            />
          ) : current?.thumbnailUrl ? (
            <img className="shorts-poster" src={current.thumbnailUrl} alt="" />
          ) : (
            <div className="shorts-player-state">
              <Spinner size={36} />
            </div>
          )}

          {videoLoading && (
            <div className="shorts-player-state">
              <Spinner size={36} />
            </div>
          )}
          {videoError && <div className="shorts-error" role="alert">{videoError}</div>}

          {current && (
            <div className="shorts-overlay">
              <div className="shorts-channel">
                <Avatar name={current.channel.displayName} color={current.channel.avatarColor} size={32} />
                <span>{current.channel.displayName}</span>
              </div>
              <h2 className="shorts-title">{current.title}</h2>
              <div className="shorts-stats">
                {formatViews(current.viewCount)} {current.viewCount === 1 ? 'view' : 'views'} | {timeAgo(current.publishedAt)}
              </div>
            </div>
          )}
        </div>

        <div className="shorts-rail" aria-label="Short video controls">
          <button type="button" className="shorts-action" onClick={guardedGoPrev} disabled={activeIndex === 0} aria-disabled={!feedbackComplete} aria-label="Previous video">
            <ChevronIcon up size={22} />
            <span>Prev</span>
          </button>
          {requiresLikeDislike && (
            <>
              <button
                type="button"
                className={video?.myReaction === 'like' ? 'shorts-action active' : 'shorts-action'}
                onClick={() => void react('like')}
                disabled={!video}
                aria-label="Mark relevant"
              >
                <ThumbIcon filled={video?.myReaction === 'like'} size={22} />
                <span>Relevant</span>
              </button>
              <button
                type="button"
                className={video?.myReaction === 'dislike' ? 'shorts-action active' : 'shorts-action'}
                onClick={() => void react('dislike')}
                disabled={!video}
                aria-label="Mark not relevant"
              >
                <ThumbIcon down filled={video?.myReaction === 'dislike'} size={22} />
                <span>Not relevant</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="shorts-action"
            onClick={guardedGoNext}
            disabled={loadingMore}
            aria-disabled={!feedbackComplete}
            aria-label="Next video"
          >
            <ChevronIcon size={22} />
            <span>{loadingMore ? 'Load' : activeIndex >= displayCards.length - 1 && !canLoadMoreExperimentVideos ? 'Finish' : 'Next'}</span>
          </button>
        </div>
      </div>

      <aside className="shorts-study" aria-label="Experiment details">
        {/* Ranking diagnostics stay out of participant view (research integrity, contract C9); the
            server records every outcome for the dashboard. Researchers previewing still see them. */}
        {(participant.preview || participant.researcher) && (fallbackUsed || rankingWarnings.length > 0) && (
          <div className="form-error" role="status">
            <strong>Researcher preview only: </strong>
            {fallbackUsed ? 'The Python ranking could not run, so dataset order is being shown. ' : ''}
            {rankingWarnings.join(' ')}
          </div>
        )}
        <div className="shorts-study__eyebrow">Short-video experiment</div>
        <h1>{experiment.name}</h1>
        <div className="shorts-code">Code {experiment.code}</div>

        <div className="shorts-meter">
          <div className="shorts-meter__track" aria-hidden="true">
            <div className="shorts-meter__fill" style={{ width: `${progressPct}%` }} />
          </div>
          <div className="shorts-meter__label">
            <span>Interaction {progressValue}</span>
            <span>{progressTarget}</span>
          </div>
        </div>

        <div className="shorts-meta">
          <section>
            <h2>Study arm</h2>
            <div className="shorts-chip-list">
              <span className="shorts-chip">Assigned automatically</span>
            </div>
          </section>
          <section>
            <h2>Feedback</h2>
            <div className="shorts-chip-list">
              {experiment.feedbackTypes.map((type) => <span key={type} className="shorts-chip">{feedbackLabel(type)}</span>)}
            </div>
          </section>
        </div>

        {feedError && <div className="form-error" role="alert" style={{ marginTop: 16 }}>{feedError}</div>}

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
          renderTypes={panelFeedbackTypes}
        />

        <GuardNotice notice={guardNotice} />
        <div className="shorts-footer">
          {feedbackComplete ? <Link to="/participant" className="btn">Change code</Link> : <button type="button" className="btn" aria-disabled onClick={() => showGuardNotice(feedbackRequirementMessage)}>Change code</button>}
          <button type="button" className="btn btn-primary" onClick={guardedGoNext} disabled={loadingMore} aria-disabled={!feedbackComplete}>
            {activeIndex >= displayCards.length - 1 && !canLoadMoreExperimentVideos ? 'Continue' : 'Next'}
          </button>
        </div>
      </aside>
    </div>
  )
}
