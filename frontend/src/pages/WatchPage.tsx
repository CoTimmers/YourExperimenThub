import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { getRelated, getVideo, postView, setReaction } from '../api/endpoints.ts'
import type { Reaction, User, VideoCard as VideoCardData, VideoFull } from '../api/types.ts'
import Avatar from '../components/Avatar.tsx'
import EmptyState from '../components/EmptyState.tsx'
import ExperimentFeedbackPanel from '../components/ExperimentFeedbackPanel.tsx'
import {
  experimentFeedbackRequirementMessage,
  isExperimentFeedbackComplete,
  useFeedbackNavigationGuard,
  type ExperimentFeedbackStatus,
} from '../lib/experimentFeedback.ts'
import SubscribeButton from '../components/SubscribeButton.tsx'
import VideoCard from '../components/VideoCard.tsx'
import type { AccountProfile } from '../context/AuthContext.tsx'
import { useAuth } from '../context/AuthContext.tsx'
import { formatSubs, formatViews } from '../lib/format.ts'
import { usePlaybackWatchTime } from '../lib/watchTime.ts'
import { isResearchPreviewMode, withResearchPreview } from '../lib/researchPreview.ts'
import {
  assignParticipantAlgorithm,
  completedExperimentVideoCount,
  experimentAlgorithmIds,
  experimentVideoPhaseSessionKey,
  findExperimentByCode,
  invitedParticipantId,
  loadExperimentDatabase,
  loadPublishedExperimentByCodeFromBackend,
  markExperimentVideoComplete,
  recordExperimentInteraction,
  type ExperimentDraft,
  type ExperimentParticipantAssignment,
  type ExperimentRecommendationCandidate,
  type RecordExperimentInteractionInput,
} from '../lib/experiments.ts'
import { useExperimentRanking } from '../lib/useExperimentRanking.ts'
import CommentsSection from './watch/CommentsSection.tsx'
import DescriptionBox from './watch/DescriptionBox.tsx'
import WatchStyles from './watch/WatchStyles.tsx'
import { ShareIcon, ThumbIcon } from './watch/icons.tsx'

function participantIdentity(experimentId: string, user: User | null, accountProfile: AccountProfile | null) {
  return {
    userId: invitedParticipantId(
      experimentId,
      accountProfile?.participantId?.trim() || user?.handle || user?.id || 'unknown-participant',
    ),
    userProfile: user?.displayName ?? '',
    contactAgain: accountProfile?.contactAgain ?? false,
  }
}

function fallbackAssignment(experiment: ExperimentDraft, userId: string): ExperimentParticipantAssignment {
  return {
    userId,
    algorithmId: experimentAlgorithmIds(experiment)[0] ?? 'popularity',
    assignmentMode: experiment.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin',
    assignmentSource: 'unassigned',
  }
}

function feedbackForVideo(
  feedback: Record<string, ExperimentFeedbackStatus>,
  videoId: string,
): ExperimentFeedbackStatus {
  return feedback[videoId] ?? {}
}

function patchFeedbackForVideo(
  setFeedback: Dispatch<SetStateAction<Record<string, ExperimentFeedbackStatus>>>,
  videoId: string,
  patch: Partial<ExperimentFeedbackStatus>,
): void {
  setFeedback((current) => ({
    ...current,
    [videoId]: {
      ...(current[videoId] ?? {}),
      ...patch,
    },
  }))
}

function relatedCandidates(items: VideoCardData[]): ExperimentRecommendationCandidate[] {
  return items.map((item, index) => ({
    videoId: item.id,
    title: item.title,
    position: index + 1,
    providerId: item.channel.id,
    hasEngagementData: true,
    publishedAt: item.publishedAt,
    viewCount: item.viewCount,
  }))
}

