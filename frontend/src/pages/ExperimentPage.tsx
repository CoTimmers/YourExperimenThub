import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import EmptyState from '../components/EmptyState.tsx'
import Spinner from '../components/Spinner.tsx'
import { useAuth } from '../context/useAuth.ts'
import { completionRedirectUrl } from '../lib/completionUrl.ts'
import { DEFAULT_PARTICIPANT_LANGUAGE, type ParticipantLanguage } from '../lib/experimentContract.ts'
import {
  StudyParticipantContext,
  assignedParticipantState,
  previewParticipantState,
  useStudySession,
} from '../lib/experimentParticipant.ts'
import {
  configuredArmIds,
  existingDatasetVideoItems,
  experimentQuestionnaireSessionKey,
  experimentVideoPhaseSessionKey,
  experimentWarmupVideoIds,
  isStoredDatasetMode,
  loadPublishedStudyByCode,
  readSessionFlag,
  studySessionPrefix,
  writeSessionFlag,
} from '../lib/experiments.ts'
import {
  ParticipantLanguageContext,
  languageFromSearch,
  participantStrings,
  rememberStudyLanguage,
  rememberedStudyLanguage,
  useParticipantDictionary,
  useStudyLanguage,
  withLanguageParam,
} from '../lib/i18n/participant.ts'
import { searchWithPreview, usePreviewArm } from '../lib/researchPreview.ts'
import {
  EMPTY_STUDY_PROGRESS,
  resolvedStudyVideoIds,
  lookupStudyByCode,
  readExternalIdFromSearch,
  rememberExternalId,
  rememberedExternalId,
  resumeStage,
  type StudyLookup,
} from '../lib/studySession.ts'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import HomePage from './HomePage.tsx'
import ConsentStep from './experiment/ConsentStep.tsx'
import ExternalIdForm from './experiment/ExternalIdForm.tsx'
import ExternalSequenceView from './experiment/ExternalSequenceView.tsx'
import FinalQuestionnaire from './experiment/FinalQuestionnaire.tsx'
import ShortExperimentView from './experiment/ShortExperimentView.tsx'
import NoPlayableVideosLeft from './experiment/NoPlayableVideosLeft.tsx'
import StudyCompletion from './experiment/StudyCompletion.tsx'
import StudyInstructions from './experiment/StudyInstructions.tsx'
import StudyPreviewBar from './experiment/StudyPreviewBar.tsx'
import StudySaveNotice from './experiment/StudySaveNotice.tsx'
import TrainingExperimentPhase from './experiment/TrainingPhase.tsx'
import MandatoryWarmupPhase from './experiment/WarmupPhase.tsx'

interface StudyFlags {
  instructions: boolean
  warmup: boolean
  videos: boolean
  questionnaire: boolean
}

const NO_FLAGS: StudyFlags = { instructions: false, warmup: false, videos: false, questionnaire: false }

/** How long an anonymous visitor waits for the public study payload (its language) before the sign-in redirect. */
const ANONYMOUS_LANGUAGE_LOOKUP_MS = 4_000

/** Per-tab flags of one participant (server id) or of the owner preview (`preview`). */
function studyFlagKeys(experimentId: string, participantKey: string): Record<keyof StudyFlags, string> {
  const prefix = studySessionPrefix(experimentId, participantKey)
  return {
    instructions: `${prefix}.instructions`,
    warmup: `${prefix}.warmup-complete`,
    videos: experimentVideoPhaseSessionKey(experimentId, participantKey),
    questionnaire: experimentQuestionnaireSessionKey(experimentId, participantKey),
  }
}

function readFlags(keys: Record<keyof StudyFlags, string>): StudyFlags {
  return {
    instructions: readSessionFlag(keys.instructions),
    warmup: readSessionFlag(keys.warmup),
    videos: readSessionFlag(keys.videos),
    questionnaire: readSessionFlag(keys.questionnaire),
  }
}

function clearFlags(keys: Record<keyof StudyFlags, string>, experimentId: string): void {
  try {
    for (const key of Object.values(keys)) sessionStorage.removeItem(key)
    sessionStorage.removeItem(`${studySessionPrefix(experimentId, 'preview')}.completed-videos`)
  } catch {
    /* Nothing stored. */
  }
}

