import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '../../api/client.ts'
import { validateResearchProject, type ResearchProjectValidation } from '../../api/endpoints.ts'
import { ENVIRONMENT_STATUS_LABELS, formatBytes, isEnvironmentSelectable, sandboxRequestErrorMessage } from '../../lib/environments.ts'
import {
  DEFAULT_ENVIRONMENT_BASE_ID,
  EXPERIMENT_LIMITS,
  PROJECT_ENTRY_FILE,
  PROJECT_LIMITS,
  type ProjectValidationStage,
} from '../../lib/experimentContract.ts'
import {
  createProjectStarterFiles,
  removeProjectFile,
  renameProjectFile,
  sortedProjectPaths,
  upsertProjectFile,
  validateProjectFilePath,
  validateProjectFiles,
  type ProjectFiles,
} from '../../lib/pythonProjects.ts'
import type { PythonProjectAvailability } from '../../lib/researchCapabilities.ts'
import type { ProjectEnvironmentsState } from '../../lib/useProjectEnvironments.ts'
import HelpTip from '../../components/HelpTip.tsx'

const EDITOR_ID = 'custom-project-file-editor'
const RANKING_PREVIEW_ROWS = 20

const STAGE_LABELS: Record<ProjectValidationStage, string> = {
  load: 'importing the project',
  init: 'creating Recommender()',
  fit: 'running fit(dataset)',
  rank: 'running rank(request)',
  output: 'checking the returned mapping',
}

interface ValidationState {
  running: boolean
  result: ResearchProjectValidation | null
  error: string | null
}

function validationRequestError(reason: unknown): string {
  if (reason instanceof ApiError) return sandboxRequestErrorMessage(reason, 'The project could not be validated.')
  return reason instanceof Error ? reason.message : 'The project could not be validated.'
}