function recordWatchExperimentEvent(
  experiment: ExperimentDraft | null,
  assignment: ExperimentParticipantAssignment | null,
  user: User | null,
  accountProfile: AccountProfile | null,
  preview: boolean,
  input: Omit<RecordExperimentInteractionInput, 'userId'>,
): Promise<{
  syncState: 'synced' | 'queued' | 'failed'
  message?: string
  completedVideoCount?: number
  videoPhaseComplete?: boolean
}> {
  if (preview || !experiment || !assignment || assignment.assignmentSource === 'unassigned') {
    return Promise.resolve({ syncState: 'synced' })
  }
  const identity = participantIdentity(experiment.id, user, accountProfile)
  return recordExperimentInteraction(experiment, {
    userId: identity.userId,
    userProfile: identity.userProfile,
    contactAgain: identity.contactAgain,
    ...input,
    algorithmId: input.algorithmId ?? assignment.algorithmId,
    metadata: {
      assignmentMode: assignment.assignmentMode,
      assignmentSource: assignment.assignmentSource,
      ...input.metadata,
    },
  }).then((result) => ({
    syncState: result.syncState,
    message: result.message,
    completedVideoCount: result.completedVideoCount,
    videoPhaseComplete: result.videoPhaseComplete,
  }))
}

export default function WatchPage() {
  const { id } = useParams()
  if (!id) return null
  return (
    <>
      <WatchStyles />
      {/* key remounts all per-video state (player, view timer, comments) on navigation */}
      <WatchView key={id} videoId={id} />
    </>
  )
}

