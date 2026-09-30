import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { getRelated, getVideo, postView, setReaction } from '../api/endpoints.ts'
import type { Reaction, VideoCard as VideoCardData, VideoFull } from '../api/types.ts'
import Avatar from '../components/Avatar.tsx'
import EmptyState from '../components/EmptyState.tsx'
import ExperimentFeedbackPanel from '../components/ExperimentFeedbackPanel.tsx'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import {
  experimentFeedbackRequirementMessage,
  feedbackForVideo,
  isExperimentFeedbackComplete,
  patchFeedbackForVideo,
  requiredFeedbackTypes,
  useFeedbackNavigationGuard,
  type ExperimentFeedbackStatus,
} from '../lib/experimentFeedback.ts'
import {
  assignedParticipantState,
  previewParticipantState,
  useExperimentRecorder,
  useStudySession,
  type ExperimentParticipantState,
} from '../lib/experimentParticipant.ts'
import SubscribeButton from '../components/SubscribeButton.tsx'
import VideoCard, { type StudyCardState } from '../components/VideoCard.tsx'
import { useAuth } from '../context/useAuth.ts'
import { formatSubs, formatViews } from '../lib/format.ts'
import {
  ParticipantLanguageContext,
  participantStrings,
  rememberedStudyLanguage,
  useParticipantDictionary,
  useStudyLanguage,
} from '../lib/i18n/participant.ts'
import { IMPLICIT_WATCH_THRESHOLD_MS, usePlaybackWatchTime, watchEventMetadata } from '../lib/watchTime.ts'
import { usePreviewArm, withResearchPreview } from '../lib/researchPreview.ts'
import {
  completedExperimentVideoCount,
  configuredArmIds,
  existingDatasetVideoItems,
  experimentVideoPhaseSessionKey,
  impressionInteractionId,
  isStoredDatasetMode,
  markExperimentVideoComplete,
  writeSessionFlag,
} from '../lib/experiments.ts'
import { DEFAULT_PARTICIPANT_LANGUAGE, RANKING_LIMITS } from '../lib/experimentContract.ts'
import { lookupStudyByCode, rememberedExternalId, type ResolvedStudy } from '../lib/studySession.ts'
import { offeredInStudySlates, studySlateVideoIds, verifiedSlateRank } from '../lib/studySlates.ts'
import { researcherVideoCards } from '../lib/studyVideoCards.ts'
import { useStudySlate } from '../lib/useExperimentRanking.ts'
import StudyPreviewBar from './experiment/StudyPreviewBar.tsx'
import StudySaveNotice from './experiment/StudySaveNotice.tsx'
import RankingDiagnostics from './experiment/RankingDiagnostics.tsx'
import GuardNotice from './experiment/GuardNotice.tsx'
import { metadataNumber, useGuardNotice } from './experiment/shared.ts'
import CommentsSection from './watch/CommentsSection.tsx'
import DescriptionBox from './watch/DescriptionBox.tsx'
import WatchStyles from './watch/WatchStyles.tsx'
import { ShareIcon, ThumbIcon } from './watch/icons.tsx'

/**
 * Watch pages only run long-form studies whose videos live on the platform's
 * feed (a shared-dataset copy or a platform-video study); anything else is
 * treated as "no study".
 */
function longFormExistingStudy(study: ResolvedStudy | null): ResolvedStudy | null {
  return study && isStoredDatasetMode(study.experiment.datasetMode) && study.experiment.videoFormat === 'long' ? study : null
}

/**
 * A platform view counts after this much attentive playback (outside studies).
 * In a study the watch requirement is the server's (`STUDY_COMPLETION`).
 */
const WATCH_THRESHOLD_MS = 2000