function ValidationResult({ result }: { result: ResearchProjectValidation }) {
  const ranking = Array.isArray(result.ranking) ? result.ranking : []
  const stage = result.stage && result.stage in STAGE_LABELS ? STAGE_LABELS[result.stage] : result.stage ?? 'an unknown stage'
  return (
    <div className="builder-project__result">
      <div className={`builder-expression-status ${result.valid ? 'valid' : 'error'}`} role={result.valid ? 'status' : 'alert'}>
        {result.valid
          ? `Validation passed: ${ranking.length} candidate${ranking.length === 1 ? '' : 's'} ranked in ${Math.round(result.durationMs)} ms (${Math.round(result.cpuMs)} ms CPU).`
          : `Validation failed while ${stage}${result.location ? ` (${result.location})` : ''}: ${result.error || 'no error message was returned'}`}
      </div>
      {!result.valid && result.traceback && (
        <details className="builder-filter-reference" open>
          <summary>Traceback (your project's frames only)</summary>
          <pre className="builder-project__output">{result.traceback}</pre>
        </details>
      )}
      {result.output && (
        <details className="builder-filter-reference" open={!result.valid}>
          <summary>Captured output (print and stderr, bounded to {Math.round(PROJECT_LIMITS.outputMaxBytes / 1_024)} KB)</summary>
          <pre className="builder-project__output">{result.output}</pre>
        </details>
      )}
      {ranking.length > 0 && (
        <details className="builder-filter-reference" open>
          <summary>Ranking preview (top {Math.min(RANKING_PREVIEW_ROWS, ranking.length)} of {ranking.length})</summary>
          <div className="builder-filter-table-wrap">
            <table>
              <thead><tr><th>#</th><th>Video</th><th>Score</th></tr></thead>
              <tbody>
                {ranking.slice(0, RANKING_PREVIEW_ROWS).map((item, index) => (
                  <tr key={`${item.videoId}-${index}`}>
                    <td>{index + 1}</td>
                    <td>{item.videoId}</td>
                    <td>{typeof item.score === 'number' && Number.isFinite(item.score) ? item.score.toFixed(4) : String(item.score)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  )
}

interface PythonProjectEditorProps {
  name: string
  onNameChange: (value: string) => void
  files: ProjectFiles
  onFilesChange: (files: ProjectFiles) => void
  environmentId: string
  onEnvironmentChange: (environmentId: string) => void
  environments: ProjectEnvironmentsState
  availability: PythonProjectAvailability
  /** Id of the saved experiment whose videos build the validation sample; '' before the first save. */
  savedExperimentId: string
}

/**
 * Multi-file Python project editor for a custom algorithm arm (contract P1/P6):
 * file list with add/rename/delete under the client-side path and size rules,
 * one large editor per file, environment selector and sandbox validation.
 */
export default function PythonProjectEditor({
  name,
  onNameChange,
  files,
  onFilesChange,
  environmentId,
  onEnvironmentChange,
  environments: environmentState,
  availability,
  savedExperimentId,
}: PythonProjectEditorProps) {
  const paths = useMemo(() => sortedProjectPaths(files), [files])
  const [selectedPath, setSelectedPath] = useState(paths[0] ?? '')
  const activePath = paths.includes(selectedPath) ? selectedPath : paths[0] ?? ''
  const content = files[activePath] ?? ''
  const projectValidation = useMemo(() => validateProjectFiles(files), [files])
  const totalChars = projectValidation.totalChars
  const [newPath, setNewPath] = useState('')
  const [newPathError, setNewPathError] = useState<string | null>(null)
  const [rename, setRename] = useState<{ from: string; to: string; error: string | null } | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [validation, setValidation] = useState<ValidationState>({ running: false, result: null, error: null })
  const validationRequest = useRef<AbortController | null>(null)

  useEffect(() => () => validationRequest.current?.abort(), [])

  useEffect(() => {
    if (!expanded) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [expanded])

  const { bases, environments, loading: environmentsLoading, error: environmentsError, reload } = environmentState
  const base = bases[0] ?? null
  const baseId = base?.id ?? DEFAULT_ENVIRONMENT_BASE_ID
  const selectedEnvironment = environmentId ? environments?.find((item) => item.id === environmentId) ?? null : null
  const environmentMissing = Boolean(environmentId) && environments !== null && !selectedEnvironment
  const environmentUsable = !environmentId || environments === null || isEnvironmentSelectable(selectedEnvironment)
  const canValidate = availability.available && !validation.running && projectValidation.publishable && environmentUsable

  function updateActiveFile(nextContent: string) {
    if (!activePath) return
    onFilesChange(upsertProjectFile(files, activePath, nextContent))
  }

  function insertAtCursor(text: string) {
    const textarea = document.getElementById(EDITOR_ID) as HTMLTextAreaElement | null
    const start = textarea?.selectionStart ?? content.length
    const end = textarea?.selectionEnd ?? start
    updateActiveFile(`${content.slice(0, start)}${text}${content.slice(end)}`)
    window.requestAnimationFrame(() => {
      textarea?.focus()
      textarea?.setSelectionRange(start + text.length, start + text.length)
    })
  }

  function addFile() {
    const path = newPath.trim()
    if (paths.length >= PROJECT_LIMITS.filesMax) {
      setNewPathError(`A project supports at most ${PROJECT_LIMITS.filesMax} files.`)
      return
    }
    const error = validateProjectFilePath(path, paths)
    if (error) {
      setNewPathError(error)
      return
    }
    onFilesChange(upsertProjectFile(files, path, path.endsWith('.py') ? `"""${path}"""\n` : ''))
    setSelectedPath(path)
    setNewPath('')
    setNewPathError(null)
  }

  function commitRename() {
    if (!rename) return
    const to = rename.to.trim()
    const error = validateProjectFilePath(to, paths, rename.from)
    if (error) {
      setRename({ ...rename, error })
      return
    }
    onFilesChange(renameProjectFile(files, rename.from, to))
    if (activePath === rename.from) setSelectedPath(to)
    setRename(null)
  }

  function deleteFile(path: string) {
    if (path === PROJECT_ENTRY_FILE) return
    if (!window.confirm(`Delete ${path} from the project?`)) return
    onFilesChange(removeProjectFile(files, path))
  }

  function resetToStarter() {
    if (paths.length > 0 && !window.confirm('Replace every file with the starter template? Your current files are discarded.')) return
    onFilesChange(createProjectStarterFiles())
    setSelectedPath(PROJECT_ENTRY_FILE)
    setValidation({ running: false, result: null, error: null })
  }

  function runValidation() {
    validationRequest.current?.abort()
    const controller = new AbortController()
    validationRequest.current = controller
    setValidation({ running: true, result: null, error: null })
    validateResearchProject(
      { files, environmentId, experimentId: savedExperimentId || undefined },
      { signal: controller.signal },
    )
      .then((result) => {
        if (!controller.signal.aborted) setValidation({ running: false, result, error: null })
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        setValidation({ running: false, result: null, error: validationRequestError(reason) })
      })
  }

  return (
    <div className={`builder-project${expanded ? ' expanded' : ''}`}>
      {!availability.available && (
        <div className="builder-warning" role={availability.pending ? 'status' : 'alert'}>{availability.reason}</div>
      )}
      <div className="builder-filter-composition">
        <strong>Project arms replace the configured filters.</strong> The pre- and post-filters of this experiment are not applied to this arm:
        your <code>Recommender.rank()</code> receives the whole candidate list and returns the final <code>{'{videoId: score}'}</code> mapping
        (omit a candidate to exclude it). The sandbox’s <code>yeh</code> package offers the built-in filters as helpers. Other arms keep the configured pipeline.
      </div>

      <div className="builder-grid">
        <div className="field">
          <label htmlFor="custom-project-algorithm-name">Algorithm name</label>
          <input
            id="custom-project-algorithm-name"
            className="input"
            value={name}
            maxLength={EXPERIMENT_LIMITS.customAlgorithmNameMaxLength}
            onChange={(event) => onNameChange(event.currentTarget.value)}
            placeholder="my-python-project"
          />
        </div>
        <div className="field">
          <div className="field__label">
            <label htmlFor="custom-project-environment">Environment</label>
            <HelpTip topic="pythonProjects" />
          </div>
          <select
            id="custom-project-environment"
            className="input"
            value={environmentId}
            onChange={(event) => onEnvironmentChange(event.currentTarget.value)}
            aria-describedby="custom-project-environment-help"
          >
            <option value="">
              Base image {baseId}{base ? ` — Python ${base.python}, ${base.packages.length} packages` : ' (numpy, scipy, pandas, scikit-learn)'}
            </option>
            {(environments ?? []).map((environment) => (
              <option key={environment.id} value={environment.id} disabled={!isEnvironmentSelectable(environment)}>
                {environment.name} — {ENVIRONMENT_STATUS_LABELS[environment.status] ?? environment.status}
                {environment.status === 'ready' ? `, ${formatBytes(environment.sizeBytes)}` : ''}
              </option>
            ))}
            {environmentMissing && <option value={environmentId}>Missing environment ({environmentId})</option>}
          </select>
          <span id="custom-project-environment-help" className="builder-expression-help">
            {environmentsLoading
              ? 'Loading your environments…'
              : environmentsError
                ? <>{environmentsError} <button type="button" className="btn btn-ghost" onClick={reload}>Retry</button></>
                : environmentMissing
                  ? 'The saved environment no longer exists. Choose the base image or one of your ready environments.'
                  : selectedEnvironment && !isEnvironmentSelectable(selectedEnvironment)
                    ? `This environment is ${ENVIRONMENT_STATUS_LABELS[selectedEnvironment.status].toLowerCase()}; publishing needs a ready environment or the base image.`
                    : 'Only ready environments can be selected. Build environments with pinned packages in the dashboard’s Environments section.'}
          </span>
        </div>
      </div>

      <details className="builder-filter-reference">
        <summary>Packages available to this project</summary>
        <p>
          Base image <code>{baseId}</code>{base ? ` (Python ${base.python})` : ''}: CPU-only numpy, scipy, pandas and scikit-learn plus the <code>yeh</code> helper package.
          {selectedEnvironment ? ` Environment “${selectedEnvironment.name}” adds the packages below.` : ''}
        </p>
        {base && base.packages.length > 0 && (
          <div className="builder-project__packages" aria-label="Base image packages">
            {base.packages.map((pkg) => <span key={pkg.name}>{pkg.name}=={pkg.version}</span>)}
          </div>
        )}
        {selectedEnvironment && selectedEnvironment.packages.length > 0 && (
          <div className="builder-project__packages" aria-label={`Packages of ${selectedEnvironment.name}`}>
            {selectedEnvironment.packages.map((pkg) => <span key={pkg.name}>{pkg.name}=={pkg.version}</span>)}
          </div>
        )}
      </details>

      <div className="builder-project__layout">
        <div className="builder-project__files" role="group" aria-label="Project files">
          <div className="builder-project__meta">
            {paths.length}/{PROJECT_LIMITS.filesMax} files · {totalChars.toLocaleString()}/{PROJECT_LIMITS.totalMaxChars.toLocaleString()} characters
          </div>
          {paths.map((path) => {
            const issue = projectValidation.fileIssues[path]
            const isEntry = path === PROJECT_ENTRY_FILE
            if (rename?.from === path) {
              return (
                <div key={path} className="builder-project__file active">
                  <div className="builder-project__rename">
                    <input
                      className="input"
                      aria-label={`New path for ${path}`}
                      value={rename.to}
                      maxLength={PROJECT_LIMITS.pathMaxLength}
                      autoFocus
                      onChange={(event) => setRename({ ...rename, to: event.currentTarget.value, error: null })}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          commitRename()
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          event.stopPropagation()
                          setRename(null)
                        }
                      }}
                    />
                    <div className="builder-project__file-actions">
                      <button type="button" className="btn btn-primary" onClick={commitRename}>Save</button>
                      <button type="button" className="btn" onClick={() => setRename(null)}>Cancel</button>
                    </div>
                    {rename.error && <span className="builder-project__file-issue" role="alert">{rename.error}</span>}
                  </div>
                </div>
              )
            }
            return (
              <div key={path} className={`builder-project__file${path === activePath ? ' active' : ''}${issue ? ' invalid' : ''}`}>
                <button
                  type="button"
                  className="builder-project__file-name"
                  aria-current={path === activePath ? 'true' : undefined}
                  onClick={() => setSelectedPath(path)}
                >
                  <span>{path}</span>
                  {isEntry && <span className="builder-filter-order">entry</span>}
                </button>
                {!isEntry && (
                  <div className="builder-project__file-actions">
                    <button type="button" className="btn btn-ghost" aria-label={`Rename ${path}`} onClick={() => setRename({ from: path, to: path, error: null })}>Rename</button>
                    <button type="button" className="btn btn-danger" aria-label={`Delete ${path}`} onClick={() => deleteFile(path)}>Delete</button>
                  </div>
                )}
                {issue && <span className="builder-project__file-issue" role="alert">{issue}</span>}
              </div>
            )
          })}
          <div className="builder-project__add">
            <input
              className="input"
              aria-label="New file path"
              placeholder="helpers.py or data/weights.json"
              value={newPath}
              maxLength={PROJECT_LIMITS.pathMaxLength}
              aria-invalid={newPathError ? 'true' : undefined}
              aria-describedby={newPathError ? 'custom-project-new-path-error' : undefined}
              onChange={(event) => {
                setNewPath(event.currentTarget.value)
                setNewPathError(null)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                addFile()
              }}
            />
            <button type="button" className="btn" onClick={addFile}>Add file</button>
          </div>
          {newPathError && <span id="custom-project-new-path-error" className="builder-project__file-issue" role="alert">{newPathError}</span>}
          <button type="button" className="btn btn-ghost" onClick={resetToStarter}>Reset to starter template</button>
        </div>

        <div className="field builder-project__editor">
          <div className="builder-python-editor-heading">
            <label htmlFor={EDITOR_ID}>{activePath || 'No file selected'}</label>
            <div>
              <span>{content.length.toLocaleString()}/{PROJECT_LIMITS.fileMaxChars.toLocaleString()} characters</span>
              <button type="button" className="btn btn-ghost" onClick={() => setExpanded((current) => !current)}>
                {expanded ? 'Exit full screen' : 'Expand editor'}
              </button>
            </div>
          </div>
          <textarea
            id={EDITOR_ID}
            className="input builder-python-editor"
            value={content}
            disabled={!activePath}
            onChange={(event) => updateActiveFile(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Tab') return
              event.preventDefault()
              insertAtCursor('    ')
            }}
            maxLength={PROJECT_LIMITS.fileMaxChars}
            spellCheck={false}
            aria-describedby="custom-project-editor-help"
          />
          <span id="custom-project-editor-help" className="builder-expression-help">
            <code>{PROJECT_ENTRY_FILE}</code> must define <code>class Recommender</code> with <code>rank(self, request)</code> returning <code>{'{videoId: score}'}</code>;
            <code>fit(self, dataset)</code> is optional and runs once per sandbox. Press Tab to insert four spaces. The starter README.md documents both payloads.
          </span>
        </div>
      </div>

      {projectValidation.errors.length > 0 && (
        <div className="builder-expression-status error" role="alert">{projectValidation.errors.slice(0, 3).join(' ')}</div>
      )}

      <div className="builder-project__validate">
        <button type="button" className="btn btn-primary" disabled={!canValidate} onClick={runValidation}>
          {validation.running ? 'Validating in sandbox…' : 'Validate project'}
        </button>
        <span className="builder-project__meta">
          Runs the project once in an isolated sandbox on {savedExperimentId ? 'a sample of this experiment’s videos' : 'a built-in sample dataset (save the draft first to use your own videos)'}.
          Counts toward your daily compute budget.
        </span>
      </div>
      {validation.running && (
        <div className="builder-expression-status valid" role="status">Importing, fitting and ranking in the sandbox… this can take up to two minutes.</div>
      )}
      {validation.error && <div className="builder-expression-status error" role="alert">{validation.error}</div>}
      {validation.result && <ValidationResult result={validation.result} />}
    </div>
  )
}
