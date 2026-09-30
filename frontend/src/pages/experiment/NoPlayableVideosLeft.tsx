import { useEffect, useState } from 'react'
import { PROGRESS_DRAIN_TIMEOUT_MS } from '../../lib/experimentParticipant.ts'
import { drainOutbox } from '../../lib/experiments/outbox.ts'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { refreshStudyProgress, type StudyProgress } from '../../lib/studySession.ts'
import AllVideosWatched from './AllVideosWatched.tsx'
import { PAGE_CSS } from './ExperimentStyles.ts'

/**
 * The ranking has no candidate left for this participant (`noCandidates`).
 * The server progress decides what that means: the video phase is complete
 * (every video watched → continue), or not — more videos were reported
 * unavailable than the study allows, so nothing playable is left although the
 * phase is not complete. The participant is then told so and asked to contact
 * the research team, with what is done and what is left; the page never loops
 * back into an empty feed.
 *
 * `autoContinue` (the participant reached the end of the video list): the
 * events still queued are delivered first (bounded wait), then a complete
 * phase continues at once, without the "all watched" step. Only a progress
 * that cannot be read (offline) continues unchecked; the completion screen
 * still waits for delivery.
 */
export default function NoPlayableVideosLeft({
  experimentId,
  studyCode,
  onContinue,
  autoContinue = false,
}: {
  experimentId: string
  studyCode: string
  onContinue?: () => void
  autoContinue?: boolean
}) {
  const t = useParticipantStrings()
  const [progress, setProgress] = useState<StudyProgress | null | 'unknown'>(null)

  useEffect(() => {
    let cancelled = false
    const drained = autoContinue
      ? drainOutbox({ experimentId, timeoutMs: PROGRESS_DRAIN_TIMEOUT_MS }).catch(() => undefined)
      : Promise.resolve()
    drained
      .then(() => refreshStudyProgress(experimentId))
      .then((value) => {
        if (!cancelled) setProgress(value ?? 'unknown')
      })
      .catch(() => {
        if (!cancelled) setProgress('unknown')
      })
    return () => {
      cancelled = true
    }
  }, [autoContinue, experimentId])

  const continueNow = autoContinue && onContinue !== undefined && progress !== null
    && (progress === 'unknown' || progress.videoPhaseComplete)
  useEffect(() => {
    if (continueNow) onContinue?.()
  }, [continueNow, onContinue])

  if (progress === null || continueNow) return <div className="page-fallback" role="status">{t.ranking.preparing}</div>
  if (progress !== 'unknown' && progress.videoPhaseComplete && onContinue) return <AllVideosWatched onContinue={onContinue} />
  const completed = progress === 'unknown' ? null : progress.completedVideoCount
  const skipped = progress === 'unknown' ? null : progress.skippedVideoIds.length
  return (
    <section className="study-intro" aria-labelledby="no-playable-videos-title" role="alert">
      <style>{PAGE_CSS}</style>
      <h1 id="no-playable-videos-title">{t.study.noPlayableVideosTitle}</h1>
      <p className="study-intro__text">{t.study.noPlayableVideosMessage(studyCode)}</p>
      {completed !== null && skipped !== null && (
        <p className="study-intro__text muted">{t.study.noPlayableVideosProgress(completed, skipped)}</p>
      )}
    </section>
  )
}
