import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import EmptyState from '../../components/EmptyState.tsx'
import Spinner from '../../components/Spinner.tsx'
import { completionNavigation, completionUrlHost } from '../../lib/completionUrl.ts'
import { drainOutbox } from '../../lib/experiments/outbox.ts'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { refreshStudyProgress } from '../../lib/studySession.ts'
import { useOutboxStatus } from '../../lib/useOutboxStatus.ts'

/** How long the completion screen waits for the last events before showing the "not saved yet" state. */
export const COMPLETION_DRAIN_TIMEOUT_MS = 15_000

type RedirectState = 'checking' | 'ready' | 'notComplete' | 'unknown'

/**
 * The end of a study. "Study complete" is only shown once nothing of the
 * participant's data is left on this device: the outbox is drained first
 * (bounded wait, "Saving your answers…"); if something is still pending the
 * participant is told so, asked to keep the page open, and can retry — the
 * screen turns into the completion message by itself as soon as it drains.
 *
 * With a completion URL (the study's, placeholders already filled in), the
 * server progress is read once everything is delivered: only when the server
 * says the study is `completed` does the screen offer "Return to <host>" and
 * go there by itself after `completionNavigation.delayMs` (5 s), unless the
 * participant chooses to stay. The owner's preview never gets here.
 */
export default function StudyCompletion({ experimentId, completionUrl = null }: { experimentId: string; completionUrl?: string | null }) {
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
            {completionUrl
              ? <CompletionRedirect experimentId={experimentId} url={completionUrl} />
              : <Link to="/participant" className="btn">{t.completion.backToStudies}</Link>}
          </div>
        )}
      />
    </div>
  )
}

/** "Return to <host>" once the server confirms completion, with the automatic, cancelable redirect. */
function CompletionRedirect({ experimentId, url }: { experimentId: string; url: string }) {
  const t = useParticipantStrings()
  const host = completionUrlHost(url)
  const [state, setState] = useState<RedirectState>('checking')
  const [check, setCheck] = useState(0)
  const [stayed, setStayed] = useState(false)

  useEffect(() => {
    let cancelled = false
    setState('checking')
    refreshStudyProgress(experimentId).then(
      (progress) => {
        if (!cancelled) setState(progress?.completed ? 'ready' : progress ? 'notComplete' : 'unknown')
      },
      () => {
        if (!cancelled) setState('unknown')
      },
    )
    return () => {
      cancelled = true
    }
  }, [check, experimentId])

  useEffect(() => {
    if (state !== 'ready' || stayed) return
    const timer = window.setTimeout(() => completionNavigation.assign(url), completionNavigation.delayMs)
    return () => window.clearTimeout(timer)
  }, [state, stayed, url])

  if (state === 'checking') return <Spinner size={24} label={t.completion.savingTitle} />
  if (state === 'notComplete') return <Link to="/participant" className="btn">{t.completion.backToStudies}</Link>
  if (state === 'unknown') {
    return (
      <>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t.completion.redirectCheckFailed}</p>
        <button type="button" className="btn" onClick={() => setCheck((value) => value + 1)}>{t.common.tryAgain}</button>
      </>
    )
  }
  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => completionNavigation.assign(url)}>
        {t.completion.returnTo(host)}
      </button>
      <p className="muted" style={{ margin: 0, fontSize: 13 }} aria-live="polite">
        {stayed ? t.completion.redirectCancelled : t.completion.redirectNotice(host)}
      </p>
      {!stayed && (
        <button type="button" className="btn btn-ghost" onClick={() => setStayed(true)}>{t.completion.stayHere}</button>
      )}
    </>
  )
}