function PageSpinner({ label }: { label: string }) {
  return (
    <div className="page-fallback" role="status">
      <Spinner size={40} label={label} />
      <span>{label}</span>
    </div>
  )
}

/**
 * A study as its participant sees it (contract C12/C13), in the study's
 * participant language (C20): resolves the study, joins it with the
 * server-assigned identity (plus the recruitment id from the link, or the one
 * the participant types in manual-assignment studies), and resumes from the
 * server progress — completed videos are skipped, a stored questionnaire is
 * not asked again, a finished study shows the completion screen once every
 * answer reached the server. The owner gets a preview that records nothing,
 * with an arm picker. Query parameters never choose a video or a rank.
 */
export default function ExperimentPage() {
  const { code = '' } = useParams()
  const { user, ready, logout } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()

  const linkExternalId = useMemo(() => readExternalIdFromSearch(location.search), [location.search])
  useEffect(() => {
    // Signed-in only: an anonymous visitor keeps the id in the link, which the sign-in round trip carries.
    if (user && code && linkExternalId) rememberExternalId(code, linkExternalId)
  }, [code, linkExternalId, user])

  const [lookup, setLookup] = useState<{ key: string; result: StudyLookup } | null>(null)
  const [lookupAttempt, setLookupAttempt] = useState(0)
  const lookupKey = user && code ? `${user.id}\u0000${code}\u0000${lookupAttempt}` : ''
  useEffect(() => {
    if (!ready || !user || !code) return
    let cancelled = false
    const key = `${user.id}\u0000${code}\u0000${lookupAttempt}`
    void lookupStudyByCode(code, { id: user.id, accountType: user.accountType }).then((result) => {
      if (!cancelled) setLookup({ key, result })
    })
    return () => {
      cancelled = true
    }
  }, [code, lookupAttempt, ready, user])
  const currentLookup = lookup && lookup.key === lookupKey ? lookup.result : null
  const study = currentLookup?.status === 'found' ? currentLookup.study : null
  const experiment = study?.experiment ?? null
  const owner = study?.owner === true
  const participantAccount = user?.accountType === 'participant'

  // Anonymous visitors: the public payload of an open study tells the sign-in page its language.
  const [anonymousLookup, setAnonymousLookup] = useState<{ code: string; language: ParticipantLanguage | null } | null>(null)
  useEffect(() => {
    if (!ready || user || !code) return
    let cancelled = false
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), ANONYMOUS_LANGUAGE_LOOKUP_MS)
    loadPublishedStudyByCode(code, { signal: controller.signal })
      .then((published) => published?.experiment.participantLanguage ?? null, () => null)
      .then((language) => {
        if (!cancelled) setAnonymousLookup({ code, language })
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      cancelled = true
      clearTimeout(timeout)
      controller.abort()
    }
  }, [code, ready, user])

  const language: ParticipantLanguage = experiment?.participantLanguage
    ?? (anonymousLookup?.code === code ? anonymousLookup.language : null)
    ?? languageFromSearch(location.search)
    ?? (code ? rememberedStudyLanguage(code) : null)
    ?? DEFAULT_PARTICIPANT_LANGUAGE
  // Nothing of the study renders before its language's dictionary is loaded (no English flash).
  const dictionary = useParticipantDictionary(language)
  const t = dictionary ?? participantStrings(null)
  useStudyLanguage(language)
  useEffect(() => {
    if (experiment) rememberStudyLanguage(experiment.code, experiment.participantLanguage)
  }, [experiment])

  // The owner always previews; `?preview=1` keeps the banner and every study link in preview.
  const previewInUrl = new URLSearchParams(location.search).get('preview') === '1'
  useEffect(() => {
    if (owner && !previewInUrl) navigate({ pathname: location.pathname, search: searchWithPreview(location.search) }, { replace: true })
  }, [location.pathname, location.search, navigate, owner, previewInUrl])

  useEffect(() => {
    if (!experiment) return
    try {
      localStorage.setItem('yeh.activeExperimentCode', experiment.code)
    } catch {
      /* Remembering the active code is a convenience only. */
    }
  }, [experiment])

  const arms = useMemo(() => (experiment ? configuredArmIds(experiment) : []), [experiment])
  const [previewArm, choosePreviewArm] = usePreviewArm(experiment?.id ?? '', arms)
  const externalId = linkExternalId ?? (code && user ? rememberedExternalId(code) : null)
  const session = useStudySession(participantAccount && !owner ? experiment : null, { preview: false, externalId })
  const assignment = session.assignment
  // Informed consent (API-CONTRACT.md "Informed consent"): the participant
  // declined (nothing was stored), or the text changed while they read it —
  // the study is loaded again and the consent step says so.
  const [declinedStudy, setDeclinedStudy] = useState<string | null>(null)
  const [consentChanged, setConsentChanged] = useState(false)
  const sessionError = session.error
  useEffect(() => {
    if (sessionError?.kind !== 'consentChanged') return
    setConsentChanged(true)
    setLookupAttempt((value) => value + 1)
  }, [sessionError])

  const participantKey = owner ? 'preview' : assignment?.participantId ?? ''
  const flagKeys = useMemo(
    () => (experiment && participantKey ? studyFlagKeys(experiment.id, participantKey) : null),
    [experiment, participantKey],
  )
  const [flags, setFlags] = useState<StudyFlags>(NO_FLAGS)
  useEffect(() => {
    setFlags(flagKeys ? readFlags(flagKeys) : NO_FLAGS)
  }, [flagKeys])
  const setFlag = useCallback((name: keyof StudyFlags) => {
    if (!flagKeys) return
    writeSessionFlag(flagKeys[name])
    setFlags((current) => ({ ...current, [name]: true }))
  }, [flagKeys])
  // The participant reached the end of the video list (keyed by participant):
  // the phase ends only once the server progress agrees (skips beyond the
  // allowance never complete a study), see NoPlayableVideosLeft.
  const videosKey = flagKeys?.videos ?? null
  const [videoListEndedKey, setVideoListEndedKey] = useState<string | null>(null)
  const finishVideoPhase = useCallback(() => setFlag('videos'), [setFlag])
  const restartPreview = useCallback(() => {
    if (!flagKeys || !experiment) return
    clearFlags(flagKeys, experiment.id)
    setFlags(NO_FLAGS)
  }, [experiment, flagKeys])

  const participantState = useMemo(() => {
    if (!experiment) return null
    if (owner) return previewParticipantState(experiment, previewArm)
    if (assignment) return assignedParticipantState(experiment, assignment, assignment.progress.completedVideoIds)
    return null
  }, [assignment, experiment, owner, previewArm])
  const progress = assignment?.progress ?? EMPTY_STUDY_PROGRESS
  // Resolved videos: completed, or skipped as unavailable (never shown again).
  const completedIds = useMemo(() => new Set(resolvedStudyVideoIds(progress)), [progress])

  const memberIds = useMemo(() => new Set(study?.database.videos.map((row) => row.videoId) ?? []), [study])
  const warmupIds = useMemo(
    () => (experiment ? experimentWarmupVideoIds(experiment).filter((id) => memberIds.has(id)) : []),
    [experiment, memberIds],
  )
  const warmupIdSet = useMemo(() => new Set(warmupIds), [warmupIds])
  const studyVideos = useMemo(() => (study ? existingDatasetVideoItems(study.database.videos) : []), [study])
  const sequentialVideos = useMemo(
    () => studyVideos.filter((item) => item.playable && item.source !== 'unsupported' && !warmupIdSet.has(item.id)),
    [studyVideos, warmupIdSet],
  )
  const externalStudyVideos = useMemo(
    () => studyVideos.filter((item) => item.source !== 'platform' && item.source !== 'unsupported'),
    [studyVideos],
  )
  const platformStudyVideos = useMemo(
    () => studyVideos.filter((item) => item.source === 'platform' && !warmupIdSet.has(item.id)),
    [studyVideos, warmupIdSet],
  )
  const rowDurations = useMemo(() => new Map(studyVideos.map((item) => [item.id, item.durationSeconds])), [studyVideos])
  const externalWarmupVideos = useMemo(
    () => externalStudyVideos.filter((item) => warmupIdSet.has(item.id)),
    [externalStudyVideos, warmupIdSet],
  )
  const trainingPlatformVideos = useMemo(() => studyVideos.filter((item) => item.source === 'platform'), [studyVideos])

  const wrap = (node: ReactNode) => (
    <ParticipantLanguageContext.Provider value={language}>{node}</ParticipantLanguageContext.Provider>
  )

  if (!dictionary) return <ParticipantLoading />
  if (!ready || (user && code && !currentLookup)) return wrap(<PageSpinner label={t.study.preparing} />)

  if (!user) {
    if (code && anonymousLookup?.code !== code) return wrap(<PageSpinner label={t.study.preparing} />)
    const from = location.pathname + location.search
    const loginUrl = withLanguageParam(`/login?role=participant&from=${encodeURIComponent(from)}`, language)
    return <Navigate to={loginUrl} replace state={{ from, role: 'participant' }} />
  }

  if (!code || !currentLookup || currentLookup.status === 'notFound' || !experiment) {
    if (currentLookup?.status === 'error') {
      return wrap(
        <EmptyState
          title={t.study.loadErrorTitle}
          message={t.study.loadErrorMessage}
          action={<button type="button" className="btn" onClick={() => setLookupAttempt((value) => value + 1)}>{t.common.tryAgain}</button>}
        />,
      )
    }
    return wrap(
      <EmptyState
        title={t.study.notFoundTitle}
        message={t.study.notFoundMessage}
        action={<Link to={participantAccount ? '/participant' : '/'} className="btn">{t.study.enterCode}</Link>}
      />,
    )
  }

  if (!owner && !participantAccount) {
    const switchToParticipant = async () => {
      const from = location.pathname + location.search
      if (!await logout()) return
      navigate(withLanguageParam(`/login?role=participant&from=${encodeURIComponent(from)}`, language))
    }
    return wrap(
      <EmptyState
        title={t.study.participantAccountTitle}
        message={t.study.participantAccountMessage}
        action={<button type="button" className="btn btn-primary" onClick={() => void switchToParticipant()}>{t.study.useParticipantAccount}</button>}
      />,
    )
  }

  if (!owner) {
    if (declinedStudy === experiment.id) {
      return wrap(
        <EmptyState
          title={t.consent.declinedTitle}
          message={t.consent.declinedMessage}
          action={(
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
              <button type="button" className="btn" onClick={() => setDeclinedStudy(null)}>{t.consent.reconsider}</button>
              <Link to={withLanguageParam('/participant', language)} className="btn btn-primary">{t.completion.backToStudies}</Link>
            </div>
          )}
        />,
      )
    }
    if (session.status === 'needsConsent') {
      return wrap(
        <ConsentStep
          key={experiment.consentTextHash}
          experiment={experiment}
          changed={consentChanged}
          onAgree={session.acceptConsent}
          onDecline={() => setDeclinedStudy(experiment.id)}
        />,
      )
    }
    if (session.status === 'needsExternalId') {
      const kind = session.error?.kind
      return wrap(
        <ExternalIdForm
          key={kind ?? 'initial'}
          studyName={experiment.name}
          // What the participant typed survives a refusal (the form remounts with the error).
          initialValue={session.typedExternalId ?? externalId ?? ''}
          error={kind && kind !== 'externalIdRequired' ? t.join[kind] : null}
          submitting={false}
          onSubmit={session.submitExternalId}
        />,
      )
    }
    if (session.status === 'error') {
      return wrap(
        <EmptyState
          title={t.study.joinErrorTitle}
          message={t.join[session.error?.kind ?? 'other']}
          action={session.error?.kind === 'notFound'
            ? <Link to="/participant" className="btn">{t.study.enterAnotherCode}</Link>
            : <button type="button" className="btn" onClick={session.retry}>{t.common.tryAgain}</button>}
        />,
      )
    }
    if (session.status !== 'ready' || !assignment) return wrap(<PageSpinner label={t.study.preparing} />)
  }
  if (!participantState) return wrap(<PageSpinner label={t.study.preparing} />)

  const hasQuestionnaire = experiment.endFormEnabled && experiment.questions.some((question) => question.text.trim())
  const stage = owner
    ? flags.questionnaire
      ? 'completed'
      : flags.videos
        ? (hasQuestionnaire ? 'questionnaire' : 'completed')
        : 'videos'
    : resumeStage(progress, { hasQuestionnaire, videoPhaseFinishedLocally: flags.videos, questionnaireSubmittedLocally: flags.questionnaire })

  const frame = (content: ReactNode) => wrap(
    <StudyParticipantContext.Provider value={participantState}>
      {owner && (
        <StudyPreviewBar
          experiment={experiment}
          arms={arms}
          arm={previewArm}
          onArmChange={choosePreviewArm}
          onRestart={restartPreview}
        />
      )}
      {!owner && <StudySaveNotice experimentId={experiment.id} />}
      {!owner && session.externalIdIgnored && (
        <div className="form-error" role="status" style={{ marginBottom: 12 }}>
          {t.study.externalIdIgnored}
        </div>
      )}
      {content}
    </StudyParticipantContext.Provider>,
  )
  const completeVideoPhase = owner ? finishVideoPhase : () => setVideoListEndedKey(videosKey)

  if (stage === 'completed') {
    if (owner) {
      // The preview names the completion URL but never leaves for it.
      return frame(
        <EmptyState
          title="Preview complete"
          message="This was a preview: no responses, interactions or ranking events were saved."
          action={(
            <div style={{ display: 'grid', gap: 12, justifyItems: 'center' }}>
              {experiment.completionUrl && (
                <p className="muted" style={{ margin: 0, fontSize: 13, wordBreak: 'break-all' }}>
                  Participants are then sent to <code>{experiment.completionUrl}</code> (after 5 seconds, or with the button).
                </p>
              )}
              <Link to="/researcher" className="btn">Return to dashboard</Link>
            </div>
          )}
        />,
      )
    }
    const completionUrl = assignment
      ? completionRedirectUrl(experiment.completionUrl, { externalId: assignment.externalId, participantId: assignment.participantId })
      : null
    return frame(<StudyCompletion experimentId={experiment.id} completionUrl={completionUrl} />)
  }

  if (stage === 'questionnaire') {
    return frame(
      <FinalQuestionnaire
        experiment={experiment}
        // The questions changed since the page loaded (409 QUESTIONNAIRE_CHANGED): load the current study.
        onQuestionsChanged={() => setLookupAttempt((value) => value + 1)}
        onComplete={() => {
          setFlag('questionnaire')
          if (!owner) session.setProgress({ ...progress, questionnaireSubmitted: true, completed: true })
        }}
      />,
    )
  }

  if (experiment.participantInstructions.trim() && !flags.instructions && progress.completedVideoCount === 0) {
    return frame(<StudyInstructions experiment={experiment} onContinue={() => setFlag('instructions')} />)
  }

  if (experiment.experimentPurpose === 'training') {
    return frame(
      <TrainingExperimentPhase
        experiment={experiment}
        externalItems={externalStudyVideos}
        platformItems={trainingPlatformVideos}
        rowDurations={rowDurations}
        onComplete={finishVideoPhase}
      />,
    )
  }

  if (!owner && videosKey !== null && videoListEndedKey === videosKey) {
    return frame(<NoPlayableVideosLeft experimentId={experiment.id} studyCode={experiment.code} autoContinue onContinue={finishVideoPhase} />)
  }

  const warmupDone = flags.warmup || (warmupIds.length > 0 && warmupIds.every((id) => completedIds.has(id)))
  if (warmupIds.length > 0 && !warmupDone) {
    return frame(
      <MandatoryWarmupPhase
        experiment={experiment}
        videoIds={warmupIds}
        externalItems={externalWarmupVideos}
        rowDurations={rowDurations}
        onComplete={() => setFlag('warmup')}
      />,
    )
  }

  // Platform videos of a shared-dataset copy or of a platform-video study live
  // in the platform's own feed; any other study plays its videos in sequence.
  if (!isStoredDatasetMode(experiment.datasetMode) || externalStudyVideos.some((item) => !warmupIdSet.has(item.id))) {
    if (sequentialVideos.length === 0) {
      return frame(
        <EmptyState
          title={t.study.noVideosTitle}
          message={t.study.noVideosMessage}
          action={<Link to={owner ? '/researcher' : '/participant'} className="btn">{t.common.back}</Link>}
        />,
      )
    }
    return frame(
      <ExternalSequenceView
        key={experiment.videoFormat}
        experiment={experiment}
        items={sequentialVideos}
        variant={experiment.videoFormat}
        onComplete={completeVideoPhase}
      />,
    )
  }

  if (experiment.videoFormat === 'short') {
    return frame(
      <ShortExperimentView
        experiment={experiment}
        datasetItems={platformStudyVideos}
        onComplete={completeVideoPhase}
      />,
    )
  }

  return frame(
    <HomePage experimentOverride={experiment} researcherVideos={platformStudyVideos} preview={owner} onComplete={completeVideoPhase} />,
  )
}