function WatchView({ videoId }: { videoId: string }) {
  const { user, accountProfile, ready } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const isPreview = isResearchPreviewMode(location.search, accountProfile?.accountType, ready)
  const experimentCode = useMemo(() => new URLSearchParams(location.search).get('experiment') ?? '', [location.search])
  const recommendationRank = useMemo(() => {
    const value = Number(new URLSearchParams(location.search).get('rank'))
    return Number.isInteger(value) && value > 0 ? value : 1
  }, [location.search])
  const localExperiment = useMemo(() => {
    if (!experimentCode) return null
    const found = findExperimentByCode(experimentCode, accountProfile?.accountType === 'researcher' ? user?.id : undefined)
    return found?.datasetMode === 'existing' && found.videoFormat === 'long' ? found : null
  }, [accountProfile?.accountType, experimentCode, user?.id])
  const [backendExperiment, setBackendExperiment] = useState<ExperimentDraft | null>(null)
  const [backendExperimentLoading, setBackendExperimentLoading] = useState(Boolean(experimentCode))
  useEffect(() => {
    if (!experimentCode) {
      setBackendExperiment(null)
      setBackendExperimentLoading(false)
      return
    }
    let cancelled = false
    setBackendExperimentLoading(true)
    loadPublishedExperimentByCodeFromBackend(experimentCode)
      .then((result) => {
        if (cancelled) return
        const found = result?.experiment
        setBackendExperiment(found?.datasetMode === 'existing' && found.videoFormat === 'long' ? found : null)
      })
      .catch(() => {
        if (!cancelled) setBackendExperiment(null)
      })
      .finally(() => {
        if (!cancelled) setBackendExperimentLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [experimentCode])
  const activeExperiment = accountProfile?.accountType === 'researcher'
    ? localExperiment ?? backendExperiment
    : backendExperiment ?? localExperiment
  const experimentVideoAllowed = useMemo(() => {
    if (!activeExperiment) return true
    return loadExperimentDatabase(activeExperiment).videos.some((candidate) => (
      candidate.videoId === videoId && candidate.playable
    ))
  }, [activeExperiment, videoId])
  const [assignment, setAssignment] = useState<ExperimentParticipantAssignment | null>(null)
  const [assignmentError, setAssignmentError] = useState<string | null>(null)
  const identity = useMemo(
    () => activeExperiment
      ? participantIdentity(activeExperiment.id, user, accountProfile)
      : participantIdentity('', user, accountProfile),
    [accountProfile, activeExperiment, user],
  )
  const activeAssignment = activeExperiment
    ? assignment ?? fallbackAssignment(activeExperiment, identity.userId)
    : null
  const algorithmId = activeAssignment?.algorithmId ?? ''

  const [video, setVideo] = useState<VideoFull | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [attempt, setAttempt] = useState(0)

  const [related, setRelated] = useState<VideoCardData[] | null>(null)
  const [relatedError, setRelatedError] = useState(false)
  const [relatedAttempt, setRelatedAttempt] = useState(0)

  const [copied, setCopied] = useState(false)
  const [feedbackByVideo, setFeedbackByVideo] = useState<Record<string, ExperimentFeedbackStatus>>({})
  const sessionParticipantId = activeExperiment ? identity.userId : accountProfile?.participantId?.trim() || user?.id || ''
  const [completedVideoCount, setCompletedVideoCount] = useState(() =>
    activeExperiment && sessionParticipantId
      ? completedExperimentVideoCount(activeExperiment.id, sessionParticipantId)
      : 0,
  )

  const impressionFired = useRef(false)
  const unavailableFired = useRef(false)
  const reminted = useRef(false)
  const copiedTimer = useRef<number | null>(null)

  useEffect(() => {
    if (!activeExperiment) {
      setAssignment(null)
      setAssignmentError(null)
      return
    }
    let cancelled = false
    setAssignmentError(null)
    if (isPreview) {
      setAssignment(fallbackAssignment(activeExperiment, identity.userId))
      return
    }
    setAssignment(null)
    void assignParticipantAlgorithm(activeExperiment, identity)
      .then((next) => {
        if (!cancelled) setAssignment(next)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setAssignmentError(reason instanceof Error ? reason.message : 'Could not assign a study arm.')
      })
    return () => {
      cancelled = true
    }
  }, [activeExperiment, identity, isPreview])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    getVideo(videoId)
      .then((v) => {
        if (!cancelled) setVideo(v)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err : new Error('Failed to load video'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [videoId, attempt])

  useEffect(() => {
    let cancelled = false
    setRelated(null)
    setRelatedError(false)
    getRelated(videoId)
      .then((items) => {
        if (!cancelled) setRelated(items)
      })
      .catch(() => {
        if (!cancelled) setRelatedError(true)
      })
    return () => {
      cancelled = true
    }
  }, [videoId, relatedAttempt])

  const relatedRankingInput = useMemo(() => activeExperiment && activeAssignment && related ? {
    userId: activeAssignment.userId,
    algorithmId: activeAssignment.algorithmId,
    candidates: relatedCandidates(related),
    sourceVideoId: videoId,
    limit: Math.max(0, Math.min(related.length, Math.max(1, activeExperiment.recommendationLimit || 20))),
  } : null, [activeAssignment, activeExperiment, related, videoId])
  const {
    recommendations: rankedRelated,
    loading: relatedRankingLoading,
    settled: relatedRankingSettled,
    fallbackUsed: relatedRankingFallbackUsed,
    warnings: relatedRankingWarnings,
  } = useExperimentRanking(
    activeExperiment,
    relatedRankingInput,
  )
  const displayRelated = useMemo(() => {
    if (!activeExperiment || !activeAssignment || !related) return related
    if (!relatedRankingSettled) return null
    const byId = new Map(related.map((item) => [item.id, item]))
    return rankedRelated
      .map((recommendation) => byId.get(recommendation.videoId))
      .filter((item): item is VideoCardData => Boolean(item))
  }, [activeAssignment, activeExperiment, rankedRelated, related, relatedRankingSettled])
  const activeFeedback = feedbackForVideo(feedbackByVideo, videoId)
  const feedbackComplete = activeExperiment ? isExperimentFeedbackComplete(activeExperiment, activeFeedback) : true
  const requiresLikeDislike = activeExperiment?.feedbackTypes.includes('likeDislike') ?? false
  const requiresImplicit = activeExperiment?.feedbackTypes.includes('implicit') ?? false
  const panelFeedbackTypes = useMemo(
    () => activeExperiment?.feedbackTypes.filter((type) => type !== 'likeDislike') ?? [],
    [activeExperiment],
  )
  const feedbackRequirementMessage = activeExperiment
    ? experimentFeedbackRequirementMessage(activeExperiment, activeFeedback)
    : ''
  const experimentVideoTarget = activeExperiment ? Math.max(1, activeExperiment.interactionDepth) : 0
  const videoPhaseReady = Boolean(activeExperiment && completedVideoCount >= experimentVideoTarget)
  useFeedbackNavigationGuard(Boolean(activeExperiment && video && !feedbackComplete), feedbackRequirementMessage)

  useEffect(() => {
    if (!activeExperiment || !sessionParticipantId) {
      setCompletedVideoCount(0)
      return
    }
    setCompletedVideoCount(completedExperimentVideoCount(activeExperiment.id, sessionParticipantId))
  }, [activeExperiment, sessionParticipantId])

  useEffect(() => {
    if (!activeExperiment) return
    const onInteractionSync = (event: Event) => {
      const detail = (event as CustomEvent<{
        experimentId?: string
        syncState?: string
        acknowledgement?: { completedVideoCount?: number }
      }>).detail
      const acknowledgedCount = detail?.acknowledgement?.completedVideoCount
      if (
        detail?.experimentId === activeExperiment.id
        && detail.syncState === 'synced'
        && typeof acknowledgedCount === 'number'
      ) {
        setCompletedVideoCount((current) => Math.max(current, acknowledgedCount))
      }
    }
    window.addEventListener('yeh:experiment-interaction-sync', onInteractionSync)
    return () => window.removeEventListener('yeh:experiment-interaction-sync', onInteractionSync)
  }, [activeExperiment])

  useEffect(() => {
    if (!activeExperiment || !sessionParticipantId || !feedbackComplete) return
    setCompletedVideoCount(markExperimentVideoComplete(activeExperiment.id, sessionParticipantId, videoId))
  }, [activeExperiment, feedbackComplete, sessionParticipantId, videoId])

  const patchActiveFeedback = useCallback(
    (patch: Partial<ExperimentFeedbackStatus>) => {
      patchFeedbackForVideo(setFeedbackByVideo, videoId, patch)
    },
    [videoId],
  )
  const markVideoUnavailable = useCallback(
    (reason: string) => {
      patchFeedbackForVideo(setFeedbackByVideo, videoId, {
        unavailable: true,
        unavailableReason: reason,
      })
      if (unavailableFired.current) return
      unavailableFired.current = true
      recordWatchExperimentEvent(activeExperiment, activeAssignment, user, accountProfile, isPreview, {
        videoId,
        eventType: 'video_unavailable',
        algorithmId,
        metadata: {
          phase: 'recommendation',
          format: 'long',
          source: 'platform',
          title: video?.title ?? '',
          availabilityReason: reason,
        },
      })
    },
    [accountProfile, activeAssignment, activeExperiment, algorithmId, isPreview, user, video?.title, videoId],
  )

  const {
    onPlaying: onVideoPlaying,
    onNotPlaying: onVideoNotPlaying,
  } = usePlaybackWatchTime({
    videoId,
    enabled: Boolean(video),
    thresholdMs: 2000,
    onThreshold: () => {
      if (!isPreview) {
        postView(videoId).catch(() => {
          /* View counting is best-effort. */
        })
      }
      if (requiresImplicit) patchFeedbackForVideo(setFeedbackByVideo, videoId, { implicit: true })
    },
    onComplete: (watchTimeMs) => {
      if (!requiresImplicit) return
      recordWatchExperimentEvent(activeExperiment, activeAssignment, user, accountProfile, isPreview, {
        videoId,
        eventType: 'watch_time',
        watchTimeMs,
        algorithmId,
        metadata: {
          format: 'long',
          source: 'platform',
          title: video?.title ?? '',
          feedbackType: 'implicit',
        },
      })
    },
  })

  useEffect(
    () => () => {
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current)
    },
    [],
  )

  useEffect(() => {
    if (relatedRankingLoading || !video || !activeExperiment || !activeAssignment || activeAssignment.assignmentSource === 'unassigned' || impressionFired.current) return
    if (displayRelated === null && !relatedError) return
    impressionFired.current = true
    recordWatchExperimentEvent(activeExperiment, activeAssignment, user, accountProfile, isPreview, {
      videoId,
      eventType: 'impression',
      algorithmId,
      recommendationSetId: `impression-platform-long-${video.id}`,
      recommendedVideos: displayRelated?.map((item) => ({ videoId: item.id, title: item.title })) ?? [],
      metadata: {
        format: 'long',
        source: 'platform',
        title: video.title,
      },
    })
  }, [accountProfile, activeAssignment, activeExperiment, algorithmId, displayRelated, isPreview, relatedError, relatedRankingLoading, user, video, videoId])

  /** Private media tokens expire (6h TTL) — on a media error, refetch the video once to re-mint URLs. */
  function handleMediaError() {
    if (reminted.current) {
      markVideoUnavailable('platform-video-playback-error')
      return
    }
    reminted.current = true
    getVideo(videoId)
      .then((fresh) => {
        setVideo((prev) =>
          prev ? { ...prev, streamUrl: fresh.streamUrl, thumbnailUrl: fresh.thumbnailUrl } : fresh,
        )
      })
      .catch(() => {
        /* the player keeps showing its own error state */
      })
  }

  function finishExperimentVideoPhase() {
    if (!activeExperiment || !sessionParticipantId) return
    sessionStorage.setItem(
      `${experimentVideoPhaseSessionKey(activeExperiment.id, sessionParticipantId)}${isPreview ? '.preview' : ''}`,
      'true',
    )
  }

  async function react(kind: 'like' | 'dislike') {
    if (!video) return
    if (!user) {
      navigate('/login', { state: { from: location.pathname + location.search } })
      return
    }
    const previous = video
    const next: Reaction = video.myReaction === kind ? 'none' : kind
    let likeCount = video.likeCount
    let dislikeCount = video.dislikeCount
    if (video.myReaction === 'like') likeCount -= 1
    else if (video.myReaction === 'dislike') dislikeCount -= 1
    if (next === 'like') likeCount += 1
    else if (next === 'dislike') dislikeCount += 1
    setVideo({ ...video, myReaction: next, likeCount: Math.max(0, likeCount), dislikeCount: Math.max(0, dislikeCount) })
    if (requiresLikeDislike) {
      patchFeedbackForVideo(setFeedbackByVideo, video.id, {
        likeDislike: next === 'like' || next === 'dislike' ? next : undefined,
      })
      recordWatchExperimentEvent(activeExperiment, activeAssignment, user, accountProfile, isPreview, {
        videoId: video.id,
        eventType: 'like_dislike',
        liked: next === 'none' ? '' : next === 'like',
        algorithmId,
        metadata: {
          format: 'long',
          reaction: next,
          source: 'platform',
          title: video.title,
        },
      })
    }
    if (isPreview) return
    try {
      const res = await setReaction(video.id, next)
      setVideo((v) =>
        v ? { ...v, myReaction: res.myReaction, likeCount: res.likeCount, dislikeCount: res.dislikeCount } : v,
      )
    } catch {
      if (requiresLikeDislike) {
        patchFeedbackForVideo(setFeedbackByVideo, video.id, {
          likeDislike: previous.myReaction === 'like' || previous.myReaction === 'dislike' ? previous.myReaction : undefined,
        })
      }
      setVideo((v) =>
        v
          ? {
              ...v,
              myReaction: previous.myReaction,
              likeCount: previous.likeCount,
              dislikeCount: previous.dislikeCount,
            }
          : v,
      )
    }
  }

  async function share() {
    const url = window.location.href
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // Clipboard API unavailable (e.g. non-secure context) — legacy fallback.
      const ta = document.createElement('textarea')
      ta.value = url
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
    }
    setCopied(true)
    if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current)
    copiedTimer.current = window.setTimeout(() => {
      copiedTimer.current = null
      setCopied(false)
    }, 2000)
  }

  function handleSubscriptionChange(subscribed: boolean, subscriberCount: number) {
    setVideo((v) => (v ? { ...v, channel: { ...v.channel, isSubscribed: subscribed, subscriberCount } } : v))
  }

  if (loading || (experimentCode && backendExperimentLoading && !localExperiment)) return <WatchSkeleton />

  if (error || !video) {
    const status = error instanceof ApiError ? error.status : 0
    const unavailable = status === 401 || status === 403 || status === 404
    if (unavailable) {
      return (
        <EmptyState
          title="Video unavailable"
          message="This video may be private, have been removed, or the link may be incorrect."
          action={
            <Link to="/" className="btn">
              Go home
            </Link>
          }
        />
      )
    }
    return (
      <EmptyState
        title="Something went wrong"
        message={error?.message ?? 'Failed to load this video.'}
        action={
          <button type="button" className="btn" onClick={() => setAttempt((a) => a + 1)}>
            Retry
          </button>
        }
      />
    )
  }

  if (activeExperiment && !experimentVideoAllowed) {
    return (
      <EmptyState
        title="Video is not in this study"
        message="Return to the study recommendations and choose one of the configured videos. This video will not count toward completion."
        action={<Link to={`/experiment/${encodeURIComponent(activeExperiment.code)}`} className="btn">Return to study</Link>}
      />
    )
  }

  if (activeExperiment && assignmentError) {
    return <EmptyState title="Could not prepare the study" message={assignmentError} />
  }

  if (activeExperiment && !assignment) return <WatchSkeleton />

  const channelUrl = `/channel/${video.channel.handle}`

  return (
    <div className="watch-page">
      <div className="watch-main">
        <div className="watch-player">
          <video
            key={video.streamUrl}
            src={video.streamUrl}
            poster={video.thumbnailUrl ?? undefined}
            controls
            autoPlay
            muted
            playsInline
            onPlaying={onVideoPlaying}
            onPause={onVideoNotPlaying}
            onWaiting={onVideoNotPlaying}
            onEnded={onVideoNotPlaying}
            onError={() => {
              onVideoNotPlaying()
              handleMediaError()
            }}
          />
        </div>

        <h1 className="watch-title">{video.title}</h1>

        <div className="watch-actions">
          <div className="watch-owner">
            <Link to={channelUrl} aria-label={video.channel.displayName}>
              <Avatar name={video.channel.displayName} color={video.channel.avatarColor} size={40} />
            </Link>
            <div className="watch-owner__text">
              <Link to={channelUrl} className="watch-owner__name">
                {video.channel.displayName}
              </Link>
              <div className="watch-owner__subs">{formatSubs(video.channel.subscriberCount)}</div>
            </div>
            {isPreview ? (
              <span className="muted">Preview — subscription disabled</span>
            ) : (
              <SubscribeButton
                handle={video.channel.handle}
                isSubscribed={video.channel.isSubscribed}
                onChange={handleSubscriptionChange}
              />
            )}
          </div>
          <div className="watch-buttons">
            <div className="watch-pill">
              <button
                type="button"
                onClick={() => void react('like')}
                aria-pressed={video.myReaction === 'like'}
                aria-label="Like this video"
              >
                <ThumbIcon filled={video.myReaction === 'like'} />
                <span>{requiresLikeDislike ? 'Relevant' : formatViews(video.likeCount)}</span>
              </button>
              <span className="watch-pill__sep" aria-hidden="true" />
              <button
                type="button"
                onClick={() => void react('dislike')}
                aria-pressed={video.myReaction === 'dislike'}
                aria-label="Dislike this video"
              >
                <ThumbIcon down filled={video.myReaction === 'dislike'} />
                {requiresLikeDislike ? <span>Not relevant</span> : video.dislikeCount > 0 && <span>{formatViews(video.dislikeCount)}</span>}
              </button>
            </div>
            <button type="button" className="btn" onClick={() => void share()}>
              <ShareIcon />
              {copied ? 'Copied!' : 'Share'}
            </button>
          </div>
        </div>

        <DescriptionBox video={video} />

        {activeExperiment && (
          <>
            <ExperimentFeedbackPanel
              experiment={activeExperiment}
              videoId={video.id}
              title={video.title}
              algorithmId={algorithmId}
              rank={recommendationRank}
              format="long"
              source="platform"
              status={activeFeedback}
              onStatusChange={patchActiveFeedback}
              onRecord={(input) => recordWatchExperimentEvent(activeExperiment, activeAssignment, user, accountProfile, isPreview, input)}
              renderTypes={panelFeedbackTypes}
            />
            <section className="watch-study-progress" aria-label="Study progress">
              <div>
                <strong>Study progress</strong>
                <span>{Math.min(completedVideoCount, experimentVideoTarget)} of {experimentVideoTarget} videos completed</span>
              </div>
              {videoPhaseReady && (
                <Link
                  to={withResearchPreview(`/experiment/${encodeURIComponent(activeExperiment.code)}`, isPreview)}
                  className="btn btn-primary"
                  onClick={finishExperimentVideoPhase}
                >
                  {activeExperiment.endFormEnabled && activeExperiment.questions.length > 0
                    ? 'Continue to final questions'
                    : 'Complete study'}
                </Link>
              )}
            </section>
          </>
        )}

        {isPreview ? (
          <p className="muted">Comments are disabled in researcher preview mode.</p>
        ) : (
          <CommentsSection
            videoId={videoId}
            initialCount={video.commentCount}
            videoOwnerHandle={video.channel.handle}
          />
        )}
      </div>

      <aside className="watch-sidebar" aria-label="Related videos">
        {activeExperiment && relatedRankingSettled && (relatedRankingFallbackUsed || relatedRankingWarnings.length > 0) && (
          <div className="watch-error" role="status">
            <p>
              {relatedRankingFallbackUsed
                ? 'The configured Python ranking was unavailable, so this list uses the study fallback order.'
                : 'The ranking service returned a warning for this list.'}
            </p>
            {relatedRankingWarnings.length > 0 && <small>{relatedRankingWarnings.join(' ')}</small>}
          </div>
        )}
        {displayRelated === null && !relatedError && <RelatedSkeleton />}
        {relatedError && (
          <div className="watch-error">
            <p>Couldn't load related videos.</p>
            <button type="button" className="btn" onClick={() => setRelatedAttempt((a) => a + 1)}>
              Retry
            </button>
          </div>
        )}
        {displayRelated !== null && displayRelated.length === 0 && <p className="muted">No related videos.</p>}
        {displayRelated?.map((v, index) => (
          <VideoCard key={v.id} video={v} variant="row" experimentCode={activeExperiment?.code} rank={index + 1} preview={isPreview} />
        ))}
      </aside>
    </div>
  )
}

function RelatedSkeleton() {
  return (
    <>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} style={{ display: 'flex', gap: 8 }} aria-hidden="true">
          <div className="skeleton" style={{ width: 168, height: 94, borderRadius: 8, flexShrink: 0 }} />
          <div style={{ flex: 1 }}>
            <div className="skeleton" style={{ height: 14, width: '90%', marginBottom: 8 }} />
            <div className="skeleton" style={{ height: 12, width: '60%' }} />
          </div>
        </div>
      ))}
    </>
  )
}

function WatchSkeleton() {
  return (
    <div className="watch-page" aria-hidden="true">
      <div className="watch-main">
        <div className="skeleton" style={{ aspectRatio: '16 / 9', borderRadius: 'var(--radius)' }} />
        <div className="skeleton" style={{ height: 24, width: '70%', margin: '16px 0 12px' }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div className="skeleton" style={{ width: 40, height: 40, borderRadius: '50%', flexShrink: 0 }} />
          <div style={{ flex: 1 }}>
            <div className="skeleton" style={{ height: 14, width: 140, marginBottom: 6 }} />
            <div className="skeleton" style={{ height: 12, width: 90 }} />
          </div>
          <div className="skeleton" style={{ height: 36, width: 180, borderRadius: 18 }} />
        </div>
        <div className="skeleton" style={{ height: 100, marginTop: 16, borderRadius: 'var(--radius)' }} />
      </div>
      <div className="watch-sidebar">
        <RelatedSkeleton />
      </div>
    </div>
  )
}
