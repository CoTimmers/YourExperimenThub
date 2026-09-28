import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import type { User } from '../api/types.ts'
import type { AccountProfile } from '../context/AuthContext.tsx'
import { useAuth } from '../context/useAuth.ts'
import {
  assignParticipantAlgorithm,
  experimentAlgorithmIds,
  invitedParticipantId,
  recordExperimentInteraction,
  type ExperimentDraft,
  type ExperimentParticipantAssignment,
  type ParticipantInteractionSyncState,
  type RecordExperimentInteractionInput,
} from './experiments.ts'
import { isResearchPreviewMode } from './researchPreview.ts'

export interface ParticipantIdentity {
  userId: string
  userProfile: string
  contactAgain: boolean
}

export function participantIdentity(experimentId: string, user: User | null, accountProfile: AccountProfile | null): ParticipantIdentity {
  return {
    userId: invitedParticipantId(
      experimentId,
      accountProfile?.participantId?.trim() || user?.handle || user?.id || 'unknown-participant',
    ),
    userProfile: user?.displayName ?? '',
    contactAgain: accountProfile?.contactAgain ?? false,
  }
}

export interface ExperimentParticipantState extends ExperimentParticipantAssignment {
  userProfile: string
  contactAgain: boolean
  /** The server assignment resolved (or preview mode needs none): interactions may be recorded. */
  ready: boolean
  preview: boolean
  /** Signed in with a researcher account: ranking diagnostics may be shown. */
  researcher: boolean
  assignmentError: string | null
}

/** Local placeholder arm shown until the server assignment resolves; never recorded against. */
export function fallbackParticipantAssignment(experiment: ExperimentDraft, userId: string): ExperimentParticipantAssignment {
  const algorithmId = experimentAlgorithmIds(experiment)[0] ?? 'popularity'
  return {
    userId,
    algorithmId,
    assignmentMode: experiment.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin',
    assignmentSource: 'unassigned',
  }
}

/**
 * Resolves the participant identity and server-assigned arm for a study. The
 * fallback arm is shown immediately; `ready` flips once the server answers
 * (preview mode never asks the server and is ready at once).
 */
export function useExperimentParticipant(experiment: ExperimentDraft): ExperimentParticipantState {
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

  const researcher = accountProfile?.accountType === 'researcher'
  return useMemo(
    () => ({
      ...identity,
      ...assignment,
      ready: assignment.userId === identity.userId && (preview || assignment.assignmentSource !== 'unassigned'),
      preview,
      researcher,
      assignmentError,
    }),
    [assignment, assignmentError, identity, preview, researcher],
  )
}

export type RecordEventInput = Omit<RecordExperimentInteractionInput, 'userId'>

export interface RecorderResult {
  syncState: ParticipantInteractionSyncState
  message?: string
}

interface PendingRecord {
  input: RecordEventInput
  resolve: (result: RecorderResult) => void
  reject: (reason: unknown) => void
}

/**
 * Records participant interactions against the server-assigned arm. Events
 * raised before the assignment resolves are queued and flushed once
 * `participant.ready` flips (their promise stays pending, so the feedback panel
 * shows "Saving…" rather than a false "Saved"); if the assignment fails they
 * resolve as failed with that error. Preview mode records nothing and says so.
 * With no study (`experiment` null, as on a plain watch page) there is nothing
 * to record: calls resolve as synced and anything still queued is dropped as
 * failed.
 */
export function useExperimentRecorder(
  experiment: ExperimentDraft | null,
  participant: ExperimentParticipantState,
): (input: RecordEventInput) => Promise<RecorderResult> {
  const participantRef = useRef(participant)
  const pendingRef = useRef<PendingRecord[]>([])

  const send = useCallback(
    async (input: RecordEventInput, current: ExperimentParticipantState): Promise<RecorderResult> => {
      if (!experiment) return { syncState: 'failed', message: 'Waiting for your study assignment…' }
      const result = await recordExperimentInteraction(experiment, {
        userId: current.userId,
        userProfile: current.userProfile,
        contactAgain: current.contactAgain,
        ...input,
        // The server rejects interactions whose arm differs from its assignment,
        // so the resolved assignment always wins over a caller-supplied id.
        algorithmId: current.algorithmId,
        metadata: {
          assignmentMode: current.assignmentMode,
          assignmentSource: current.assignmentSource,
          ...input.metadata,
        },
      })
      return { syncState: result.syncState, message: result.message }
    },
    [experiment],
  )

  useEffect(() => {
    participantRef.current = participant
    if (!experiment) {
      const orphaned = pendingRef.current.splice(0)
      for (const item of orphaned) item.resolve({ syncState: 'failed', message: 'This video is no longer part of a study.' })
      return
    }
    if (participant.assignmentError) {
      const failed = pendingRef.current.splice(0)
      for (const item of failed) item.resolve({ syncState: 'failed', message: participant.assignmentError })
      return
    }
    if (participant.preview) {
      const skipped = pendingRef.current.splice(0)
      for (const item of skipped) item.resolve({ syncState: 'synced', message: 'Preview mode: nothing is recorded.' })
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
      if (current.preview) return Promise.resolve({ syncState: 'synced', message: 'Preview mode: nothing is recorded.' })
      if (current.assignmentError) return Promise.resolve({ syncState: 'failed', message: current.assignmentError })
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
