import { useEffect, useRef, useState } from 'react'
import { getResearchEnvironment, type ResearchEnvironment } from '../../api/endpoints.ts'
import { ENVIRONMENT_STATUS_LABELS, formatBytes } from '../../lib/environments.ts'
import { useModalFocus } from '../../lib/modalFocus.ts'
import { usePolling } from '../../lib/polling.ts'

const LOG_POLL_MS = 2_000

interface EnvironmentLogDialogProps {
  environment: ResearchEnvironment
  onClose: () => void
  /** Called with every refreshed record so the list behind the dialog stays current. */
  onUpdated: (environment: ResearchEnvironment) => void
}

/** Build log of one environment (`GET /research/environments/:id`), refreshed every two seconds while it builds. */
export default function EnvironmentLogDialog({ environment, onClose, onUpdated }: EnvironmentLogDialogProps) {
  const dialogRef = useRef<HTMLElement | null>(null)
  useModalFocus(dialogRef, { open: true, onClose })
  const [current, setCurrent] = useState(environment)
  const [log, setLog] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const onUpdatedRef = useRef(onUpdated)
  const environmentId = environment.id

  useEffect(() => {
    onUpdatedRef.current = onUpdated
  }, [onUpdated])

  // Refreshed while the build runs (sequential, paused in a hidden tab, backing off after failures).
  usePolling(true, environmentId, {
    intervalMs: LOG_POLL_MS,
    run: (signal) => getResearchEnvironment(environmentId, { signal }),
    onResult: (detail) => {
      setCurrent(detail.environment)
      setLog(typeof detail.log === 'string' ? detail.log : '')
      setError(null)
      setLoading(false)
      onUpdatedRef.current(detail.environment)
      return detail.environment.status === 'building'
    },
    onError: (reason) => {
      setError(reason instanceof Error ? reason.message : 'Could not load the build log.')
      setLoading(false)
    },
  })

  const building = current.status === 'building'

  return (
    <section
      ref={dialogRef}
      className="dash-modal dash-live-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="environment-log-title"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="dash-live-head">
        <div>
          <h2 id="environment-log-title">Build log — {current.name}</h2>
          <p>
            Base {current.baseId} · {ENVIRONMENT_STATUS_LABELS[current.status] ?? current.status}
            {current.status === 'ready' ? ` · ${formatBytes(current.sizeBytes)}` : ''}
          </p>
        </div>
        <button type="button" className="btn btn-ghost" data-autofocus onClick={onClose}>Close</button>
      </div>
      <p className="dash-env-status-line" role="status">
        {building
          ? 'Building in an isolated sandbox with access to PyPI only; this view refreshes every two seconds.'
          : current.status === 'failed'
            ? 'The build failed. Fix the requirements and rebuild, or delete the environment.'
            : 'The build finished; the image is ready for your projects.'}
      </p>
      {error && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      {current.error && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{current.error}</div>}
      {loading && !log ? (
        <div className="dash-live-empty">Loading the build log…</div>
      ) : (
        <pre className="dash-env-log" aria-label={`Build log of ${current.name}`}>{log || 'No build output has been recorded yet.'}</pre>
      )}
    </section>
  )
}
