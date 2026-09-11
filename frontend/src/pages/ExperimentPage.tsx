import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, FormEvent, SetStateAction } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { getFeed, getVideo, postView, setReaction as setVideoReaction } from '../api/endpoints.ts'
import type { Reaction, User, VideoCard, VideoFull } from '../api/types.ts'
import Avatar from '../components/Avatar.tsx'
import EmptyState from '../components/EmptyState.tsx'
import Spinner from '../components/Spinner.tsx'
import ExperimentFeedbackPanel from '../components/ExperimentFeedbackPanel.tsx'
import {
  experimentFeedbackRequirementMessage,
  isExperimentFeedbackComplete,
  useFeedbackNavigationGuard,
  type ExperimentFeedbackStatus,
} from '../lib/experimentFeedback.ts'
import type { AccountProfile } from '../context/AuthContext.tsx'
import { useAuth } from '../context/AuthContext.tsx'
import { formatViews, timeAgo } from '../lib/format.ts'
import { IMPLICIT_WATCH_THRESHOLD_MS, usePlaybackWatchTime } from '../lib/watchTime.ts'
import { isResearchPreviewMode } from '../lib/researchPreview.ts'
import {
  assignParticipantAlgorithm,
  existingDatasetVideoItems,
  experimentAlgorithmIds,
  experimentQuestionnaireSessionKey,
  experimentTrainingVideoIds,
  experimentVideoPhaseSessionKey,
  experimentWarmupVideoIds,
  findExperimentByCode,
  hydrateExternalVideoItemsFromDatabase,
  invitedParticipantId,
  loadPublishedExperimentByCodeFromBackend,
  parseExternalVideoIds,
  recordExperimentInteraction,
  recordExperimentQuestionnaireResponses,
  type ExperimentDisplayVideoItem,
  type ExperimentDraft,
  type ExperimentParticipantAssignment,
  type ExperimentRecommendationCandidate,
  type FeedbackType,
  type RecordExperimentInteractionInput,
} from '../lib/experiments.ts'
import { useExperimentRanking } from '../lib/useExperimentRanking.ts'
import HomePage from './HomePage.tsx'
import { ChevronIcon, ThumbIcon } from './watch/icons.tsx'

