import { useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  createResearchEnvironment,
  type ResearchEnvironment,
  type ResearchEnvironmentBase,
  type ResearchEnvironmentUsage,
} from '../../api/endpoints.ts'
import {
  CPU_ONLY_NOTE,
  formatBytes,
  validateEnvironmentName,
  validateRequirements,
  sandboxRequestErrorMessage,
} from '../../lib/environments.ts'
import { DEFAULT_ENVIRONMENT_BASE_ID, ENVIRONMENT_LIMITS } from '../../lib/experimentContract.ts'
import { useEmailVerificationGate } from '../../lib/emailVerificationGate.ts'
import { useModalFocus } from '../../lib/modalFocus.ts'
import type { ResearchEnvironmentQuotas } from '../../lib/researchCapabilities.ts'

interface EnvironmentCreateDialogProps {
  bases: ResearchEnvironmentBase[]
  quotas: ResearchEnvironmentQuotas | null
  usage: ResearchEnvironmentUsage | null
  onClose: () => void
  onCreated: (environment: ResearchEnvironment) => void
}

/**
 * Create form for a researcher environment (contract P3/P5): name, base image
 * and pinned requirements validated inline with the same rules as the API.
 */
export default function EnvironmentCreateDialog({ bases, quotas, usage, onClose, onCreated }: EnvironmentCreateDialogProps) {
  const dialogRef = useRef<HTMLFormElement | null>(null)
  useModalFocus(dialogRef, { open: true, onClose })
  const [name, setName] = useState('')
  const [baseId, setBaseId] = useState(bases[0]?.id ?? DEFAULT_ENVIRONMENT_BASE_ID)
  const [requirements, setRequirements] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const emailGate = useEmailVerificationGate()

  const nameError = validateEnvironmentName(name)
  const validation = useMemo(() => validateRequirements(requirements), [requirements])
  const showNameError = attempted && nameError !== null
  const showRequirementErrors = validation.errors.length > 0 && (attempted || requirements.trim().length > 0)
  const selectedBase = bases.find((base) => base.id === baseId) ?? null

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    setAttempted(true)
    if (nameError || !validation.valid) return
    setSubmitting(true)
    setError(null)
    try {
      const environment = await createResearchEnvironment({
        name: name.trim(),
        baseId,
        // Sent as typed: the API skips blank and comment lines itself, so its
        // "Line N" messages match the textarea.
        requirements,
      })
      onCreated(environment)
    } catch (reason) {
      if (emailGate.handleError(reason, { keptNote: 'Your environment’s name and packages stay in this form: create it once your address is confirmed.' })) return
      setError(sandboxRequestErrorMessage(reason, 'The environment could not be created.'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form
      ref={dialogRef}
      className="dash-modal dash-env-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="environment-create-title"
      onMouseDown={(event) => event.stopPropagation()}
      onSubmit={(event) => void submit(event)}
    >
      <h2 id="environment-create-title">New environment</h2>
      <p>
        An environment is the shared base image plus your pinned packages, installed once from PyPI inside a build sandbox and reused by every project that selects it.
        {quotas && usage
          ? ` You use ${usage.environments} of ${quotas.maxEnvironments} environments and ${formatBytes(usage.totalBytes)} of ${formatBytes(quotas.maxTotalBytes)}; each environment may add up to ${formatBytes(quotas.maxEnvironmentBytes)}.`
          : ''}
      </p>
      <div className="dash-env-note" role="note">
        <strong>CPU only.</strong> {CPU_ONLY_NOTE}
      </div>
      {error && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      <div className="dash-field">
        <label htmlFor="environment-name">Name</label>
        <input
          id="environment-name"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          maxLength={ENVIRONMENT_LIMITS.nameMaxLength}
          placeholder="boosting-experiments"
          autoComplete="off"
          aria-invalid={showNameError ? 'true' : undefined}
          aria-describedby={showNameError ? 'environment-name-error' : undefined}
          disabled={submitting}
          data-autofocus
        />
        {showNameError && <span id="environment-name-error" className="form-error" role="alert">{nameError}</span>}
      </div>
      <div className="dash-field">
        <label htmlFor="environment-base">Base image</label>
        <select id="environment-base" value={baseId} onChange={(event) => setBaseId(event.currentTarget.value)} disabled={submitting}>
          {bases.length === 0 && <option value={DEFAULT_ENVIRONMENT_BASE_ID}>{DEFAULT_ENVIRONMENT_BASE_ID}</option>}
          {bases.map((base) => (
            <option key={base.id} value={base.id}>{base.id} — Python {base.python}, {base.packages.length} packages</option>
          ))}
        </select>
        {selectedBase && selectedBase.packages.length > 0 && (
          <span className="dash-key-note">
            Already included: {selectedBase.packages.map((pkg) => `${pkg.name} ${pkg.version}`).join(', ')}.
          </span>
        )}
      </div>
      <div className="dash-field">
        <label htmlFor="environment-requirements">Pinned requirements</label>
        <textarea
          id="environment-requirements"
          value={requirements}
          onChange={(event) => setRequirements(event.currentTarget.value)}
          placeholder={'lightgbm==4.5.0\nimplicit==0.7.2'}
          spellCheck={false}
          aria-invalid={showRequirementErrors ? 'true' : undefined}
          aria-describedby={`environment-requirements-help${showRequirementErrors ? ' environment-requirements-errors' : ''}`}
          disabled={submitting}
        />
        <span id="environment-requirements-help" className="dash-key-note">
          One package per line as <code>name==version</code> (extras allowed: <code>name[extra]==version</code>), at most {ENVIRONMENT_LIMITS.requirementLinesMax} lines and {ENVIRONMENT_LIMITS.requirementsMaxChars.toLocaleString()} characters.
          No URLs, paths, options, environment markers or hashes. {validation.requirements.length}/{ENVIRONMENT_LIMITS.requirementLinesMax} packages listed.
        </span>
        {showRequirementErrors && (
          <ul id="environment-requirements-errors" className="dash-env-issues errors" role="alert">
            {validation.errors.map((issue) => (
              <li key={`${issue.line}-${issue.message}`}>{issue.line > 0 ? `Line ${issue.line} (${issue.text}): ` : ''}{issue.message}</li>
            ))}
          </ul>
        )}
        {validation.warnings.length > 0 && (
          <ul className="dash-env-issues warnings" role="status">
            {validation.warnings.map((issue) => <li key={`${issue.line}-${issue.message}`}>Line {issue.line}: {issue.message}</li>)}
          </ul>
        )}
      </div>
      <div className="dash-modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={submitting}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={submitting || (attempted && (nameError !== null || !validation.valid))}>
          {submitting ? 'Starting build…' : 'Create and build'}
        </button>
      </div>
    </form>
  )
}
