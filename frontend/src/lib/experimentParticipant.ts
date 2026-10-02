import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { AlgorithmAssignmentMode, AlgorithmAssignmentSource } from './experimentContract.ts'
import {
  effectiveAlgorithmAssignmentMode,
  recordExperimentInteraction,
  type ExperimentDraft,
  type ParticipantInteractionSyncState,
  type RecordExperimentInteractionInput,
} from './experiments.ts'
import { drainOutbox } from './experiments/outbox.ts'
import {
  StudyJoinError,
  cachedStudyJoin,
  classifyJoinError,
  ensureStudyJoin,
  refreshStudyProgress,
  updateCachedStudyProgress,
  type StudyAssignment,
  type StudyJoinErrorKind,
  type StudyProgress,
} from './studySession.ts'

/**
 * The participant a study page acts for: the server assignment (contract
 * C12), or the owner's preview (contract C13), which records nothing.
 */
export interface ExperimentParticipantState {
  /** The server-assigned participant id; `''` in an owner preview. */
  userId: string
  /** The bound arm, or the arm picked for the preview. */
  algorithmId: string
  assignmentMode: AlgorithmAssignmentMode
  assignmentSource: AlgorithmAssignmentSource
  /** The assignment resolved (or this is a preview): events may be recorded. */
  ready: boolean
  preview: boolean
  /** Owner preview: ranking diagnostics may be shown (participants never see them). */
  researcher: boolean
  assignmentError: string | null
  /** Videos completed before this visit (server progress at entry): resumed phases skip them. */
  completedVideoIds: readonly string[]
  /** Videos reported unavailable before this visit (server progress): resolved, never shown again. */
  skippedVideoIds: readonly string[]
}