const NO_STUDY_PARTICIPANT: ExperimentParticipantState = {
  userId: '',
  algorithmId: '',
  assignmentMode: 'roundRobin',
  assignmentSource: 'unassigned',
  ready: false,
  preview: false,
  researcher: false,
  assignmentError: null,
  completedVideoIds: [],
  skippedVideoIds: [],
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

/**
 * A platform video, or — with `?experiment=CODE` — one video of a long-form
 * study on an existing dataset. In a study the page is the study's, in its
 * participant language: no comments, reactions, subscriptions, sharing or
 * channel links, no live counters, no platform view or reaction is written;
 * the related list is the server slate of study videos. The position a video
 * had in the slate it was picked from travels in the navigation state and is
 * only used when this tab really received that slate (never `?rank=`), and a
 * participant can only open a video one of their slates offered.
 */
function WatchView({ videoId }: { videoId: string }) {
  const { user, accountProfile, ready } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const experimentCode = useMemo(() => new URLSearchParams(location.search).get('experiment') ?? '', [location.search])
  const claimedSlate = (location.state as Partial<StudyCardState> | null)?.studySlate

  // The study this video is watched in (`?experiment=CODE`): the owner previews it, participants take part.
  const [study, setStudy] = useState<ResolvedStudy | null>(null)
  const [studyLookupSettled, setStudyLookupSettled] = useState(false)
  useEffect(() => {
    if (!experimentCode || !ready) {
      setStudy(null)
      setStudyLookupSettled(false)
      return
    }
    let cancelled = false
    setStudyLookupSettled(false)
    void lookupStudyByCode(experimentCode, user ? { id: user.id, accountType: user.accountType } : null).then((result) => {
      if (cancelled) return
      setStudy(result.status === 'found' ? longFormExistingStudy(result.study) : null)
      setStudyLookupSettled(true)
    })
    return () => {
      cancelled = true
    }
  }, [experimentCode, ready, user])
  const activeExperiment = study?.experiment ?? null
  const owner = study?.owner === true
  const isPreview = owner
  // In a study (or while the study is being resolved) the platform chrome stays hidden.
  const inStudy = Boolean(experimentCode) && (!studyLookupSettled || Boolean(activeExperiment))
  const language = activeExperiment?.participantLanguage
    ?? (experimentCode ? rememberedStudyLanguage(experimentCode) : null)
    ?? DEFAULT_PARTICIPANT_LANGUAGE
  // A study page waits for its language's dictionary (no English flash); outside studies it is English.
  const dictionary = useParticipantDictionary(inStudy ? language : null)
  const t = dictionary ?? participantStrings(null)
  useStudyLanguage(inStudy ? language : null)

  const studyVideos = useMemo(() => (study ? existingDatasetVideoItems(study.database.videos) : []), [study])
  const studyRow = useMemo(() => study?.database.videos.find((candidate) => candidate.videoId === videoId) ?? null, [study, videoId])
  const experimentVideoAllowed = !study || Boolean(studyRow?.playable)
  const verifiedRank = activeExperiment ? verifiedSlateRank(activeExperiment.code, claimedSlate?.slateId, claimedSlate?.rank, videoId) : null
  // Participants only reach videos their own slates offered; the owner's preview may open any study video.
  const offeredToParticipant = !activeExperiment || owner || verifiedRank !== null || offeredInStudySlates(activeExperiment.code, videoId)

  const arms = useMemo(() => (activeExperiment ? configuredArmIds(activeExperiment) : []), [activeExperiment])
  const [previewArm, choosePreviewArm] = usePreviewArm(activeExperiment?.id ?? '', arms)
  const contactAgain = accountProfile?.contactAgain ?? false
  // A watch link never joins a study by itself: only a video one of this
  // account's slates offered (so the participant already joined through the
  // study page — instructions, warm-up) resumes the assignment here.
  const mayResumeStudy = Boolean(activeExperiment && !owner && user?.accountType === 'participant' && experimentVideoAllowed && offeredToParticipant)
  const session = useStudySession(
    mayResumeStudy ? activeExperiment : null,
    { preview: false, externalId: experimentCode && user ? rememberedExternalId(experimentCode) : null, contactAgain },
  )
  const assignment = session.assignment
  const participant = useMemo<ExperimentParticipantState>(() => {
    if (!activeExperiment) return NO_STUDY_PARTICIPANT
    if (owner) return previewParticipantState(activeExperiment, previewArm)
    if (assignment) return assignedParticipantState(activeExperiment, assignment, assignment.progress.completedVideoIds)
    const assignmentError = session.status === 'error' || session.status === 'needsExternalId'
      ? t.join[session.error?.kind ?? 'other']
      : user?.accountType !== 'participant'
        ? t.study.participantAccountMessage
        : null
    return { ...NO_STUDY_PARTICIPANT, assignmentError }
  }, [activeExperiment, assignment, owner, previewArm, session.error, session.status, t, user?.accountType])
  const algorithmId = participant.algorithmId
  const recordEvent = useExperimentRecorder(activeExperiment, participant)
  const studyReady = Boolean(activeExperiment && participant.ready && experimentVideoAllowed && offeredToParticipant)

  const [video, setVideo] = useState<VideoFull | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [attempt, setAttempt] = useState(0)

  const [related, setRelated] = useState<VideoCardData[] | null>(null)
  const [relatedError, setRelatedError] = useState(false)
  const [relatedAttempt, setRelatedAttempt] = useState(0)

  const [copied, setCopied] = useState(false)
  const [feedbackByVideo, setFeedbackByVideo] = useState<Record<string, ExperimentFeedbackStatus>>({})
  /** Participants: the server id; previews: `preview` (their progress is counted in this tab only). */
  const sessionParticipantId = owner ? 'preview' : assignment?.participantId ?? ''
  const serverCompletedCount = assignment?.progress.completedVideoCount ?? 0
  const [localCompletedCount, setLocalCompletedCount] = useState(0)
  const [acknowledgedCount, setAcknowledgedCount] = useState(0)
  const completedVideoCount = Math.max(localCompletedCount, serverCompletedCount, acknowledgedCount)

  const impressionFired = useRef(false)
  const relatedImpressionFired = useRef(false)
  const unavailableFired = useRef(false)
  /** Platform view (outside studies): posted once per mount, shown at once, reverted when the server did not count it. */
  const viewPosted = useRef(false)
  const [viewDelta, setViewDelta] = useState(0)
  const reminted = useRef(false)
  const copiedTimer = useRef<number | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setLoading(true)
    setError(null)
    getVideo(videoId, { signal })
      .then((v) => {
        if (!signal.aborted) setVideo(v)
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(err instanceof Error ? err : new Error('Failed to load video'))
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [videoId, attempt])

  // Outside a study: the platform's related videos. In a study the related list
  // is a server slate of study videos (below), never arbitrary platform videos.
  useEffect(() => {
    if (inStudy) {
      setRelated(null)
      setRelatedError(false)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    setRelated(null)
    setRelatedError(false)
    getRelated(videoId, { signal })
      .then((items) => {
        if (!signal.aborted) setRelated(items)
      })
      .catch(() => {
        if (!signal.aborted) setRelatedError(true)
      })
    return () => controller.abort()
  }, [inStudy, videoId, relatedAttempt])

  const studyCards = useMemo(
    () => researcherVideoCards(studyVideos.filter((item) => item.source === 'platform')),
    [studyVideos],
  )
  // Contract C13: the server ranks the playable study videos this participant has
  // not completed, excluding the one being watched; its slateId joins the impression.
  const slateInput = useMemo(() => activeExperiment && studyReady ? {
    code: activeExperiment.code,
    preview: participant.preview,
    participantId: participant.userId,
    algorithmId: participant.preview ? participant.algorithmId : '',
    sourceVideoId: videoId,
    limit: Math.min(RANKING_LIMITS.maxCandidates, Math.max(1, activeExperiment.recommendationLimit || 20)),
    localOrder: studyCards.filter((card) => card.id !== videoId).map((card) => card.id),
  } : null, [activeExperiment, participant.algorithmId, participant.preview, participant.userId, studyCards, studyReady, videoId])
  const {
    slate,
    loading: relatedRankingLoading,
    settled: relatedRankingSettled,
    failed: relatedRankingFailed,
    retry: retryRelatedRanking,
  } = useStudySlate(slateInput)
  const displayRelated = useMemo(() => {
    if (!activeExperiment) return related
    if (!relatedRankingSettled || !slate) return null
    const byId = new Map(studyCards.map((card) => [card.id, card]))
    return slate.videoIds
      .map((id) => byId.get(id))
      .filter((item): item is VideoCardData => Boolean(item))
  }, [activeExperiment, related, relatedRankingSettled, slate, studyCards])
  const activeFeedback = feedbackForVideo(feedbackByVideo, videoId)
  const feedbackComplete = activeExperiment ? isExperimentFeedbackComplete(activeExperiment, activeFeedback) : true
  // A study without configured feedback requires the watch threshold (the server completion rule).
  const requiresImplicit = activeExperiment ? requiredFeedbackTypes(activeExperiment).includes('implicit') : false
  const feedbackRequirementMessage = activeExperiment
    ? experimentFeedbackRequirementMessage(activeExperiment, activeFeedback, t, language)
    : ''
  // The target is the study depth, capped at the playable study videos there are.
  const playableStudyVideoCount = studyCards.length
  const experimentVideoTarget = activeExperiment
    ? Math.max(1, Math.min(Math.max(1, activeExperiment.interactionDepth), playableStudyVideoCount || 1))
    : 0
  const videoPhaseReady = Boolean(activeExperiment && completedVideoCount >= experimentVideoTarget)
  // A blocked link click says why (instead of doing nothing).
  const { notice: guardNotice, show: showGuardNotice } = useGuardNotice(feedbackComplete)
  useFeedbackNavigationGuard(Boolean(studyReady && video && !feedbackComplete), feedbackRequirementMessage, showGuardNotice)

  useEffect(() => {
    if (!activeExperiment || !sessionParticipantId) {
      setLocalCompletedCount(0)
      return
    }
    setLocalCompletedCount(completedExperimentVideoCount(activeExperiment.id, sessionParticipantId))
  }, [activeExperiment, sessionParticipantId])

  useEffect(() => {
    if (!activeExperiment) return
    const onInteractionSync = (event: Event) => {
      const detail = (event as CustomEvent<{
        experimentId?: string
        syncState?: string
        acknowledgement?: { completedVideoCount?: number }
      }>).detail
      const count = detail?.acknowledgement?.completedVideoCount
      if (detail?.experimentId === activeExperiment.id && detail.syncState === 'synced' && typeof count === 'number') {
        setAcknowledgedCount((current) => Math.max(current, count))
      }
    }
    window.addEventListener('yeh:experiment-interaction-sync', onInteractionSync)
    return () => window.removeEventListener('yeh:experiment-interaction-sync', onInteractionSync)
  }, [activeExperiment])

  useEffect(() => {
    if (!studyReady || !activeExperiment || !sessionParticipantId || !feedbackComplete) return
    setLocalCompletedCount(markExperimentVideoComplete(activeExperiment.id, sessionParticipantId, videoId))
  }, [activeExperiment, feedbackComplete, sessionParticipantId, studyReady, videoId])

  const patchActiveFeedback = useCallback(
    (patch: Partial<ExperimentFeedbackStatus>) => {
      patchFeedbackForVideo(setFeedbackByVideo, videoId, patch)
    },
    [videoId],
  )
  const rankForEvents: number | '' = verifiedRank ?? ''
  const markVideoUnavailable = useCallback(
    (reason: string) => {
      patchFeedbackForVideo(setFeedbackByVideo, videoId, {
        unavailable: true,
        unavailableReason: reason,
      })
      if (unavailableFired.current || !studyReady) return
      unavailableFired.current = true
      void recordEvent({
        videoId,
        eventType: 'video_unavailable',
        algorithmId,
        rank: rankForEvents,
        metadata: {
          phase: 'recommendation',
          format: 'long',
          source: 'platform',
          title: video?.title ?? '',
          availabilityReason: reason,
        },
      })
    },
    [algorithmId, rankForEvents, recordEvent, studyReady, video?.title, videoId],
  )

  const { onNotPlaying: onVideoNotPlaying, mediaHandlers } = usePlaybackWatchTime({
    videoId,
    enabled: Boolean(video),
    thresholdMs: inStudy ? IMPLICIT_WATCH_THRESHOLD_MS : WATCH_THRESHOLD_MS,
    // In a study the row's duration wins (the server caps the requirement with it, `watchRequirementDurationMs`).
    durationSeconds: studyRow?.durationSeconds || video?.durationSec,
    onThreshold: () => {
      // Outside studies only: a study never writes the platform's view counters or history.
      if (!inStudy && !viewPosted.current) {
        viewPosted.current = true
        // Optimistic: the counter moves now, without refetching the video; the
        // server says whether it counted this view (deduped per viewer per 6 h).
        setViewDelta(1)
        postView(videoId).then(
          (result) => {
            if (result?.counted === false) setViewDelta(0)
          },
          () => setViewDelta(0),
        )
      }
      if (requiresImplicit && studyReady) patchFeedbackForVideo(setFeedbackByVideo, videoId, { implicit: true })
    },
    onComplete: (report) => {
      if (!requiresImplicit || !studyReady) return
      void recordEvent({
        videoId,
        eventType: 'watch_time',
        watchTimeMs: report.watchTimeMs,
        algorithmId,
        rank: rankForEvents,
        metadata: {
          format: 'long',
          source: 'platform',
          title: video?.title ?? '',
          feedbackType: 'implicit',
          ...watchEventMetadata(report),
        },
      })
    },
  })
  const displayedVideo = useMemo(
    () => (video && viewDelta !== 0 ? { ...video, viewCount: video.viewCount + viewDelta } : video),
    [video, viewDelta],
  )

  useEffect(
    () => () => {
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current)
    },
    [],
  )

  // Impressions (contract "Participant impressions"): two separate sets.
  // 1. The watched video in the slate it was picked from — only when this
  //    account really received that slate: its id, the video's position there
  //    and that slate's videos (`role: 'watched'`).
  // 2. The related list shown next to it: one row for the list, keyed by the
  //    related slate (which excludes the watched video), `videoId` = the video
  //    it was shown next to (`role: 'related_list'`).
  useEffect(() => {
    if (!video || !studyReady || impressionFired.current || !activeExperiment) return
    if (verifiedRank === null || !claimedSlate?.slateId) {
      impressionFired.current = true
      return
    }
    impressionFired.current = true
    const originSlateId = claimedSlate.slateId
    void recordEvent({
      // One impression per (slate, video, position): reloads are deduplicated by the server.
      interactionId: impressionInteractionId({ participantId: participant.userId, slateId: originSlateId, videoId, position: verifiedRank }),
      videoId,
      eventType: 'impression',
      algorithmId,
      rank: verifiedRank,
      recommendationSetId: originSlateId,
      recommendedVideos: (studySlateVideoIds(activeExperiment.code, originSlateId) ?? []).map((id) => ({ videoId: id })),
      metadata: { role: 'watched', format: 'long', source: 'platform', title: video.title },
    })
  }, [activeExperiment, algorithmId, claimedSlate?.slateId, participant.userId, recordEvent, studyReady, verifiedRank, video, videoId])

  useEffect(() => {
    if (relatedRankingLoading || !video || !studyReady || relatedImpressionFired.current || !slate) return
    if (displayRelated === null) return
    relatedImpressionFired.current = true
    if (!slate.slateId || displayRelated.length === 0) return
    void recordEvent({
      interactionId: impressionInteractionId({ participantId: participant.userId, slateId: slate.slateId, videoId, position: 0 }),
      videoId,
      eventType: 'impression',
      algorithmId,
      rank: '',
      // The server slate of the related list (contract C13).
      recommendationSetId: slate.slateId,
      recommendedVideos: displayRelated.map((item) => ({ videoId: item.id, title: item.title })),
      metadata: { role: 'related_list', sourceVideoId: videoId, format: 'long', source: 'platform' },
    })
  }, [algorithmId, displayRelated, participant.userId, recordEvent, relatedRankingLoading, slate, studyReady, video, videoId])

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
    writeSessionFlag(experimentVideoPhaseSessionKey(activeExperiment.id, sessionParticipantId))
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
    try {
      const res = await setReaction(video.id, next)
      setVideo((v) =>
        v ? { ...v, myReaction: res.myReaction, likeCount: res.likeCount, dislikeCount: res.dislikeCount } : v,
      )
    } catch {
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

  const wrap = (node: ReactNode) => (
    <ParticipantLanguageContext.Provider value={language}>{node}</ParticipantLanguageContext.Provider>
  )
  const studyUrl = activeExperiment ? withResearchPreview(`/experiment/${encodeURIComponent(activeExperiment.code)}`, isPreview) : '/'

  if (!dictionary) return <ParticipantLoading />
  if (loading || (experimentCode && !studyLookupSettled)) return wrap(<WatchSkeleton />)

  if (error || !video) {
    const status = error instanceof ApiError ? error.status : 0
    const unavailable = status === 401 || status === 403 || status === 404
    if (inStudy) {
      return wrap(unavailable ? (
        <EmptyState
          title={t.watch.unavailableTitle}
          message={t.watch.unavailableMessage}
          action={<Link to={studyUrl} className="btn">{t.watch.returnToStudy}</Link>}
        />
      ) : (
        <EmptyState
          title={t.watch.errorTitle}
          message={t.watch.unavailableMessage}
          action={<button type="button" className="btn" onClick={() => setAttempt((a) => a + 1)}>{t.common.tryAgain}</button>}
        />
      ))
    }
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

  if (activeExperiment && (!experimentVideoAllowed || !offeredToParticipant)) {
    return wrap(
      <EmptyState
        title={t.watch.notInStudyTitle}
        message={t.watch.notInStudyMessage}
        action={<Link to={studyUrl} className="btn">{t.watch.returnToStudy}</Link>}
      />,
    )
  }

  if (activeExperiment && participant.assignmentError) {
    return wrap(
      <EmptyState
        title={t.study.joinErrorTitle}
        message={participant.assignmentError}
        action={<Link to={studyUrl} className="btn">{t.watch.returnToStudy}</Link>}
      />,
    )
  }

  if (activeExperiment && !participant.ready) return wrap(<WatchSkeleton />)

  const player = (
    <div className="watch-player">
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
          onVideoNotPlaying()
          handleMediaError()
        }}
      />
    </div>
  )

  if (activeExperiment) {
    // The study presents its own snapshot of the video (as on its cards), not the live platform channel.
    const studyChannelName = studyRow?.channelTitle || video.channel.displayName
    const hasQuestionnaire = activeExperiment.endFormEnabled && activeExperiment.questions.some((question) => question.text.trim())
    return wrap(
      <>
        {owner && (
          <StudyPreviewBar experiment={activeExperiment} arms={arms} arm={previewArm} onArmChange={choosePreviewArm} />
        )}
        {!owner && <StudySaveNotice experimentId={activeExperiment.id} />}
        <div className="watch-page">
          <div className="watch-main">
            {player}
            <h1 className="watch-title">{video.title}</h1>
            <div className="watch-actions">
              <div className="watch-owner">
                <Avatar name={studyChannelName} color={video.channel.avatarColor} size={40} />
                <div className="watch-owner__text">
                  <span className="watch-owner__name">{studyChannelName}</span>
                </div>
              </div>
            </div>

            <DescriptionBox
              video={video}
              study={{
                language,
                strings: t,
                viewCount: studyRow ? metadataNumber(studyRow.viewCount) ?? null : null,
                publishedAt: studyRow?.publishedAt ?? '',
              }}
            />

            <GuardNotice notice={guardNotice} />
            <ExperimentFeedbackPanel
              experiment={activeExperiment}
              videoId={video.id}
              title={video.title}
              algorithmId={algorithmId}
              rank={rankForEvents}
              format="long"
              source="platform"
              status={activeFeedback}
              onStatusChange={patchActiveFeedback}
              onRecord={recordEvent}
            />
            <section className="watch-study-progress" aria-label={t.watch.progressTitle}>
              <div>
                <strong>{t.watch.progressTitle}</strong>
                <span>{t.watch.progressCount(Math.min(completedVideoCount, experimentVideoTarget), experimentVideoTarget)}</span>
              </div>
              {videoPhaseReady && (
                <Link to={studyUrl} className="btn btn-primary" onClick={finishExperimentVideoPhase}>
                  {hasQuestionnaire ? t.phase.continueToQuestions : t.phase.completeStudy}
                </Link>
              )}
            </section>
          </div>

          <aside className="watch-sidebar" aria-label={t.watch.moreVideos}>
            {/* Ranking diagnostics are for researchers only: participants must not learn how the list was produced. */}
            {participant.researcher && relatedRankingSettled && <RankingDiagnostics slate={slate} />}
            {relatedRankingFailed ? (
              <div className="watch-error">
                <p>{t.ranking.failedTitle}</p>
                <button type="button" className="btn" onClick={retryRelatedRanking}>{t.common.tryAgain}</button>
              </div>
            ) : displayRelated === null ? (
              <RelatedSkeleton />
            ) : displayRelated.length === 0 ? (
              <p className="muted">{t.watch.noMoreVideos}</p>
            ) : (
              displayRelated.map((v) => {
                const position = slate ? slate.videoIds.indexOf(v.id) + 1 : 0
                return (
                  <VideoCard
                    key={v.id}
                    video={v}
                    variant="row"
                    experimentCode={activeExperiment.code}
                    rank={position > 0 ? position : undefined}
                    slateId={slate?.slateId || undefined}
                    preview={isPreview}
                  />
                )
              })
            )}
          </aside>
        </div>
      </>,
    )
  }

  const channelUrl = `/channel/${video.channel.handle}`

  return (
    <div className="watch-page">
      <div className="watch-main">
        {player}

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
            <SubscribeButton
              handle={video.channel.handle}
              isSubscribed={video.channel.isSubscribed}
              onChange={handleSubscriptionChange}
            />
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
                <span>{formatViews(video.likeCount)}</span>
              </button>
              <span className="watch-pill__sep" aria-hidden="true" />
              <button
                type="button"
                onClick={() => void react('dislike')}
                aria-pressed={video.myReaction === 'dislike'}
                aria-label="Dislike this video"
              >
                <ThumbIcon down filled={video.myReaction === 'dislike'} />
                {video.dislikeCount > 0 && <span>{formatViews(video.dislikeCount)}</span>}
              </button>
            </div>
            <button type="button" className="btn" onClick={() => void share()}>
              <ShareIcon />
              {copied ? 'Copied!' : 'Share'}
            </button>
          </div>
        </div>

        <DescriptionBox video={displayedVideo ?? video} />

        <CommentsSection
          videoId={videoId}
          initialCount={video.commentCount}
          videoOwnerHandle={video.channel.handle}
        />
      </div>

      <aside className="watch-sidebar" aria-label="Related videos">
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
        {displayRelated?.map((v) => (
          <VideoCard key={v.id} video={v} variant="row" />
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
