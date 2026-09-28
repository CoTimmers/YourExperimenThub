import { useEffect, useRef, useState } from 'react'
import { getResearchEnvironment, type ResearchEnvironment } from '../../api/endpoints.ts'
import { ENVIRONMENT_STATUS_LABELS, formatBytes } from '../../lib/environments.ts'
import { useModalFocus } from '../../lib/modalFocus.ts'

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
  const [refreshTick, setRefreshTick] = useState(0)
  const onUpdatedRef = useRef(onUpdated)
  const environmentId = environment.id

  useEffect(() => {
    onUpdatedRef.current = onUpdated
  }, [onUpdated])

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    const controller = new AbortController()
    getResearchEnvironment(environmentId, { signal: controller.signal })
      .then((detail) => {
        if (cancelled) return
        setCurrent(detail.environment)
        setLog(typeof detail.log === 'string' ? detail.log : '')
        setError(null)
        onUpdatedRef.current(detail.environment)
        if (detail.environment.status === 'building') {
          timer = window.setTimeout(() => setRefreshTick((value) => value + 1), LOG_POLL_MS)
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : 'Could not load the build log.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      controller.abort()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [environmentId, refreshTick])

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