const PAGE_CSS = `
.shorts-experiment { min-height: calc(100vh - var(--navbar-h) - 48px); display: grid; grid-template-columns: minmax(280px, 1fr) minmax(240px, 320px); gap: 24px; align-items: center; }
.shorts-stage { display: grid; grid-template-columns: minmax(0, auto) 72px; gap: 14px; justify-content: center; align-items: center; min-width: 0; }
.shorts-frame { position: relative; width: min(420px, 100%); height: min(78vh, 760px); min-height: 560px; aspect-ratio: 9 / 16; overflow: hidden; border-radius: 8px; background: #000; box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45); }
.shorts-frame video, .shorts-frame img { width: 100%; height: 100%; object-fit: cover; }
.shorts-poster { filter: brightness(0.75); }
.shorts-player-state { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.38); color: #fff; }
.shorts-overlay { position: absolute; inset: auto 0 0; min-height: 45%; padding: 92px 16px 16px; display: flex; flex-direction: column; justify-content: flex-end; background: linear-gradient(180deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, 0.82)); color: #fff; pointer-events: none; }
.shorts-channel { display: flex; align-items: center; gap: 9px; min-width: 0; font-weight: 600; }
.shorts-channel span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shorts-title { margin-top: 10px; font-size: 17px; line-height: 1.3; font-weight: 650; overflow-wrap: anywhere; }
.shorts-stats { margin-top: 6px; color: rgba(255, 255, 255, 0.76); font-size: 12px; }
.shorts-error { position: absolute; left: 14px; right: 14px; bottom: 96px; padding: 10px 12px; border-radius: 8px; background: rgba(255, 78, 69, 0.18); color: #fff; font-size: 13px; }
.shorts-rail { display: grid; gap: 10px; align-self: end; padding-bottom: 10px; }
.shorts-action { display: inline-flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; width: 60px; min-height: 58px; border-radius: 8px; background: var(--chip); color: var(--text); font-size: 12px; font-weight: 600; }
.shorts-action:hover { background: var(--bg-hover); }
.shorts-action:disabled { opacity: 0.45; pointer-events: none; }
.shorts-action.active { color: #fff; background: var(--accent); }
.shorts-study { align-self: center; padding: 20px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.shorts-study__eyebrow { color: var(--text-2); font-size: 12px; text-transform: uppercase; letter-spacing: 0; }
.shorts-study h1 { margin-top: 6px; font-size: 22px; line-height: 1.2; font-weight: 650; overflow-wrap: anywhere; }
.shorts-code { display: inline-flex; align-items: center; height: 30px; margin-top: 12px; padding: 0 10px; border-radius: 8px; background: var(--chip); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.shorts-meter { margin-top: 18px; display: grid; gap: 8px; }
.shorts-meter__track { height: 7px; overflow: hidden; border-radius: 999px; background: var(--chip); }
.shorts-meter__fill { height: 100%; background: var(--accent); }
.shorts-meter__label { display: flex; justify-content: space-between; gap: 10px; color: var(--text-2); font-size: 12px; }
.shorts-meta { display: grid; gap: 14px; margin-top: 20px; }
.shorts-meta h2 { font-size: 13px; color: var(--text-2); font-weight: 500; margin-bottom: 8px; }
.shorts-chip-list { display: flex; flex-wrap: wrap; gap: 6px; }
.shorts-chip { display: inline-flex; align-items: center; min-height: 28px; padding: 4px 8px; border-radius: 8px; background: var(--chip); color: var(--text); font-size: 12px; }
.shorts-footer { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 22px; }
.external-player { position: relative; overflow: hidden; border-radius: 8px; background: #000; }
.external-player iframe, .external-player video { width: 100%; height: 100%; border: 0; display: block; }
.external-player--long { aspect-ratio: 16 / 9; }
.external-player--short { width: 100%; height: 100%; }
.external-player__state { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 18px; background: #111; color: #fff; text-align: center; }
.external-player__state code { max-width: 100%; overflow-wrap: anywhere; color: rgba(255, 255, 255, 0.78); }
.external-study { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 24px; align-items: start; }
.external-main { min-width: 0; }
.external-title { margin-top: 14px; font-size: 22px; line-height: 1.25; font-weight: 650; overflow-wrap: anywhere; }
.external-subtitle { margin-top: 6px; color: var(--text-2); }
.external-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.external-actions .active { color: #fff; background: var(--accent); }
.external-sidebar { display: grid; gap: 16px; }
.external-panel { padding: 18px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.external-panel h2 { font-size: 18px; font-weight: 650; margin-bottom: 8px; overflow-wrap: anywhere; }
.external-list { display: grid; gap: 8px; }
.external-row { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 10px; align-items: center; width: 100%; padding: 8px; border-radius: 8px; background: var(--bg-input); text-align: left; }
.external-row:hover, .external-row.active { background: var(--bg-hover); }
.external-row:disabled { opacity: 0.48; cursor: not-allowed; pointer-events: none; }
.external-thumb { display: flex; align-items: center; justify-content: center; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 6px; background: #111; color: #fff; font-size: 12px; }
.external-thumb img { width: 100%; height: 100%; object-fit: cover; }
.external-row strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.external-row span { display: block; margin-top: 2px; color: var(--text-2); font-size: 12px; }
.study-intro { width: min(720px, 100%); margin: 48px auto; padding: 28px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.study-intro__eyebrow { color: var(--text-2); font-size: 12px; font-weight: 600; }
.study-intro h1 { margin-top: 6px; font-size: 26px; line-height: 1.2; font-weight: 650; overflow-wrap: anywhere; }
.study-intro__text { margin-top: 18px; color: var(--text); line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.study-intro__actions { display: flex; justify-content: flex-end; margin-top: 24px; }
.questionnaire { width: min(760px, 100%); margin: 32px auto; }
.questionnaire__head { margin-bottom: 22px; }
.questionnaire__head h1 { margin-top: 6px; font-size: 26px; line-height: 1.2; font-weight: 650; }
.questionnaire__head p { margin-top: 8px; color: var(--text-2); line-height: 1.5; }
.questionnaire__form { display: grid; gap: 14px; }
.questionnaire__question { padding: 18px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.questionnaire__question legend, .questionnaire__question > label { display: block; width: 100%; margin-bottom: 12px; font-weight: 600; line-height: 1.45; }
.questionnaire__required { color: var(--text-2); font-weight: 400; }
.questionnaire__scale { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
.questionnaire__scale-option { display: grid; place-items: center; gap: 6px; min-height: 70px; padding: 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); text-align: center; cursor: pointer; }
.questionnaire__scale-option:has(input:checked) { border-color: var(--accent); background: var(--bg-hover); }
.questionnaire__scale-option input { accent-color: var(--accent); }
.questionnaire__scale-option span { font-size: 12px; line-height: 1.25; overflow-wrap: anywhere; }
.questionnaire__actions { display: flex; justify-content: flex-end; margin-top: 4px; }
@media (max-width: 980px) {
  .shorts-experiment { grid-template-columns: 1fr; align-items: start; }
  .shorts-study { order: -1; }
  .external-study { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  .shorts-experiment { gap: 16px; min-height: 0; }
  .shorts-stage { grid-template-columns: 1fr; }
  .shorts-frame { width: 100%; min-height: 0; height: auto; max-height: none; }
  .shorts-rail { grid-template-columns: repeat(auto-fit, minmax(64px, 1fr)); padding-bottom: 0; }
  .shorts-action { width: 100%; min-height: 50px; }
  .questionnaire__scale { grid-template-columns: 1fr; }
  .questionnaire__scale-option { grid-template-columns: 24px minmax(0, 1fr); place-items: center start; min-height: 48px; text-align: left; }
}
`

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

function errorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Could not reach the server. Check your connection and try again.'
}

