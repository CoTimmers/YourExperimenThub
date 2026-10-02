import { useCallback, useEffect, useState } from 'react'
import { ApiError } from '../../api/client.ts'
import {
  deleteResearchEnvironment,
  getResearchEnvironmentBases,
  getResearchEnvironments,
  rebuildResearchEnvironment,
  type ResearchEnvironment,
  type ResearchEnvironmentBase,
  type ResearchEnvironmentUsage,
} from '../../api/endpoints.ts'
import {
  ENVIRONMENT_IN_USE_MESSAGE,
  ENVIRONMENT_STATUS_LABELS,
  experimentsUsingEnvironment,
  formatBytes,
  formatComputeSeconds,
  quotaUsage,
  sandboxRequestErrorMessage,
} from '../../lib/environments.ts'
import { DEFAULT_ENVIRONMENT_BASE_ID, RESEARCH_ERROR_CODES, type EnvironmentStatus } from '../../lib/experimentContract.ts'
import type { ExperimentDraft } from '../../lib/experiments.ts'
import { useEmailVerificationGate } from '../../lib/emailVerificationGate.ts'
import { usePolling } from '../../lib/polling.ts'
import { PYTHON_PROJECTS_UNAVAILABLE_MESSAGE, type ResearchCapabilities } from '../../lib/researchCapabilities.ts'
import EnvironmentCreateDialog from './EnvironmentCreateDialog.tsx'
import EnvironmentLogDialog from './EnvironmentLogDialog.tsx'

const LIST_POLL_MS = 3_000

// Keyed by the contract's status enum so a new server value fails type-checking here.
const STATUS_COLORS: Record<EnvironmentStatus, string> = {
  building: '#3ea6ff',
  ready: '#3fb950',
  failed: '#b3261e',
}

function StatusBadge({ status }: { status: EnvironmentStatus }) {
  return (
    <span className="dash-status">
      <span className="dash-status__dot" style={{ background: STATUS_COLORS[status] ?? '#aaaaaa' }} />
      {ENVIRONMENT_STATUS_LABELS[status] ?? status}
    </span>
  )
}

function QuotaCard({ label, used, limit, format }: { label: string; used: number; limit: number; format: (value: number) => string }) {
  const usage = quotaUsage(used, limit)
  return (
    <div className="dash-env-quota">
      <span>{label}</span>
      <strong>{format(usage.used)}{usage.limit > 0 ? ` of ${format(usage.limit)}` : ''}</strong>
      <div
        className="dash-run-progress__track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={usage.limit > 0 ? usage.limit : undefined}
        aria-valuenow={usage.used}
        aria-valuetext={`${format(usage.used)}${usage.limit > 0 ? ` of ${format(usage.limit)}` : ''}`}
      >
        <div className={`dash-run-progress__fill${usage.exhausted ? ' exhausted' : ''}`} style={{ width: `${usage.percent}%` }} />
      </div>
    </div>
  )
}

function formatDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

interface EnvironmentsSectionProps {
  /** Null while capabilities load; `pythonProjects` false disables creation with an explanation. */
  capabilities: ResearchCapabilities | null
  /** Used to explain ENVIRONMENT_IN_USE with the experiments that reference an environment (archived ones included, C18). */
  experiments: ExperimentDraft[]
}

/**
 * Researcher environments (contract P3/P5): the list with status, size and
 * packages, creation with inline requirement validation, build logs polled
 * while building, rebuild of failed builds, deletion, and usage vs quotas.
 */
