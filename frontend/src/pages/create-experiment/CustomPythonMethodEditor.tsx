import { useEffect, useMemo, useState } from 'react'
import { validateResearchPythonFilter, type ResearchPythonFilterSample } from '../../api/endpoints.ts'
import {
  ALGORITHM_CONTEXT_VARIABLES,
  ALGORITHM_RECIPES,
  ALGORITHM_VARIABLES,
  sampleAlgorithmRows,
} from '../../lib/algorithmConfiguration.ts'
import {
  FILTER_CONTEXT_VARIABLES,
  PYTHON_RUNTIME_CAPABILITIES,
  filterRecipesForStage,
  filterVariablesForStage,
  sampleFilterRows,
} from '../../lib/filterConfiguration.ts'
import { EXPERIMENT_LIMITS } from '../../lib/experimentContract.ts'
import {
  MAX_PYTHON_FILTER_LENGTH,
  validatePythonMethodStructure,
  type CustomPythonStage,
} from '../../lib/pythonFilter.ts'
import HelpTip from '../../components/HelpTip.tsx'

export default function CustomPythonMethodEditor({
  stage,
  name,
  code,
  onNameChange,
  onCodeChange,
}: {
  stage: CustomPythonStage
  name: string
  code: string
  onNameChange: (value: string) => void
  onCodeChange: (value: string) => void
}) {
  const variables = stage === 'algorithm' ? ALGORITHM_VARIABLES : filterVariablesForStage(stage)
  const contextVariables = stage === 'algorithm' ? ALGORITHM_CONTEXT_VARIABLES : FILTER_CONTEXT_VARIABLES
  const recipes = stage === 'algorithm' ? ALGORITHM_RECIPES : filterRecipesForStage(stage)
  const samples = useMemo(
    () => stage === 'algorithm' ? sampleAlgorithmRows() : sampleFilterRows(stage),
    [stage],
  )
  const [expanded, setExpanded] = useState(false)
  const textareaId = `custom-${stage}-python-code`
  const structureError = useMemo(() => validatePythonMethodStructure(stage, code), [code, stage])
  const [preview, setPreview] = useState<{
    checking: boolean
    error: string | null
    rows: Array<{ label: string; result: number | boolean }>
  }>({ checking: false, error: structureError, rows: [] })

  useEffect(() => {
    if (structureError) {
      setPreview({ checking: false, error: structureError, rows: [] })
      return
    }
    let cancelled = false
    setPreview((current) => ({ ...current, checking: true, error: null }))
    const timer = window.setTimeout(() => {
      void validateResearchPythonFilter({
        stage,
        source: code,
        samples: samples.map((sample, index) => ({
          id: String(index),
          candidate: sample.candidate,
          context: sample.context,
        })) as ResearchPythonFilterSample[],
      }).then((result) => {
        if (cancelled) return
        if (!result.valid) {
          setPreview({ checking: false, error: result.error || 'The Python implementation is invalid.', rows: [] })
          return
        }
        const rows = (result.results ?? []).flatMap((item) => {
          const sample = samples[Number(item.id)]
          return sample && (typeof item.value === 'boolean' || typeof item.value === 'number')
            ? [{ label: sample.label, result: item.value }]
            : []
        })
        setPreview({
          checking: false,
          error: null,
          rows: stage === 'post' || stage === 'algorithm'
            ? [...rows].sort((left, right) => Number(right.result) - Number(left.result))
            : rows,
        })
      }).catch((validationError: unknown) => {
        if (!cancelled) {
          setPreview({
            checking: false,
            error: validationError instanceof Error ? validationError.message : 'Could not validate the Python implementation.',
            rows: [],
          })
        }
      })
    }, 500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [code, samples, stage, structureError])

  useEffect(() => {
    if (!expanded) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [expanded])

  function insertCode(text: string) {
    const textarea = document.getElementById(textareaId) as HTMLTextAreaElement | null
    const start = textarea?.selectionStart ?? code.length
    const end = textarea?.selectionEnd ?? start
    onCodeChange(`${code.slice(0, start)}${text}${code.slice(end)}`)
    window.requestAnimationFrame(() => {
      textarea?.focus()
      textarea?.setSelectionRange(start + text.length, start + text.length)
    })
  }

  return (
    <div className={`builder-custom-filter-editor${expanded ? ' expanded' : ''}`}>
      <div className="builder-grid">
        <div className="field">
          <label htmlFor={`custom-${stage}-method-name`}>{stage === 'algorithm' ? 'Algorithm name' : 'Method name'}</label>
          <input
            id={`custom-${stage}-method-name`}
            className="input"
            value={name}
            maxLength={stage === 'algorithm' ? EXPERIMENT_LIMITS.customAlgorithmNameMaxLength : EXPERIMENT_LIMITS.customFilterNameMaxLength}
            onChange={(event) => onNameChange(event.currentTarget.value)}
            placeholder={stage === 'pre' ? 'my-candidate-rule' : stage === 'post' ? 'my-ranking-formula' : 'my-python-ranker'}
          />
        </div>
        <div className="field">
          <label htmlFor={`custom-${stage}-method-recipe`}>Start from a recipe</label>
          <select
            id={`custom-${stage}-method-recipe`}
            className="input"
            value=""
            onChange={(event) => {
              const recipe = recipes.find((item) => item.label === event.currentTarget.value)
              if (recipe) onCodeChange(recipe.code)
            }}
          >
            <option value="">Choose a starter…</option>
            {recipes.map((recipe) => (
              <option key={recipe.label} value={recipe.label}>{recipe.label} — {recipe.description}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="field">
        <div className="builder-python-editor-heading">
          <span className="builder-python-editor-title">
            <label htmlFor={textareaId}>Python implementation</label>
            <HelpTip topic="quickFunctions" />
          </span>
          <div>
            <span>{code.length.toLocaleString()}/{MAX_PYTHON_FILTER_LENGTH.toLocaleString()} characters</span>
            <button type="button" className="btn btn-ghost" onClick={() => setExpanded((current) => !current)}>
              {expanded ? 'Exit full screen' : 'Expand editor'}
            </button>
          </div>
        </div>
        <textarea
          id={textareaId}
          className="input builder-python-editor"
          value={code}
          onChange={(event) => onCodeChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Tab') return
            event.preventDefault()
            insertCode('    ')
          }}
          maxLength={MAX_PYTHON_FILTER_LENGTH}
          spellCheck={false}
        />
        <span className="builder-expression-help">
          {stage === 'pre'
            ? 'Implement pre_filter(candidate, context). Return True to keep the candidate and False to remove it.'
            : stage === 'post'
              ? 'Implement post_filter(candidate, context). Return a finite number; candidates with higher values appear first.'
              : 'Implement score_candidate(candidate, context). Return one finite number for each candidate; higher scores rank first.'}
          {' '}{PYTHON_RUNTIME_CAPABILITIES}
        </span>
      </div>

      <div className="builder-variable-chips" aria-label={`Available ${stage === 'algorithm' ? 'algorithm' : 'filter'} variables`}>
        {[...variables, ...contextVariables].map((variable) => (
          <button
            key={variable.name}
            type="button"
            className="builder-prompt-variable"
            title={variable.description}
            onClick={() => insertCode(variable.accessor)}
          >
            {variable.name}
          </button>
        ))}
      </div>
      <div className="builder-prompt-help">Select a variable to insert its complete Python accessor at the cursor. Press Tab in the editor to insert four spaces.</div>

      <div className={preview.error ? 'builder-expression-status error' : 'builder-expression-status valid'} role="status">
        {preview.error
          ? preview.error
          : preview.checking ? 'Validating and running the Python function on sample candidates…' : 'Python validation passed.'}
      </div>

      <details className="builder-filter-reference" open>
        <summary>Candidate variables</summary>
        <div className="builder-filter-table-wrap">
          <table>
            <thead><tr><th>Variable</th><th>Type / range</th><th>Meaning</th><th>Example</th></tr></thead>
            <tbody>
              {variables.map((variable) => (
                <tr key={variable.name}>
                  <td><code>{variable.accessor}</code></td>
                  <td>{variable.type} · {variable.range}</td>
                  <td>{variable.description}</td>
                  <td><code>{Array.isArray(variable.sample) ? JSON.stringify(variable.sample) : String(variable.sample)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p><code>candidate</code> contains the item being evaluated. Subscript updates such as <code>candidate["popularity"] = 0.5</code> are scratch space for the current ranking call only and never persist.</p>
        <p><strong>Context variables</strong> describe the current experiment and ranking call.</p>
        <div className="builder-filter-table-wrap">
          <table>
            <thead><tr><th>Context value</th><th>Type / range</th><th>Meaning</th><th>Example</th></tr></thead>
            <tbody>
              {contextVariables.map((variable) => (
                <tr key={variable.name}>
                  <td><code>{variable.accessor}</code></td>
                  <td>{variable.type} · {variable.range}</td>
                  <td>{variable.description}</td>
                  <td><code>{Array.isArray(variable.sample) ? JSON.stringify(variable.sample) : String(variable.sample)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <details className="builder-filter-reference" open>
        <summary>Sample preview</summary>
        {preview.error ? (
          <p>Fix the Python implementation above to preview its behavior.</p>
        ) : preview.checking ? (
          <p>Running the function on safe sample candidates…</p>
        ) : preview.rows.length === 0 ? (
          <p>The implementation is valid. Sample results will appear when the Python runtime returns them.</p>
        ) : (
          <div className="builder-filter-table-wrap">
            <table>
              <thead>
                <tr><th>{stage === 'pre' ? 'Candidate' : 'Predicted order'}</th><th>{stage === 'pre' ? 'Decision' : 'Python score'}</th></tr>
              </thead>
              <tbody>
                {preview.rows.map((row, index) => (
                  <tr key={row.label}>
                    <td>{stage !== 'pre' ? `${index + 1}. ` : ''}{row.label}</td>
                    <td>{typeof row.result === 'boolean' ? (row.result ? 'Keep' : 'Remove') : row.result.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </div>
  )
}
