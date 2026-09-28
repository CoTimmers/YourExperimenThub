import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate, useLocation, useParams } from 'react-router-dom'
import EmptyState from '../components/EmptyState.tsx'
import Spinner from '../components/Spinner.tsx'
import { useAuth } from '../context/useAuth.ts'
import { isResearchPreviewMode } from '../lib/researchPreview.ts'
import {
  existingDatasetVideoItems,
  experimentQuestionnaireSessionKey,
  experimentVideoPhaseSessionKey,
  experimentWarmupVideoIds,
  findExperimentByCode,
  hydrateExternalVideoItemsFromDatabase,
  invitedParticipantId,
  loadOwnedExperimentByCodeFromBackend,
  loadPublishedExperimentByCodeFromBackend,
  parseExternalVideoIds,
  type ExperimentDisplayVideoItem,
  type ExperimentDraft,
} from '../lib/experiments.ts'
import HomePage from './HomePage.tsx'
import ExternalSequenceView from './experiment/ExternalSequenceView.tsx'
import FinalQuestionnaire from './experiment/FinalQuestionnaire.tsx'
import ShortExperimentView from './experiment/ShortExperimentView.tsx'
import StudyInstructions from './experiment/StudyInstructions.tsx'
import TrainingExperimentPhase from './experiment/TrainingPhase.tsx'
import MandatoryWarmupPhase from './experiment/WarmupPhase.tsx'

export default function ExperimentPage() {
  const { code } = useParams()
  const { user, accountProfile, ready } = useAuth()
  const location = useLocation()
  const isResearcher = accountProfile?.accountType === 'researcher'
  const isPreview = isResearchPreviewMode(location.search, accountProfile?.accountType)
  const userId = user?.id
  // Local copies are an offline fallback only; the server copy is authoritative
  // for participants and for researcher previews alike.
  const localExperiment = useMemo(
    () => findExperimentByCode(code, isResearcher ? userId : undefined),
    [code, isResearcher, userId],
  )
  const [backendExperiment, setBackendExperiment] = useState<ExperimentDraft | null>(null)
  const [backendLookupLoading, setBackendLookupLoading] = useState(false)
  const [backendLookupSettled, setBackendLookupSettled] = useState(false)
  const [databaseRevision, setDatabaseRevision] = useState(0)
  const [warmupComplete, setWarmupComplete] = useState(false)
  const [instructionsAccepted, setInstructionsAccepted] = useState(false)
  const [videoPhaseComplete, setVideoPhaseComplete] = useState(false)
  const [questionnaireComplete, setQuestionnaireComplete] = useState(false)
  const experiment = backendExperiment ?? (backendLookupSettled ? localExperiment : null)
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
    if (!code || !ready) {
      setBackendExperiment(null)
      setBackendLookupSettled(false)
      return
    }
    let cancelled = false
    setBackendLookupLoading(true)
    setBackendLookupSettled(false)
    async function lookup() {
      let result: Awaited<ReturnType<typeof loadPublishedExperimentByCodeFromBackend>> = null
      try {
        result = await loadPublishedExperimentByCodeFromBackend(code!)
      } catch {
        result = null
      }
      // Drafts are not published, so a researcher previewing their own draft
      // resolves it through the owner listing instead.
      if (!result && isResearcher && userId) {
        try {
          result = await loadOwnedExperimentByCodeFromBackend(code!, userId)
        } catch {
          result = null
        }
      }
      if (cancelled) return
      setBackendExperiment(result?.experiment ?? null)
      if (result) setDatabaseRevision((value) => value + 1)
    }
    void lookup().finally(() => {
      if (!cancelled) {
        setBackendLookupLoading(false)
        setBackendLookupSettled(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [code, isResearcher, ready, userId])

  useEffect(() => {
    if (!experiment) return
    try {
      localStorage.setItem('yeh.activeExperimentCode', experiment.code)
    } catch {
      /* Remembering the active code is a convenience only. */
    }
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

  if (!ready || backendLookupLoading || (!backendLookupSettled && Boolean(code))) {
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
    return (
      <ExternalSequenceView
        key={experiment.videoFormat}
        experiment={experiment}
        items={sequentialVideos}
        variant={experiment.videoFormat}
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
