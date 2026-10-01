import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import EmptyState from '../../components/EmptyState.tsx'
import Spinner from '../../components/Spinner.tsx'
import { completionNavigation, completionUrlHost } from '../../lib/completionUrl.ts'
import { drainOutbox } from '../../lib/experiments/outbox.ts'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { checkStudyProgress } from '../../lib/studySession.ts'
import { useOutboxStatus } from '../../lib/useOutboxStatus.ts'

/** How long the completion screen waits for the last events before showing the "not saved yet" state. */
export const COMPLETION_DRAIN_TIMEOUT_MS = 15_000

type RedirectState = { phase: 'checking' | 'notComplete' | 'unknown' } | { phase: 'ready'; url: string }

/**
 * The end of a study. "Study complete" is only shown once nothing of the
 * participant's data is left on this device: the outbox is drained first
 * (bounded wait, "Saving your answers…"); if something is still pending the
 * participant is told so, asked to keep the page open, and can retry — the
 * screen turns into the completion message by itself as soon as it drains.
 *
 * When the study has a completion URL (`hasCompletionUrl`), the server
 * progress is read once everything is delivered: only when the server says
 * the study is `completed` does it give the participant's own link (the
 * participant payload never carries it: it usually holds the recruitment
 * platform's completion code), and the screen offers "Return to <host>" and
 * goes there by itself after `completionNavigation.delayMs` (5 s), unless the
 * participant chooses to stay. The owner's preview never gets here.
 */
export default function StudyCompletion({ experimentId, hasCompletionUrl = false }: { experimentId: string; hasCompletionUrl?: boolean }) {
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
            {hasCompletionUrl
              ? <CompletionRedirect experimentId={experimentId} />
              : <Link to="/participant" className="btn">{t.completion.backToStudies}</Link>}
          </div>
        )}
      />
    </div>
  )
}

/** "Return to <host>" once the server confirms completion (and gives the link), with the automatic, cancelable redirect. */
function CompletionRedirect({ experimentId }: { experimentId: string }) {
  const t = useParticipantStrings()
  const [state, setState] = useState<RedirectState>({ phase: 'checking' })
  const [check, setCheck] = useState(0)
  const [stayed, setStayed] = useState(false)

  useEffect(() => {
    let cancelled = false
    setState({ phase: 'checking' })
    checkStudyProgress(experimentId).then(
      (result) => {
        if (cancelled) return
        if (!result) setState({ phase: 'unknown' })
        // Completed without a link: the researcher removed the URL meanwhile.
        else if (result.progress.completed && result.completionUrl) setState({ phase: 'ready', url: result.completionUrl })
        else setState({ phase: 'notComplete' })
      },
      () => {
        if (!cancelled) setState({ phase: 'unknown' })
      },
    )
    return () => {
      cancelled = true
    }
  }, [check, experimentId])

  const url = state.phase === 'ready' ? state.url : null
  useEffect(() => {
    if (!url || stayed) return
    const timer = window.setTimeout(() => completionNavigation.assign(url), completionNavigation.delayMs)
    return () => window.clearTimeout(timer)
  }, [stayed, url])

  if (state.phase === 'checking') return <Spinner size={24} label={t.completion.savingTitle} />
  if (state.phase === 'notComplete') return <Link to="/participant" className="btn">{t.completion.backToStudies}</Link>
  if (state.phase === 'unknown' || !url) {
    return (
      <>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t.completion.redirectCheckFailed}</p>
        <button type="button" className="btn" onClick={() => setCheck((value) => value + 1)}>{t.common.tryAgain}</button>
      </>
    )
  }
  const host = completionUrlHost(url)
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
