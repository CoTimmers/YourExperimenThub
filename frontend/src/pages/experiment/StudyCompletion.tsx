import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import EmptyState from '../../components/EmptyState.tsx'
import Spinner from '../../components/Spinner.tsx'
import { drainOutbox } from '../../lib/experiments/outbox.ts'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { useOutboxStatus } from '../../lib/useOutboxStatus.ts'

/** How long the completion screen waits for the last events before showing the "not saved yet" state. */
export const COMPLETION_DRAIN_TIMEOUT_MS = 15_000

/**
 * The end of a study. "Study complete" is only shown once nothing of the
 * participant's data is left on this device: the outbox is drained first
 * (bounded wait, "Saving your answers…"); if something is still pending the
 * participant is told so, asked to keep the page open, and can retry — the
 * screen turns into the completion message by itself as soon as it drains.
 */
export default function StudyCompletion({ experimentId }: { experimentId: string }) {
  const t = useParticipantStrings()
  const [phase, setPhase] = useState<'saving' | 'pending' | 'done'>('saving')
  const [attempt, setAttempt] = useState(0)
  const { pending, dropped } = useOutboxStatus(experimentId)

  useEffect(() => {
    let cancelled = false
    setPhase('saving')
    void drainOutbox({ experimentId, timeoutMs: COMPLETION_DRAIN_TIMEOUT_MS }).then((result) => {
      if (!cancelled) setPhase(result.drained ? 'done' : 'pending')
    })
    return () => {
      cancelled = true
    }
  }, [attempt, experimentId])

  // Delivered in the background (the connection came back): complete by itself.
  const current = phase === 'pending' && pending === 0 ? 'done' : phase

  if (current === 'saving') {
    return (
      <div className="page-fallback" role="status" aria-live="polite">
        <Spinner size={40} label={t.completion.savingTitle} />
        <strong>{t.completion.savingTitle}</strong>
        <span className="muted">{t.completion.savingMessage}</span>
      </div>
    )
  }
  if (current === 'pending') {
    return (
      <EmptyState
        title={t.completion.pendingTitle}
        message={t.completion.pendingMessage}
        action={<button type="button" className="btn btn-primary" onClick={() => setAttempt((value) => value + 1)}>{t.common.tryAgain}</button>}
      />
    )
  }
  return (
    <div role="status">
      <EmptyState
        title={t.completion.title}
        message={t.completion.message}
        action={(
          <div style={{ display: 'grid', gap: 12, justifyItems: 'center' }}>
            {dropped > 0 && <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t.completion.droppedNote}</p>}
            <Link to="/participant" className="btn">{t.completion.backToStudies}</Link>
          </div>
        )}
      />
    </div>
  )
}
