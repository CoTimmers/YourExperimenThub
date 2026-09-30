import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/client.ts'
import { localFallbackSlate, requestStudySlate, type StudySlate } from './experiments/ranking.ts'
import { rememberStudySlate } from './studySlates.ts'

/** One ranked slate of a study page (contract C13). */
export interface StudySlateInput {
  code: string
  /** Owner preview: `preview: true` with `algorithmId`, nothing recorded. */
  preview: boolean
  /** Server-assigned participant id (ignored for a preview). */
  participantId: string
  /** The previewed arm; for participants the server uses the bound arm. */
  algorithmId: string
  limit: number
  sourceVideoId?: string
  /** Only when the UI really restricts the set; otherwise the server chooses. */
  candidateIds?: string[]
  /** Owner preview only: the page's dataset order, shown (flagged) when the request fails. */
  localOrder: string[]
}

export interface StudySlateState {
  slate: StudySlate | null
  loading: boolean
  /** A slate is available for the current input (a server slate; for a preview possibly the flagged local order). */
  settled: boolean
  /**
   * Participants: the ranking failed after its retries. No client-side order
   * is shown instead (it would not be recorded and would corrupt the arm):
   * the page offers `retry`, which also runs by itself when the browser comes
   * back online.
   */
  failed: boolean
  retry: () => void
}

function requestKey(input: StudySlateInput | null): string {
  if (!input) return ''
  return JSON.stringify([
    input.code,
    input.preview,
    input.participantId,
    input.algorithmId,
    input.limit,
    input.sourceVideoId ?? '',
    input.candidateIds ?? null,
    input.preview ? input.localOrder : null,
  ])
}

/**
 * Requests one slate whenever the input changes (null = nothing to rank).
 * Rate limits and transient failures are retried inside `requestStudySlate`.
 * A failure after that shows the flagged local order in an owner preview, and
 * a retry state (`failed`) to participants.
 */
export function useStudySlate(input: StudySlateInput | null): StudySlateState {
  const key = requestKey(input)
  const inputRef = useRef(input)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ key: string; slate: StudySlate | null; loading: boolean; failed: boolean }>(
    { key: '', slate: null, loading: false, failed: false },
  )

  useEffect(() => {
    inputRef.current = input
  })

  useEffect(() => {
    const current = inputRef.current
    if (!key || !current) {
      setState({ key, slate: null, loading: false, failed: false })
      return
    }
    const controller = new AbortController()
    setState({ key, slate: null, loading: true, failed: false })
    requestStudySlate(current.code, {
      participantId: current.preview ? undefined : current.participantId,
      algorithmId: current.algorithmId || undefined,
      preview: current.preview,
      candidateIds: current.candidateIds,
      sourceVideoId: current.sourceVideoId,
      limit: current.limit,
    }, { signal: controller.signal })
      .then((slate) => {
        if (controller.signal.aborted) return
        rememberStudySlate(current.code, slate.slateId, slate.videoIds)
        setState({ key, slate, loading: false, failed: false })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || (error instanceof ApiError && error.code === 'ABORTED')) return
        if (!current.preview) {
          setState({ key, slate: null, loading: false, failed: true })
          return
        }
        const reason = error instanceof ApiError
          ? `Ranking request failed (${error.status} ${error.code}); the dataset order is shown (preview only).`
          : 'Ranking request failed; the dataset order is shown (preview only).'
        setState({ key, slate: localFallbackSlate(current.localOrder, current.limit, reason), loading: false, failed: false })
      })
    return () => controller.abort()
  }, [attempt, key])

  const matches = state.key === key
  const failed = Boolean(key) && matches && state.failed
  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  // Coming back online retries a failed participant ranking by itself.
  useEffect(() => {
    if (!failed) return
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [failed, retry])

  return {
    slate: matches ? state.slate : null,
    loading: Boolean(key) && (!matches || state.loading),
    settled: !key || (matches && !state.loading && state.slate !== null),
    failed,
    retry,
  }
}