const NOT_READY: ExperimentParticipantState = {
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

/** Provided by the study page (ExperimentPage) to every phase it renders. */
export const StudyParticipantContext = createContext<ExperimentParticipantState | null>(null)

export function useExperimentParticipant(): ExperimentParticipantState {
  return useContext(StudyParticipantContext) ?? NOT_READY
}

export function previewParticipantState(experiment: ExperimentDraft, previewArm: string): ExperimentParticipantState {
  return {
    ...NOT_READY,
    algorithmId: previewArm,
    assignmentMode: effectiveAlgorithmAssignmentMode(experiment),
    ready: Boolean(previewArm) || experiment.experimentPurpose === 'training',
    preview: true,
    researcher: true,
  }
}

export function assignedParticipantState(
  experiment: ExperimentDraft,
  assignment: StudyAssignment,
  completedVideoIds: readonly string[],
  skippedVideoIds: readonly string[] = assignment.progress.skippedVideoIds,
): ExperimentParticipantState {
  return {
    userId: assignment.participantId,
    algorithmId: assignment.algorithmId,
    assignmentMode: effectiveAlgorithmAssignmentMode(experiment),
    assignmentSource: assignment.assignmentSource,
    ready: true,
    preview: false,
    researcher: false,
    assignmentError: null,
    completedVideoIds,
    skippedVideoIds,
  }
}

/* ---------- joining a study ---------- */

/** How long joining / resuming waits for queued events before reading the server progress. */
export const PROGRESS_DRAIN_TIMEOUT_MS = 1_500

/** Failures the participant fixes by (re)entering a participant identifier. */
const EXTERNAL_ID_ERRORS: ReadonlySet<StudyJoinErrorKind> = new Set(['externalIdRequired', 'unknownExternalId', 'externalIdTaken'])
/** Failures the participant resolves on the consent step (a changed text: after the study is reloaded). */
const CONSENT_ERRORS: ReadonlySet<StudyJoinErrorKind> = new Set(['consentRequired', 'consentChanged'])

export type StudySessionStatus = 'idle' | 'preview' | 'joining' | 'ready' | 'needsConsent' | 'needsExternalId' | 'error'

export interface StudySessionState {
  status: StudySessionStatus
  assignment: StudyAssignment | null
  error: StudyJoinError | null
  /** The link's recruitment id was not stored: this account had already joined the study. */
  externalIdIgnored: boolean
  /** Joins with an identifier the participant typed (manual assignment). */
  submitExternalId: (externalId: string) => void
  /** The identifier the participant typed last (kept in the form after a refusal), null when none. */
  typedExternalId: string | null
  /**
   * The participant agreed to the consent text of `experiment` (its
   * `consentTextHash`): the join is attempted again with that agreement. An
   * agreement only counts for the text it was given to — a study reloaded
   * with another text asks again.
   */
  acceptConsent: (consentTextHash: string) => void
  retry: () => void
  /** Records a progress change this page caused (e.g. the questionnaire was stored). */
  setProgress: (progress: StudyProgress) => void
}

/**
 * Joins (or rejoins) the study for the signed-in participant. A tab that
 * already joined refreshes the server progress instead of joining again, so
 * coming back to the study page resumes where the participant is. Previews
 * never join.
 */
export function useStudySession(
  experiment: ExperimentDraft | null,
  options: { preview: boolean; externalId: string | null },
): StudySessionState {
  const { preview, externalId } = options
  const [assignment, setAssignment] = useState<StudyAssignment | null>(null)
  const [error, setError] = useState<StudyJoinError | null>(null)
  const [status, setStatus] = useState<StudySessionStatus>('idle')
  const [externalIdIgnored, setExternalIdIgnored] = useState(false)
  const [typedExternalId, setTypedExternalId] = useState<string | null>(null)
  const [agreedConsentHash, setAgreedConsentHash] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  // The agreement is sent only with the text it was given to.
  const consentTextHash = experiment && agreedConsentHash && agreedConsentHash === experiment.consentTextHash ? agreedConsentHash : null

  useEffect(() => {
    if (!experiment) {
      setStatus('idle')
      setAssignment(null)
      setError(null)
      return
    }
    if (preview) {
      setStatus('preview')
      setAssignment(null)
      setError(null)
      return
    }
    let cancelled = false
    setStatus('joining')
    setError(null)
    const cached = cachedStudyJoin(experiment.id)
    const run = async () => {
      // Events still queued (a reload, the back button) first reach the server,
      // so the progress read below counts them (bounded; offline answers at once).
      await drainOutbox({ experimentId: experiment.id, timeoutMs: PROGRESS_DRAIN_TIMEOUT_MS }).catch(() => undefined)
      if (cancelled) throw new Error('cancelled')
      if (cached) {
        try {
          const progress = await refreshStudyProgress(experiment.id)
          return { ...cached, assignment: progress ? { ...cached.assignment, progress } : cached.assignment }
        } catch {
          return cached
        }
      }
      return ensureStudyJoin(experiment, { externalId: typedExternalId ?? externalId, consentTextHash })
    }
    run()
      .then((result) => {
        if (cancelled) return
        setAssignment(result.assignment)
        setExternalIdIgnored(result.externalIdIgnored)
        setStatus('ready')
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        const joinError = classifyJoinError(reason, {
          manual: experiment.algorithmAssignmentMode === 'manual',
          externalId: typedExternalId ?? externalId ?? undefined,
        })
        setAssignment(null)
        setError(joinError)
        // The agreement named a text the study no longer has: never send it again.
        if (joinError.kind === 'consentChanged') setAgreedConsentHash(null)
        setStatus(
          CONSENT_ERRORS.has(joinError.kind) ? 'needsConsent' : EXTERNAL_ID_ERRORS.has(joinError.kind) ? 'needsExternalId' : 'error',
        )
      })
    return () => {
      cancelled = true
    }
  }, [attempt, consentTextHash, experiment, externalId, preview, typedExternalId])

  const submitExternalId = useCallback((value: string) => {
    setTypedExternalId(value.trim())
    setAttempt((current) => current + 1)
  }, [])
  const acceptConsent = useCallback((hash: string) => {
    setAgreedConsentHash(hash)
    setAttempt((current) => current + 1)
  }, [])
  const retry = useCallback(() => setAttempt((current) => current + 1), [])
  const experimentId = experiment?.id ?? ''
  const setProgress = useCallback((progress: StudyProgress) => {
    if (experimentId) updateCachedStudyProgress(experimentId, progress)
    setAssignment((current) => (current ? { ...current, progress } : current))
  }, [experimentId])

  return { status, assignment, error, externalIdIgnored, submitExternalId, typedExternalId, acceptConsent, retry, setProgress }
}

/* ---------- recording ---------- */

export type RecordEventInput = RecordExperimentInteractionInput

export interface RecorderResult {
  syncState: ParticipantInteractionSyncState
  completedVideoCount?: number
}

interface PendingRecord {
  input: RecordEventInput
  resolve: (result: RecorderResult) => void
  reject: (reason: unknown) => void
}

/**
 * Records participant interactions under the server assignment. Events raised
 * before the assignment resolves are queued and flushed once `ready` flips
 * (their promise stays pending, so the feedback panel shows "Saving…" rather
 * than a false "Saved"); if the assignment fails they resolve as failed. A
 * preview records nothing. With no study (`experiment` null, as on a plain
 * watch page) there is nothing to record.
 */
export function useExperimentRecorder(
  experiment: ExperimentDraft | null,
  participant: ExperimentParticipantState,
): (input: RecordEventInput) => Promise<RecorderResult> {
  const participantRef = useRef(participant)
  const pendingRef = useRef<PendingRecord[]>([])

  const send = useCallback(
    async (input: RecordEventInput, current: ExperimentParticipantState): Promise<RecorderResult> => {
      if (!experiment) return { syncState: 'failed' }
      const result = await recordExperimentInteraction(
        experiment,
        { participantId: current.userId, algorithmId: current.algorithmId },
        {
          ...input,
          metadata: {
            assignmentMode: current.assignmentMode,
            assignmentSource: current.assignmentSource,
            ...input.metadata,
          },
        },
      )
      return { syncState: result.syncState, completedVideoCount: result.completedVideoCount }
    },
    [experiment],
  )

  useEffect(() => {
    participantRef.current = participant
    if (!experiment) {
      const orphaned = pendingRef.current.splice(0)
      for (const item of orphaned) item.resolve({ syncState: 'failed' })
      return
    }
    if (participant.assignmentError) {
      const failed = pendingRef.current.splice(0)
      for (const item of failed) item.resolve({ syncState: 'failed' })
      return
    }
    if (participant.preview) {
      const skipped = pendingRef.current.splice(0)
      for (const item of skipped) item.resolve({ syncState: 'synced' })
      return
    }
    if (!participant.ready) return
    const flush = pendingRef.current.splice(0)
    for (const item of flush) send(item.input, participant).then(item.resolve, item.reject)
  }, [experiment, participant, send])

  return useCallback(
    (input: RecordEventInput): Promise<RecorderResult> => {
      const current = participantRef.current
      if (!experiment) return Promise.resolve({ syncState: 'synced' })
      if (current.preview) return Promise.resolve({ syncState: 'synced' })
      if (current.assignmentError) return Promise.resolve({ syncState: 'failed' })
      if (!current.ready) {
        return new Promise<RecorderResult>((resolve, reject) => {
          pendingRef.current.push({ input, resolve, reject })
        })
      }
      return send(input, current)
    },
    [experiment, send],
  )
}

/** A stable Set of the videos resolved before this visit (completed, or skipped as unavailable). */
export function useCompletedVideoSet(participant: ExperimentParticipantState): ReadonlySet<string> {
  const { completedVideoIds, skippedVideoIds } = participant
  return useMemo(() => new Set([...completedVideoIds, ...skippedVideoIds]), [completedVideoIds, skippedVideoIds])
}

/** A stable Set of the videos skipped (reported unavailable) before this visit. */
export function useSkippedVideoSet(participant: ExperimentParticipantState): ReadonlySet<string> {
  const { skippedVideoIds } = participant
  return useMemo(() => new Set(skippedVideoIds), [skippedVideoIds])
}