export default function ExperimentPage() {
  const { code } = useParams()
  const { user, accountProfile, ready } = useAuth()
  const location = useLocation()
  const isResearcher = accountProfile?.accountType === 'researcher'
  const isPreview = isResearchPreviewMode(location.search, accountProfile?.accountType)
  const localExperiment = useMemo(
    () => findExperimentByCode(code, isResearcher ? user?.id : undefined),
    [code, isResearcher, user?.id],
  )
  const [backendExperiment, setBackendExperiment] = useState<ExperimentDraft | null>(null)
  const [backendLookupLoading, setBackendLookupLoading] = useState(false)
  const [databaseRevision, setDatabaseRevision] = useState(0)
  const [warmupComplete, setWarmupComplete] = useState(false)
  const [instructionsAccepted, setInstructionsAccepted] = useState(false)
  const [videoPhaseComplete, setVideoPhaseComplete] = useState(false)
  const [questionnaireComplete, setQuestionnaireComplete] = useState(false)
  const experiment = isResearcher ? (localExperiment ?? backendExperiment) : (backendExperiment ?? localExperiment)
  const sessionParticipantId = experiment && user
    ? invitedParticipantId(experiment.id, accountProfile?.participantId?.trim() || user.id)
    : ''
  const warmupSessionKey = experiment && user
    ? `yeh.warmup.complete.${experiment.id}.${sessionParticipantId}${isPreview ? '.preview' : ''}`
    : ''
  const instructionsSessionKey = experiment && user
    ? `yeh.instructions.complete.${experiment.id}.${sessionParticipantId}${isPreview ? '.preview' : ''}`
    : ''
  const videoPhaseSessionKey = experiment && sessionParticipantId
    ? `${experimentVideoPhaseSessionKey(experiment.id, sessionParticipantId)}${isPreview ? '.preview' : ''}`
    : ''
  const legacyTrainingSessionKey = experiment && sessionParticipantId
    ? `yeh.collection.complete.${experiment.id}.${sessionParticipantId}${isPreview ? '.preview' : ''}`
    : ''
  const questionnaireSessionKey = experiment && sessionParticipantId
    ? `${experimentQuestionnaireSessionKey(experiment.id, sessionParticipantId)}${isPreview ? '.preview' : ''}`
    : ''
  const requestedVideoId = useMemo(() => new URLSearchParams(location.search).get('video') ?? '', [location.search])
  const warmupIds = useMemo(() => (experiment ? experimentWarmupVideoIds(experiment) : []), [experiment])
  const warmupIdSet = useMemo(() => new Set(warmupIds), [warmupIds])
  const databaseVideos = useMemo(() => {
    void databaseRevision
    return experiment ? existingDatasetVideoItems(experiment) : []
  }, [databaseRevision, experiment])
  const selectedExistingVideos = useMemo(
    () => experiment?.datasetMode === 'existing' ? databaseVideos : [],
    [databaseVideos, experiment?.datasetMode],
  )
  const selectedExistingExternalVideos = useMemo(
    () => selectedExistingVideos.filter(
      (item) => item.source !== 'platform' && item.source !== 'unsupported' && !warmupIdSet.has(item.id),
    ),
    [selectedExistingVideos, warmupIdSet],
  )
  const selectedExistingPlatformVideos = useMemo(
    () => selectedExistingVideos.filter((item) => item.source === 'platform' && !warmupIdSet.has(item.id)),
    [selectedExistingVideos, warmupIdSet],
  )
  const parsedExternalVideos = useMemo(
    () => (experiment ? parseExternalVideoIds(experiment.videoIds).filter((video) => !warmupIdSet.has(video.id)) : []),
    [experiment, warmupIdSet],
  )
  const parsedExternalWarmupVideos = useMemo(
    () => (experiment && experiment.datasetMode !== 'existing' ? parseExternalVideoIds(experiment.warmupVideoIds) : []),
    [experiment],
  )
  const parsedTrainingVideos = useMemo(
    () => (
      experiment?.experimentPurpose === 'training'
      && experiment.trainingVideoSelection === 'predefined'
        ? parseExternalVideoIds(experiment.trainingVideoIds)
        : []
    ),
    [experiment],
  )
  const externalVideos = useMemo(
    () => {
      void databaseRevision
      if (!experiment) return []
      if (experiment.datasetMode === 'existing') return selectedExistingExternalVideos
      return hydrateExternalVideoItemsFromDatabase(experiment, parsedExternalVideos)
    },
    [databaseRevision, experiment, parsedExternalVideos, selectedExistingExternalVideos],
  )
  const existingMixedVideos = useMemo(
    () => selectedExistingVideos.filter((item) => item.playable && item.source !== 'unsupported' && !warmupIdSet.has(item.id)),
    [selectedExistingVideos, warmupIdSet],
  )
  const externalWarmupVideos = useMemo(
    () => {
      void databaseRevision
      if (!experiment) return []
      if (experiment.datasetMode === 'existing') {
        return selectedExistingVideos.filter(
          (item) => item.source !== 'platform' && item.source !== 'unsupported' && warmupIdSet.has(item.id),
        )
      }
      return hydrateExternalVideoItemsFromDatabase(experiment, parsedExternalWarmupVideos)
    },
    [databaseRevision, experiment, parsedExternalWarmupVideos, selectedExistingVideos, warmupIdSet],
  )
  const configuredTrainingVideos = useMemo(
    () => {
      void databaseRevision
      return experiment ? hydrateExternalVideoItemsFromDatabase(experiment, parsedTrainingVideos) : []
    },
    [databaseRevision, experiment, parsedTrainingVideos],
  )
  const trainingExternalVideos = useMemo(() => {
    const videos = new Map<string, ExperimentDisplayVideoItem>()
    for (const item of databaseVideos) {
      if (item.source !== 'platform' && item.source !== 'unsupported') videos.set(item.id, item)
    }
    for (const item of externalVideos) videos.set(item.id, item)
    for (const item of configuredTrainingVideos) videos.set(item.id, item)
    return Array.from(videos.values())
  }, [configuredTrainingVideos, databaseVideos, externalVideos])
  const trainingPlatformVideos = useMemo(
    () => databaseVideos.filter((item) => item.source === 'platform'),
    [databaseVideos],
  )

  useEffect(() => {
    if (!code) {
      setBackendExperiment(null)
      return
    }
    let cancelled = false
    setBackendLookupLoading(true)
    loadPublishedExperimentByCodeFromBackend(code)
      .then((result) => {
        if (cancelled) return
        setBackendExperiment(result?.experiment ?? null)
        if (result) setDatabaseRevision((value) => value + 1)
      })
      .catch(() => {
        if (!cancelled) setBackendExperiment(null)
      })
      .finally(() => {
        if (!cancelled) setBackendLookupLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [code])

  useEffect(() => {
    if (experiment) localStorage.setItem('yeh.activeExperimentCode', experiment.code)
  }, [experiment])

  useEffect(() => {
    if (!warmupSessionKey) {
      setWarmupComplete(false)
      return
    }
    setWarmupComplete(sessionStorage.getItem(warmupSessionKey) === 'true')
  }, [warmupSessionKey])

  useEffect(() => {
    if (!instructionsSessionKey) {
      setInstructionsAccepted(false)
      return
    }
    setInstructionsAccepted(sessionStorage.getItem(instructionsSessionKey) === 'true')
  }, [instructionsSessionKey])

  useEffect(() => {
    if (!videoPhaseSessionKey) {
      setVideoPhaseComplete(false)
      return
    }
    setVideoPhaseComplete(
      sessionStorage.getItem(videoPhaseSessionKey) === 'true'
      || sessionStorage.getItem(legacyTrainingSessionKey) === 'true',
    )
  }, [legacyTrainingSessionKey, videoPhaseSessionKey])

  useEffect(() => {
    if (!questionnaireSessionKey) {
      setQuestionnaireComplete(false)
      return
    }
    setQuestionnaireComplete(sessionStorage.getItem(questionnaireSessionKey) === 'true')
  }, [questionnaireSessionKey])

  if (!ready || (backendLookupLoading && !localExperiment)) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }

  if (!code || !experiment) {
    return (
      <EmptyState
        title="Experiment not found"
        message="Check the participant code and try again."
        action={<Link to="/participant" className="btn">Enter code</Link>}
      />
    )
  }

  if (experiment.status !== 'published' && !isResearcher) {
    return (
      <EmptyState
        title="Experiment unavailable"
        message="This study is not currently open to participants."
        action={<Link to="/participant" className="btn">Enter another code</Link>}
      />
    )
  }

  if (!user) {
    const from = location.pathname + location.search
    return <Navigate to={`/login?role=participant&from=${encodeURIComponent(from)}`} replace state={{ from, role: 'participant' }} />
  }

  if (experiment.participantInstructions.trim() && !instructionsAccepted) {
    return (
      <StudyInstructions
        experiment={experiment}
        onContinue={() => {
          sessionStorage.setItem(instructionsSessionKey, 'true')
          setInstructionsAccepted(true)
        }}
      />
    )
  }

  const hasQuestionnaire = experiment.endFormEnabled && experiment.questions.length > 0
  const completeVideoPhase = () => {
    sessionStorage.setItem(videoPhaseSessionKey, 'true')
    setVideoPhaseComplete(true)
  }

  if (videoPhaseComplete) {
    if (hasQuestionnaire && !questionnaireComplete) {
      return (
        <FinalQuestionnaire
          experiment={experiment}
          onComplete={() => {
            sessionStorage.setItem(questionnaireSessionKey, 'true')
            setQuestionnaireComplete(true)
          }}
        />
      )
    }
    return (
      <EmptyState
        title={isPreview ? 'Preview complete' : 'Study complete'}
        message={isPreview ? 'Preview mode is read-only. No responses or interactions were saved.' : 'Your responses have been saved. You can now leave this page.'}
        action={<Link to={isPreview ? '/researcher' : '/participant'} className="btn">{isPreview ? 'Return to dashboard' : 'Return to studies'}</Link>}
      />
    )
  }

  if (experiment.experimentPurpose === 'training') {
    return (
      <TrainingExperimentPhase
        experiment={experiment}
        externalItems={trainingExternalVideos}
        platformItems={trainingPlatformVideos}
        onComplete={completeVideoPhase}
      />
    )
  }

  if (warmupIds.length > 0 && !warmupComplete) {
    return (
      <MandatoryWarmupPhase
        experiment={experiment}
        videoIds={warmupIds}
        externalItems={externalWarmupVideos}
        onComplete={() => {
          sessionStorage.setItem(warmupSessionKey, 'true')
          setWarmupComplete(true)
        }}
      />
    )
  }

  if (experiment.datasetMode !== 'existing' || externalVideos.length > 0) {
    const sequentialVideos = experiment.datasetMode === 'existing' ? existingMixedVideos : externalVideos
    if (sequentialVideos.length === 0) {
      return (
        <EmptyState
          title="No external videos configured"
          message="This experiment expects video IDs, but no valid lines were provided."
          action={<Link to={isResearcher ? '/researcher/experiments/new' : '/participant'} className="btn">Back</Link>}
        />
      )
    }
    return experiment.videoFormat === 'short' ? (
      <ExternalShortExperimentView
        experiment={experiment}
        items={sequentialVideos}
        initialVideoId={requestedVideoId}
        onComplete={completeVideoPhase}
      />
    ) : (
      <ExternalLongExperimentView
        experiment={experiment}
        items={sequentialVideos}
        initialVideoId={requestedVideoId}
        onComplete={completeVideoPhase}
      />
    )
  }

  if (experiment.videoFormat === 'short') {
    return (
      <ShortExperimentView
        experiment={experiment}
        datasetItems={selectedExistingPlatformVideos}
        onComplete={completeVideoPhase}
      />
    )
  }

  return <HomePage experimentOverride={experiment} researcherVideos={selectedExistingPlatformVideos} preview={isPreview} />
}

function sourceLabel(item: ExperimentDisplayVideoItem): string {
  if (item.source === 'youtube') return 'YouTube'
  if (item.source === 'directUrl') return 'Direct video URL'
  if (item.source === 'platform') return 'Platform'
  return 'Unsupported source'
}

function metadataNumber(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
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

interface ExperimentParticipantState extends ExperimentParticipantAssignment {
  userProfile: string
  contactAgain: boolean
  ready: boolean
  preview: boolean
  assignmentError: string | null
}

function fallbackParticipantAssignment(experiment: ExperimentDraft, userId: string): ExperimentParticipantAssignment {
  const algorithmId = experimentAlgorithmIds(experiment)[0] ?? 'popularity'
  return {
    userId,
    algorithmId,
    assignmentMode: experiment.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin',
    assignmentSource: 'unassigned',
  }
}

function useExperimentParticipant(experiment: ExperimentDraft): ExperimentParticipantState {
  const { user, accountProfile } = useAuth()
  const location = useLocation()
  const preview = isResearchPreviewMode(location.search, accountProfile?.accountType)
  const identity = useMemo(
    () => participantIdentity(experiment.id, user, accountProfile),
    [accountProfile, experiment.id, user],
  )
  const [assignment, setAssignment] = useState<ExperimentParticipantAssignment>(() =>
    fallbackParticipantAssignment(experiment, identity.userId),
  )
  const [assignmentError, setAssignmentError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setAssignmentError(null)
    setAssignment(fallbackParticipantAssignment(experiment, identity.userId))
    if (preview) return
    void assignParticipantAlgorithm(experiment, identity)
      .then((next) => {
        if (!cancelled) setAssignment(next)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setAssignmentError(reason instanceof Error ? reason.message : 'Could not assign a study arm.')
      })
    return () => {
      cancelled = true
    }
  }, [experiment, identity, preview])

  return useMemo(
    () => ({
      ...identity,
      ...assignment,
      ready: assignment.userId === identity.userId && (preview || assignment.assignmentSource !== 'unassigned'),
      preview,
      assignmentError,
    }),
    [assignment, assignmentError, identity, preview],
  )
}

function useExperimentRecorder(experiment: ExperimentDraft, participant: ExperimentParticipantState) {
  return useCallback(
    async (input: Omit<RecordExperimentInteractionInput, 'userId'>) => {
      if (!participant.ready || participant.preview) return { syncState: 'synced' as const }
      const result = await recordExperimentInteraction(experiment, {
        userId: participant.userId,
        userProfile: participant.userProfile,
        contactAgain: participant.contactAgain,
        ...input,
        algorithmId: input.algorithmId ?? participant.algorithmId,
        metadata: {
          assignmentMode: participant.assignmentMode,
          assignmentSource: participant.assignmentSource,
          ...input.metadata,
        },
      })
      return { syncState: result.syncState, message: result.message }
    },
    [
      experiment,
      participant.algorithmId,
      participant.assignmentMode,
      participant.assignmentSource,
      participant.contactAgain,
      participant.ready,
      participant.preview,
      participant.userId,
      participant.userProfile,
    ],
  )
}

function orderByRecommendationRank<T>(
  items: T[],
  recommendations: Array<{ videoId: string }>,
  getId: (item: T) => string,
): T[] {
  const byId = new Map(items.map((item) => [getId(item), item]))
  const ranked = recommendations.map((recommendation) => byId.get(recommendation.videoId)).filter((item): item is T => Boolean(item))
  return ranked
}

function experimentRecommendationLimit(experiment: ExperimentDraft, available: number): number {
  return Math.max(0, Math.min(available, Math.max(1, experiment.recommendationLimit || 20)))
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

interface YouTubePlayer {
  destroy: () => void
  mute: () => void
  playVideo: () => void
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
  PlayerState: { PLAYING: number }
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

function externalEmbedUrl(item: ExperimentDisplayVideoItem): string {
  if (!item.embedUrl) return ''
  const url = new URL(item.embedUrl)
  url.searchParams.set('autoplay', '1')
  url.searchParams.set('mute', '1')
  url.searchParams.set('enablejsapi', '1')
  url.searchParams.set('origin', window.location.origin)
  return url.toString()
}

interface TrackedExternalPlayerProps {
  item: ExperimentDisplayVideoItem
  variant: 'long' | 'short'
  trackingEnabled: boolean
  watchThresholdMs?: number
  onWatchThreshold: () => void
  onWatchComplete: (watchTimeMs: number) => void
  onUnavailable: (reason: string) => void
}

function playerClassName(variant: 'long' | 'short'): string {
  return variant === 'short' ? 'external-player external-player--short' : 'external-player external-player--long'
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
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const { onPlaying, onNotPlaying } = usePlaybackWatchTime({
    videoId: item.id,
    enabled: trackingEnabled,
    thresholdMs: watchThresholdMs ?? IMPLICIT_WATCH_THRESHOLD_MS,
    onThreshold: onWatchThreshold,
    onComplete: onWatchComplete,
  })

  useEffect(() => {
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
            onStateChange: (event) => {
              if (event.data === api.PlayerState.PLAYING) onPlaying()
              else onNotPlaying()
            },
            onError: (event) => {
              onNotPlaying()
              onUnavailable(youtubePlaybackError(event.data))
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
  }, [item.id, onNotPlaying, onPlaying, onUnavailable])

  return (
    <div className={playerClassName(variant)}>
      <iframe
        ref={iframeRef}
        src={externalEmbedUrl(item)}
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
  const { onPlaying, onNotPlaying } = usePlaybackWatchTime({
    videoId: item.id,
    enabled: trackingEnabled,
    thresholdMs: watchThresholdMs ?? IMPLICIT_WATCH_THRESHOLD_MS,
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
        onPlaying={onPlaying}
        onPause={onNotPlaying}
        onWaiting={onNotPlaying}
        onEnded={onNotPlaying}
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
  const [video, setVideo] = useState<VideoFull | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const { onPlaying, onNotPlaying } = usePlaybackWatchTime({
    videoId: item.id,
    enabled: trackingEnabled && Boolean(video),
    thresholdMs: watchThresholdMs ?? IMPLICIT_WATCH_THRESHOLD_MS,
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
    if (loadError) onUnavailable('platform-video-load-error')
  }, [loadError, onUnavailable])

  if (loading) {
    return (
      <div className={playerClassName(variant)}>
        <div className="external-player__state"><Spinner size={32} /><span>Loading video...</span></div>
      </div>
    )
  }
  if (loadError || !video?.streamUrl) {
    return (
      <div className={playerClassName(variant)}>
        <div className="external-player__state"><strong>Video unavailable</strong><span>This study video could not be loaded.</span></div>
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
        onPlaying={onPlaying}
        onPause={onNotPlaying}
        onWaiting={onNotPlaying}
        onEnded={onNotPlaying}
        onError={() => {
          onNotPlaying()
          onUnavailable('platform-video-playback-error')
        }}
      />
    </div>
  )
}

function ExternalVideoPlayer(props: TrackedExternalPlayerProps) {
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
  useEffect(() => {
    onUnavailable(reason)
  }, [item.id, onUnavailable, reason])

  return (
    <div className={playerClassName(variant)}>
      <div className="external-player__state">
        <strong>Video unavailable</strong>
        <span>This video cannot be displayed and will not require feedback.</span>
        <code>{item.raw}</code>
      </div>
    </div>
  )
}

function StudyInstructions({
  experiment,
  onContinue,
}: {
  experiment: ExperimentDraft
  onContinue: () => void
}) {
  return (
    <section className="study-intro" aria-labelledby="study-instructions-title">
      <style>{PAGE_CSS}</style>
      <div className="study-intro__eyebrow">Before you begin</div>
      <h1 id="study-instructions-title">{experiment.name}</h1>
      <div className="study-intro__text">{experiment.participantInstructions}</div>
      <div className="study-intro__actions">
        <button type="button" className="btn btn-primary" onClick={onContinue}>
          Start study
        </button>
      </div>
    </section>
  )
}

const AGREEMENT_SCALE = [
  { value: 1, label: 'Strongly disagree' },
  { value: 2, label: 'Disagree' },
  { value: 3, label: 'Neither agree nor disagree' },
  { value: 4, label: 'Agree' },
  { value: 5, label: 'Strongly agree' },
]

const LIKERT_SCALE = [1, 2, 3, 4, 5].map((value) => ({
  value,
  label: String(value),
}))

function FinalQuestionnaire({
  experiment,
  onComplete,
}: {
  experiment: ExperimentDraft
  onComplete: () => void
}) {
  const { user, accountProfile } = useAuth()
  const location = useLocation()
  const preview = isResearchPreviewMode(location.search, accountProfile?.accountType)
  const [answers, setAnswers] = useState<Record<string, string | number>>({})
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const questions = experiment.questions.filter((question) => question.text.trim())
  const allAnswered = questions.every((question) => {
    const answer = answers[question.id]
    return question.type === 'text'
      ? typeof answer === 'string' && answer.trim().length > 0
      : typeof answer === 'number' && answer >= 1 && answer <= 5
  })
  useFeedbackNavigationGuard(!submitting, 'Submit the final questionnaire before leaving the study.')

  async function submitQuestionnaire(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!user || !allAnswered || submitting) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      if (preview) {
        onComplete()
        return
      }
      await recordExperimentQuestionnaireResponses(
        experiment,
        participantIdentity(experiment.id, user, accountProfile),
        questions.map((question) => {
          const answer = answers[question.id]
          return {
            questionId: question.id,
            answerText: question.type === 'text' && typeof answer === 'string' ? answer.trim() : '',
            answerValue: question.type !== 'text' && typeof answer === 'number' ? answer : null,
          }
        }),
      )
      onComplete()
    } catch (error) {
      setSubmitError(errorMessage(error))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="questionnaire" aria-labelledby="questionnaire-title">
      <style>{PAGE_CSS}</style>
      <div className="questionnaire__head">
        <div className="study-intro__eyebrow">Final step</div>
        <h1 id="questionnaire-title">A few final questions</h1>
        <p>Answer every question, then submit your responses to complete the study.</p>
      </div>
      <form className="questionnaire__form" onSubmit={submitQuestionnaire}>
        {questions.map((question, index) => {
          if (question.type === 'text') {
            return (
              <div className="questionnaire__question" key={question.id}>
                <label htmlFor={`question-${question.id}`}>
                  {index + 1}. {question.text} <span className="questionnaire__required">(required)</span>
                </label>
                <textarea
                  id={`question-${question.id}`}
                  className="input"
                  maxLength={10000}
                  required
                  value={typeof answers[question.id] === 'string' ? answers[question.id] : ''}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    setAnswers((current) => ({
                      ...current,
                      [question.id]: value,
                    }))
                  }}
                />
              </div>
            )
          }

          const scale = question.type === 'agreement' ? AGREEMENT_SCALE : LIKERT_SCALE
          return (
            <fieldset className="questionnaire__question" key={question.id}>
              <legend>
                {index + 1}. {question.text} <span className="questionnaire__required">(required)</span>
              </legend>
              <div className="questionnaire__scale">
                {scale.map((option) => (
                  <label className="questionnaire__scale-option" key={option.value}>
                    <input
                      type="radio"
                      name={`question-${question.id}`}
                      value={option.value}
                      required
                      checked={answers[question.id] === option.value}
                      onChange={() => setAnswers((current) => ({
                        ...current,
                        [question.id]: option.value,
                      }))}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )
        })}
        {submitError && <div className="form-error" role="alert">{submitError}</div>}
        <div className="questionnaire__actions">
          <button type="submit" className="btn btn-primary" disabled={!allAnswered || submitting}>
            {submitting ? 'Submitting...' : 'Submit and complete study'}
          </button>
        </div>
      </form>
    </section>
  )
}

function stableVideoHash(value: string): number {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function stableVideoOrder(videoIds: string[], seed: string): string[] {
  return Array.from(new Set(videoIds)).sort(
    (left, right) => stableVideoHash(`${seed}:${left}`) - stableVideoHash(`${seed}:${right}`),
  )
}

function TrainingExperimentPhase({
  experiment,
  externalItems,
  platformItems,
  onComplete,
}: {
  experiment: ExperimentDraft
  externalItems: ExperimentDisplayVideoItem[]
  platformItems: ExperimentDisplayVideoItem[]
  onComplete: () => void
}) {
  const { user, accountProfile } = useAuth()
  const participantId = participantIdentity(experiment.id, user, accountProfile).userId
  const target = Math.max(1, experiment.interactionDepth)
  const predefinedIds = useMemo(() => experimentTrainingVideoIds(experiment), [experiment])
  const configuredIds = useMemo(
    () => [
      ...externalItems.filter((item) => item.playable).map((item) => item.id),
      ...platformItems.filter((item) => item.playable).map((item) => item.id),
    ],
    [externalItems, platformItems],
  )
  const [platformVideoIds, setPlatformVideoIds] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const needsPlatformSample = experiment.trainingVideoSelection === 'random'
    && externalItems.length === 0
    && platformItems.length === 0

  useEffect(() => {
    if (!needsPlatformSample) {
      setPlatformVideoIds([])
      setLoading(false)
      setLoadError(null)
      return
    }

    let cancelled = false
    setLoading(true)
    setLoadError(null)
    async function loadCandidates() {
      const candidates: VideoCard[] = []
      let cursor: string | null = null
      let pageCount = 0
      const desiredPoolSize = Math.min(500, Math.max(target, target * 3))
      do {
        pageCount += 1
        const page = await getFeed({
          sort: 'recommended',
          cursor: cursor ?? undefined,
          limit: Math.min(50, desiredPoolSize - candidates.length),
        })
        candidates.push(...page.items)
        cursor = page.nextCursor
        if (page.items.length === 0) break
      } while (cursor && candidates.length < desiredPoolSize && pageCount < 10)

      if (!cancelled) {
        setPlatformVideoIds(
          stableVideoOrder(candidates.map((video) => video.id), `${experiment.id}:${participantId}`).slice(0, target),
        )
      }
    }

    loadCandidates()
      .catch((loadFailure: unknown) => {
        if (!cancelled) setLoadError(errorMessage(loadFailure))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [experiment.id, needsPlatformSample, participantId, target])

  const videoIds = useMemo(() => {
    if (experiment.trainingVideoSelection === 'predefined') return predefinedIds
    if (configuredIds.length > 0) {
      return stableVideoOrder(configuredIds, `${experiment.id}:${participantId}`).slice(0, target)
    }
    return platformVideoIds
  }, [
    configuredIds,
    experiment.id,
    experiment.trainingVideoSelection,
    participantId,
    platformVideoIds,
    predefinedIds,
    target,
  ])

  if (loading) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }

  if (loadError) {
    return (
      <EmptyState
        title="Could not load the study videos"
        message={loadError}
        action={<Link to="/participant" className="btn">Back to code entry</Link>}
      />
    )
  }
  if (videoIds.length === 0) {
    return (
      <EmptyState
        title="No study videos available"
        message="The configured dataset does not contain videos for this study."
        action={<Link to="/participant" className="btn">Back to code entry</Link>}
      />
    )
  }

  return (
    <MandatoryWarmupPhase
      experiment={experiment}
      videoIds={videoIds}
      externalItems={externalItems}
      phase="collection"
      onComplete={onComplete}
    />
  )
}

function MandatoryWarmupPhase({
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
  useFeedbackNavigationGuard(!feedbackComplete, feedbackRequirementMessage)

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
      window.alert(feedbackRequirementMessage)
      return
    }
    setActiveIndex((index) => Math.max(0, index - 1))
  }

  function continueWarmup() {
    if (!feedbackComplete) {
      window.alert(feedbackRequirementMessage)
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

function ExternalLongExperimentView({
  experiment,
  items,
  initialVideoId = '',
  onComplete,
}: {
  experiment: ExperimentDraft
  items: ExperimentDisplayVideoItem[]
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
  useFeedbackNavigationGuard(Boolean(active && !feedbackComplete), feedbackRequirementMessage)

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
          format: 'long',
          source: active.source,
          sourceId: active.sourceId,
          title: active.title,
          availabilityReason: reason,
        },
      })
    },
    [active, activeIndex, algorithmId, recordExperimentEvent],
  )

  const guardedGoPrev = useCallback(() => {
    if (!feedbackComplete) {
      window.alert(feedbackRequirementMessage)
      return
    }
    goPrev()
  }, [feedbackComplete, feedbackRequirementMessage, goPrev])

  const guardedGoNext = useCallback(() => {
    if (!feedbackComplete) {
      window.alert(feedbackRequirementMessage)
      return
    }
    if (activeIndex >= displayItems.length - 1) {
      if (!allVideosComplete) {
        window.alert('Complete the required feedback for every study video before continuing.')
        return
      }
      onComplete()
      return
    }
    goNext()
  }, [activeIndex, allVideosComplete, displayItems.length, feedbackComplete, feedbackRequirementMessage, goNext, onComplete])

  const selectStudyVideo = useCallback(
    (index: number) => {
      if (index === activeIndex || feedbackComplete) {
        setActiveIndex(index)
        return
      }
      window.alert(feedbackRequirementMessage)
    },
    [activeIndex, feedbackComplete, feedbackRequirementMessage, setActiveIndex],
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
      recommendationSetId: `impression-external-long-${active.id}`,
      recommendedVideos: activeRecommendations,
      metadata: {
        format: 'long',
        source: active.source,
        sourceId: active.sourceId,
        title: active.title,
      },
    })
  }, [active, activeIndex, activeRecommendations, algorithmId, participant.ready, rankingLoading, recommendationLoading, recordExperimentEvent])

  if (participant.assignmentError) {
    return <EmptyState title="Could not prepare the study" message={participant.assignmentError} />
  }
  if (!participant.ready || rankingLoading) {
    return <div className="page-fallback" role="status"><Spinner size={40} /><span>Preparing your assigned recommendations…</span></div>
  }
  if (!active) {
    return <EmptyState title="No recommendations matched" message="The configured pre-filter removed every available video. Ask the researcher to review the filtering rules." />
  }

  return (
    <div className="external-study">
      <style>{PAGE_CSS}</style>
      <main className="external-main">
        {(fallbackUsed || rankingWarnings.length > 0) && (
          <div className="form-error" role="status">
            {fallbackUsed ? 'The Python ranking could not run, so dataset order is being shown. ' : ''}
            {rankingWarnings.join(' ')}
          </div>
        )}
        <ExternalVideoPlayer
          item={active}
          variant="long"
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
                format: 'long',
                source: active.source,
                sourceId: active.sourceId,
                title: active.title,
                feedbackType: 'implicit',
              },
            })
          }}
        />
        <h1 className="external-title">{active.title}</h1>
        <div className="external-subtitle">
          {externalMetaLabel(active)}
        </div>
        <div className="external-actions" aria-label="Experiment video controls">
          <button type="button" className="btn" onClick={guardedGoPrev} disabled={activeIndex === 0} aria-disabled={!feedbackComplete}>
            Previous
          </button>
          <button type="button" className="btn btn-primary" onClick={guardedGoNext} aria-disabled={!feedbackComplete}>
            {activeIndex >= displayItems.length - 1 ? 'Continue' : 'Next'}
          </button>
        </div>
        <ExperimentFeedbackPanel
          experiment={experiment}
          videoId={active.id}
          title={active.title}
          algorithmId={algorithmId}
          rank={activeIndex + 1}
          format="long"
          source={active.source}
          sourceId={active.sourceId}
          status={activeFeedback}
          onStatusChange={patchActiveFeedback}
          onRecord={recordExperimentEvent}
        />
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

function ExternalShortExperimentView({
  experiment,
  items,
  initialVideoId = '',
  onComplete,
}: {
  experiment: ExperimentDraft
  items: ExperimentDisplayVideoItem[]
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
  const { activeIndex, goPrev, goNext } = useExternalNavigation(displayItems, initialVideoId)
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
  useFeedbackNavigationGuard(Boolean(active && !feedbackComplete), feedbackRequirementMessage)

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
          format: 'short',
          source: active.source,
          sourceId: active.sourceId,
          title: active.title,
          availabilityReason: reason,
        },
      })
    },
    [active, activeIndex, algorithmId, recordExperimentEvent],
  )

  const guardedGoPrev = useCallback(() => {
    if (!feedbackComplete) {
      window.alert(feedbackRequirementMessage)
      return
    }
    goPrev()
  }, [feedbackComplete, feedbackRequirementMessage, goPrev])

  const guardedGoNext = useCallback(() => {
    if (!feedbackComplete) {
      window.alert(feedbackRequirementMessage)
      return
    }
    if (activeIndex >= displayItems.length - 1) {
      if (!allVideosComplete) {
        window.alert('Complete the required feedback for every study video before continuing.')
        return
      }
      onComplete()
      return
    }
    goNext()
  }, [activeIndex, allVideosComplete, displayItems.length, feedbackComplete, feedbackRequirementMessage, goNext, onComplete])

  useEffect(() => {
    if (!active || !participant.ready || rankingLoading || recommendationLoading) return
    if (seenImpressions.current.has(active.id)) return
    seenImpressions.current.add(active.id)
    recordExperimentEvent({
      videoId: active.id,
      eventType: 'impression',
      algorithmId,
      rank: activeIndex + 1,
      recommendationSetId: `impression-external-short-${active.id}`,
      recommendedVideos: activeRecommendations,
      metadata: {
        format: 'short',
        source: active.source,
        sourceId: active.sourceId,
        title: active.title,
      },
    })
  }, [active, activeIndex, activeRecommendations, algorithmId, participant.ready, rankingLoading, recommendationLoading, recordExperimentEvent])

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
    return <EmptyState title="Could not prepare the study" message={participant.assignmentError} />
  }
  if (!participant.ready || rankingLoading) {
    return <div className="page-fallback" role="status"><Spinner size={40} /><span>Preparing your assigned recommendations…</span></div>
  }
  if (!active) {
    return <EmptyState title="No recommendations matched" message="The configured pre-filter removed every available video. Ask the researcher to review the filtering rules." />
  }

  return (
    <div className="shorts-experiment">
      <style>{PAGE_CSS}</style>
      <div className="shorts-stage">
        <div className="shorts-frame" aria-live="polite">
          <ExternalVideoPlayer
            item={active}
            variant="short"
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
                  format: 'short',
                  source: active.source,
                  sourceId: active.sourceId,
                  title: active.title,
                  feedbackType: 'implicit',
                },
              })
            }}
          />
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
            <span>{activeIndex >= displayItems.length - 1 ? 'Finish' : 'Next'}</span>
          </button>
        </div>
      </div>

      <aside className="shorts-study" aria-label="Experiment details">
        {(fallbackUsed || rankingWarnings.length > 0) && (
          <div className="form-error" role="status">
            {fallbackUsed ? 'The Python ranking could not run, so dataset order is being shown. ' : ''}
            {rankingWarnings.join(' ')}
          </div>
        )}
        <div className="shorts-study__eyebrow">External short-video experiment</div>
        <h1>{experiment.name}</h1>
        <div className="shorts-code">Code {experiment.code}</div>
        <ExternalExperimentMeta experiment={experiment} activeIndex={activeIndex} availableVideos={displayItems.length} />
        <ExperimentFeedbackPanel
          experiment={experiment}
          videoId={active.id}
          title={active.title}
          algorithmId={algorithmId}
          rank={activeIndex + 1}
          format="short"
          source={active.source}
          sourceId={active.sourceId}
          status={activeFeedback}
          onStatusChange={patchActiveFeedback}
          onRecord={recordExperimentEvent}
        />
        <div className="shorts-footer">
          {feedbackComplete ? <Link to="/participant" className="btn">Change code</Link> : <button type="button" className="btn" aria-disabled onClick={() => window.alert(feedbackRequirementMessage)}>Change code</button>}
          <button type="button" className="btn btn-primary" onClick={guardedGoNext} aria-disabled={!feedbackComplete}>
            {activeIndex >= displayItems.length - 1 ? 'Continue' : 'Next'}
          </button>
        </div>
      </aside>
    </div>
  )
}

function ShortExperimentView({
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
  useFeedbackNavigationGuard(Boolean(activeCard && !feedbackComplete), feedbackRequirementMessage)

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
      window.alert(feedbackRequirementMessage)
      return
    }
    goPrev()
  }, [feedbackComplete, feedbackRequirementMessage, goPrev])

  const guardedGoNext = useCallback(() => {
    if (!feedbackComplete) {
      window.alert(feedbackRequirementMessage)
      return
    }
    goNext()
  }, [feedbackComplete, feedbackRequirementMessage, goNext])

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
        {(fallbackUsed || rankingWarnings.length > 0) && (
          <div className="form-error" role="status">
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

        <div className="shorts-footer">
          {feedbackComplete ? <Link to="/participant" className="btn">Change code</Link> : <button type="button" className="btn" aria-disabled onClick={() => window.alert(feedbackRequirementMessage)}>Change code</button>}
          <button type="button" className="btn btn-primary" onClick={guardedGoNext} disabled={loadingMore} aria-disabled={!feedbackComplete}>
            {activeIndex >= displayCards.length - 1 && !canLoadMoreExperimentVideos ? 'Continue' : 'Next'}
          </button>
        </div>
      </aside>
    </div>
  )
}
