import { useRef } from 'react'
import type { ResearchSyntheticActivity, ResearchSyntheticActivityCall } from '../../api/endpoints.ts'
import type { ExperimentDraft } from '../../lib/experiments.ts'
import { useModalFocus } from '../../lib/modalFocus.ts'

const SYNTHETIC_CALL_LABELS: Record<ResearchSyntheticActivityCall['callType'], string> = {
  recommendation_choice: 'Choosing the next video',
  video_feedback: 'Giving feedback on a video',
  questionnaire: 'Answering the final questionnaire',
}

function liveDuration(milliseconds: number): string {
  if (milliseconds < 1_000) return `${milliseconds} ms`
  return `${(milliseconds / 1_000).toFixed(milliseconds < 10_000 ? 1 : 0)} s`
}

/** Live view of a synthetic run: polled activity with every LLM call, its prompt and answer. */
export default function SyntheticLivePanel({
  target,
  activity,
  loading,
  error,
  onClose,
}: {
  target: ExperimentDraft
  activity: ResearchSyntheticActivity | null
  loading: boolean
  error: string | null
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLElement | null>(null)
  useModalFocus(dialogRef, { open: true, onClose })
  const status = activity?.status ?? target.syntheticRunStatus ?? 'idle'
  const active = status === 'queued' || status === 'running'
  const calls = activity?.calls ?? []
  const currentCall = calls.find((call) => call.status === 'running') ?? null
  const latestCall = currentCall ?? calls[0] ?? null
  const statusLabel = status === 'idle' ? 'Not started' : status

  return (
    <section
      ref={dialogRef}
      className="dash-modal dash-live-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="synthetic-live-title"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="dash-live-head">
        <div>
          <h2 id="synthetic-live-title">Live bot activity — {target.name}</h2>
          <p>Updates every two seconds. Expand a step to inspect the exact prompt and latest answer.</p>
        </div>
        <button type="button" className="btn btn-ghost" data-autofocus onClick={onClose}>Close</button>
      </div>
      <div className="dash-live-summary" aria-live="polite">
        <div><span>Run status</span><strong><span className={`dash-live-indicator${active ? ' active' : ''}`}>{statusLabel}</span></strong></div>
        <div><span>Persona runs</span><strong>{activity?.completed ?? target.syntheticRunCompleted ?? 0} / {activity?.total ?? target.syntheticRunTotal ?? 0}</strong></div>
        <div><span>LLM calls recorded</span><strong>{activity?.callCount ?? calls.length}</strong></div>
        <div><span>Current persona</span><strong>{latestCall?.personaName ?? 'Waiting to start'}</strong></div>
      </div>
      {loading && !activity && <div className="dash-live-empty">Loading live activity…</div>}
      {error && <div className="form-error" role="alert">{error}</div>}
      {activity?.error && <div className="form-error" role="alert">{activity.error}</div>}
      {!loading && !error && calls.length === 0 && (
        <div className="dash-live-empty">
          {active ? 'The run is queued. The first bot step will appear here as soon as it starts.' : 'No LLM activity has been recorded for this experiment yet.'}
        </div>
      )}
      {calls.length > 0 && (
        <div className="dash-live-list">
          {calls.map((call) => (
            <article key={call.callId} className={`dash-live-call ${call.status}`}>
              <div className="dash-live-call__head">
                <div>
                  <div className="dash-live-call__title">{SYNTHETIC_CALL_LABELS[call.callType]}</div>
                  <div className="dash-live-call__meta">
                    {call.personaName} · persona run {call.personaRun} · {call.phase} step {call.sequence}
                    {call.videoId ? ` · video ${call.videoId}` : ''}
                    {call.attempt > 1 ? ` · corrective attempt ${call.attempt}` : ''}
                    {' · '}{liveDuration(call.latencyMs)}
                  </div>
                </div>
                <span className="dash-live-call__status">{call.status}</span>
              </div>
              {call.message && <p className="dash-live-call__message">{call.message}</p>}
              <details open={call.status === 'running'}>
                <summary>Inspect prompt and answer</summary>
                <h4>Persona system prompt</h4>
                <pre>{call.systemPrompt}</pre>
                <h4>Task prompt sent to the model</h4>
                <pre>{call.userPrompt}</pre>
                <h4>Model answer</h4>
                <pre>{call.rawAnswer || (call.status === 'running' ? 'Waiting for the model…' : 'No answer returned.')}</pre>
              </details>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