export default function EnvironmentsSection({ capabilities, experiments }: EnvironmentsSectionProps) {
  const [items, setItems] = useState<ResearchEnvironment[]>([])
  const [usage, setUsage] = useState<ResearchEnvironmentUsage | null>(null)
  const [bases, setBases] = useState<ResearchEnvironmentBase[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [createOpen, setCreateOpen] = useState(false)
  const [logTarget, setLogTarget] = useState<ResearchEnvironment | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const emailGate = useEmailVerificationGate()

  // The list, then polled while a build runs (sequential, paused in a hidden
  // tab, backing off after failures); any action bumps `refreshTick`.
  usePolling(true, refreshTick, {
    intervalMs: LIST_POLL_MS,
    run: (signal) => getResearchEnvironments({ signal }),
    onResult: (result) => {
      const nextItems = Array.isArray(result.items) ? result.items : []
      setItems(nextItems)
      setUsage(result.usage ?? null)
      setError(null)
      setLoading(false)
      return nextItems.some((item) => item.status === 'building')
    },
    onError: (reason) => {
      setError(reason instanceof Error ? reason.message : 'Could not load your environments.')
      setLoading(false)
    },
  })

  // The bases only exist when the executor is enabled (`pythonProjects`); otherwise the call is a 400.
  const projectsEnabled = capabilities?.pythonProjects === true
  useEffect(() => {
    if (!projectsEnabled) return
    let cancelled = false
    const controller = new AbortController()
    getResearchEnvironmentBases({ signal: controller.signal })
      .then((result) => {
        if (!cancelled) setBases(Array.isArray(result.items) ? result.items : [])
      })
      .catch(() => {
        /* The base is still selectable by its default id; the packages list is informational. */
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [projectsEnabled])

  const closeCreate = useCallback(() => setCreateOpen(false), [])
  const closeLog = useCallback(() => setLogTarget(null), [])
  const replaceItem = useCallback((environment: ResearchEnvironment) => {
    setItems((current) => current.map((item) => (item.id === environment.id ? environment : item)))
  }, [])

  function handleCreated(environment: ResearchEnvironment) {
    setItems((current) => [environment, ...current.filter((item) => item.id !== environment.id)])
    setCreateOpen(false)
    setActionError(null)
    setNotice(`Building “${environment.name}”. The list refreshes while it builds.`)
    setRefreshTick((value) => value + 1)
  }

  function experimentsUsing(environment: ResearchEnvironment): ExperimentDraft[] {
    return experimentsUsingEnvironment(experiments, environment.id)
  }

  async function rebuild(environment: ResearchEnvironment) {
    if (busyId) return
    const retry = () => void rebuild(environment)
    if (!emailGate.ensureVerified({ actionLabel: 'Rebuild', retry })) return
    setBusyId(environment.id)
    setActionError(null)
    setNotice(null)
    try {
      const updated = await rebuildResearchEnvironment(environment.id)
      replaceItem(updated)
      setNotice(`Rebuilding “${environment.name}”.`)
      setRefreshTick((value) => value + 1)
    } catch (reason) {
      if (emailGate.handleError(reason, { actionLabel: 'Rebuild', retry })) return
      setActionError(`“${environment.name}” could not be rebuilt: ${sandboxRequestErrorMessage(reason, 'the request failed.')}`)
    } finally {
      setBusyId(null)
    }
  }

  async function remove(environment: ResearchEnvironment) {
    if (busyId) return
    const users = experimentsUsing(environment)
    if (users.length > 0) {
      setActionError(`${ENVIRONMENT_IN_USE_MESSAGE} Used by: ${users.map((experiment) => experiment.name).join(', ')}.`)
      return
    }
    if (!window.confirm(`Delete environment "${environment.name}"? Its image is removed once no other environment shares the same packages. This cannot be undone.`)) return
    setBusyId(environment.id)
    setActionError(null)
    setNotice(null)
    try {
      await deleteResearchEnvironment(environment.id)
      setItems((current) => current.filter((item) => item.id !== environment.id))
      setNotice(`Deleted “${environment.name}”.`)
      setRefreshTick((value) => value + 1)
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === RESEARCH_ERROR_CODES.environmentInUse) {
        // The server knows every reference (other tabs, archived experiments this list may not show yet).
        setActionError(`${ENVIRONMENT_IN_USE_MESSAGE} ${reason.message}`)
      } else {
        setActionError(reason instanceof Error ? `“${environment.name}” was not deleted: ${reason.message}` : 'The environment could not be deleted.')
      }
    } finally {
      setBusyId(null)
    }
  }

  const quotas = capabilities?.environments ?? null
  const projectsAvailable = capabilities?.pythonProjects === true
  const environmentQuota = quotaUsage(usage?.environments ?? items.length, quotas?.maxEnvironments ?? 0)
  const buildingCount = items.filter((item) => item.status === 'building').length
  const createDisabledReason = capabilities === null
    ? 'Checking whether this server can build environments…'
    : !projectsAvailable
      ? PYTHON_PROJECTS_UNAVAILABLE_MESSAGE
      : environmentQuota.exhausted
        ? `You reached the limit of ${environmentQuota.limit} environments. Delete one to create another.`
        : null

  return (
    <section className="dash-env" aria-labelledby="environments-title">
      <div className="dash-env__head">
        <div>
          <h2 id="environments-title">Python environments</h2>
          <p>
            Environments back the Python project arms of your experiments: the shared base image <code>{DEFAULT_ENVIRONMENT_BASE_ID}</code> (numpy, scipy, pandas, scikit-learn)
            plus your own pinned packages, built once in a CPU-only sandbox and reused across experiments.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={createDisabledReason !== null}
          title={createDisabledReason ?? undefined}
          onClick={() => {
            if (emailGate.ensureVerified({ actionLabel: 'New environment', retry: () => setCreateOpen(true) })) setCreateOpen(true)
          }}
        >
          New environment
        </button>
      </div>
      {createDisabledReason && capabilities !== null && (
        <div className="dash-env-note" role="status">{createDisabledReason}</div>
      )}
      <div className="dash-env-quotas" aria-label="Environment usage and quotas">
        <QuotaCard label="Environments" used={usage?.environments ?? items.length} limit={quotas?.maxEnvironments ?? 0} format={(value) => String(Math.round(value))} />
        <QuotaCard label="Storage" used={usage?.totalBytes ?? 0} limit={quotas?.maxTotalBytes ?? 0} format={formatBytes} />
        <QuotaCard label="Compute today (validations, fits, builds)" used={usage?.computeSecondsToday ?? 0} limit={quotas?.dailyComputeSeconds ?? 0} format={formatComputeSeconds} />
      </div>
      {error && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      {actionError && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{actionError}</div>}
      {notice && <p className="dash-env-status-line" role="status">{notice}</p>}
      {buildingCount > 0 && (
        <p className="dash-env-status-line" role="status">
          {buildingCount} build{buildingCount === 1 ? '' : 's'} in progress; this list refreshes every few seconds.
        </p>
      )}
      {loading && items.length === 0 ? (
        <div className="dash-env-empty">Loading your environments…</div>
      ) : items.length === 0 ? (
        <div className="dash-env-empty">
          No environments yet. Projects can always run on the base image; create an environment when a project needs packages beyond numpy, scipy, pandas and scikit-learn.
        </div>
      ) : (
        <div className="dash-env-list">
          {items.map((environment) => {
            const users = experimentsUsing(environment)
            const busy = busyId === environment.id
            return (
              <article key={environment.id} className="dash-env-row" aria-label={`Environment ${environment.name}`}>
                <div>
                  <div className="dash-env-row__title">
                    <span>{environment.name}</span>
                    <StatusBadge status={environment.status} />
                  </div>
                  <div className="dash-env-row__meta">
                    Base {environment.baseId}
                    {environment.status === 'ready' ? ` · ${formatBytes(environment.sizeBytes)}` : ''}
                    {' · '}{environment.packages.length} package{environment.packages.length === 1 ? '' : 's'}
                    {' · created '}{formatDateTime(environment.createdAt)}
                    {environment.updatedAt && environment.updatedAt !== environment.createdAt ? ` · updated ${formatDateTime(environment.updatedAt)}` : ''}
                    {users.length > 0 ? ` · used by ${users.map((experiment) => experiment.name).join(', ')}` : ''}
                  </div>
                  {environment.status === 'failed' && environment.error && (
                    <div className="dash-env-row__error">{environment.error}</div>
                  )}
                  {environment.packages.length > 0 && (
                    <details>
                      <summary>Installed packages</summary>
                      <div className="dash-env-packages">
                        {environment.packages.map((pkg) => <span key={pkg.name}>{pkg.name}=={pkg.version}</span>)}
                      </div>
                    </details>
                  )}
                  {environment.requirements.trim() && (
                    <details>
                      <summary>Pinned requirements</summary>
                      <pre>{environment.requirements}</pre>
                    </details>
                  )}
                </div>
                <div className="dash-actions">
                  <button type="button" className="btn" onClick={() => setLogTarget(environment)}>Build log</button>
                  {environment.status === 'failed' && (
                    <button type="button" className="btn btn-primary" disabled={busy || Boolean(busyId)} onClick={() => void rebuild(environment)}>
                      {busy ? 'Rebuilding…' : 'Rebuild'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={busy || Boolean(busyId) || environment.status === 'building'}
                    title={environment.status === 'building' ? 'Wait for the build to finish before deleting.' : users.length > 0 ? ENVIRONMENT_IN_USE_MESSAGE : undefined}
                    onClick={() => void remove(environment)}
                  >
                    {busy ? 'Deleting…' : 'Delete'}
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}
      {createOpen && (
        <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeCreate}>
          <EnvironmentCreateDialog bases={bases} quotas={quotas} usage={usage} onClose={closeCreate} onCreated={handleCreated} />
        </div>
      )}
      {logTarget && (
        <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeLog}>
          <EnvironmentLogDialog environment={logTarget} onClose={closeLog} onUpdated={replaceItem} />
        </div>
      )}
    </section>
  )
}
