import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  getPublishedAlgorithm,
  getPublishedAlgorithms,
  getResearchExperimentDatabase,
  getSharedResearchDatasetDatabase,
  getSharedResearchDatasets,
  publishResearchAlgorithm,
  sendResearchExperimentInvitations,
  startResearchSyntheticRuns,
  validateResearchPythonFilter,
  type ResearchInvitationDelivery,
  type ResearchPythonFilterSample,
  unpublishResearchAlgorithm,
} from '../api/endpoints.ts'
import type {
  PublishedAlgorithmDetail,
  PublishedAlgorithmSummary,
  SharedResearchDatasetSummary,
} from '../api/types.ts'
import { useAuth } from '../context/AuthContext.tsx'
import { downloadText } from '../lib/download.ts'
import {
  MAX_PYTHON_FILTER_LENGTH,
  validatePythonMethodStructure,
  type CustomPythonStage,
} from '../lib/pythonFilter.ts'
import {
  ALGORITHM_CONTEXT_VARIABLES,
  ALGORITHM_RECIPES,
  ALGORITHM_VARIABLES,
  DEFAULT_ALGORITHM_PYTHON,
  sampleAlgorithmRows,
} from '../lib/algorithmConfiguration.ts'
import {
  DEFAULT_POST_FILTER_PYTHON,
  DEFAULT_PRE_FILTER_PYTHON,
  FILTER_CONTEXT_VARIABLES,
  PYTHON_RUNTIME_CAPABILITIES,
  filterRecipesForStage,
  filterVariablesForStage,
  sampleFilterRows,
} from '../lib/filterConfiguration.ts'
import {
  BASELINE_ALGORITHMS,
  FEEDBACK_OPTIONS,
  INTERACTION_IMPORT_TEMPLATE,
  POST_FILTER_METHODS,
  PRE_FILTER_METHODS,
  countNonEmptyLines,
  createExperimentCode,
  createId,
  csvToVideoLines,
  parseExternalVideoIds,
  publishedAlgorithmArmId,
  type AlgorithmAssignmentMode,
  type DatasetMode,
  type ExperimentDatabase,
  type ExperimentDraft,
  type ExperimentPurpose,
  type FeedbackQuestion,
  type FeedbackType,
  type ParticipantMode,
  type PostFilterMethod,
  type PreFilterMethod,
  type QuestionType,
  type SyntheticPersona,
  type TrainingVideoSelection,
  type VideoFormat,
  isExperimentDatabase,
  upsertExperiment,
  validateManualAlgorithmAssignments,
  validateInteractionImport,
} from '../lib/experiments.ts'
import {
  DEFAULT_SYNTHETIC_PROMPTS,
  SYNTHETIC_PROMPT_VARIABLES,
  createSyntheticPromptDefaults,
  promptPlaceholder,
  validateSyntheticPromptTemplate,
  type SyntheticPromptKind,
} from '../lib/syntheticPrompts.ts'

const PAGE_CSS = `
.builder-page { max-width: 1180px; margin: 0 auto; }
.builder-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.builder-head h1 { font-size: 26px; font-weight: 650; }
.builder-head p { color: var(--text-2); margin-top: 6px; }
.builder-layout { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 22px; align-items: start; }
/* Grid items default to min-width:auto, so this main column would refuse to
   shrink below its widest content (the 620px reference tables) and overflow
   under the sticky summary aside. min-width:0 lets it fit its track; the wide
   children scroll/wrap inside. overflow-x:clip is a hard guarantee that no
   content can ever paint under the summary panel (inner tables keep their own
   horizontal scroll; the full-screen editor is position:fixed so it escapes). */
.builder-main { min-width: 0; overflow-x: clip; }
.builder-steps { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: var(--bg-input); }
.builder-step { min-width: 0; min-height: 58px; padding: 9px 12px; border-right: 1px solid var(--border); color: var(--text-2); text-align: left; }
.builder-step:last-child { border-right: 0; }
.builder-step:hover { background: var(--bg-hover); }
.builder-step.active { background: var(--text); color: var(--bg-input); }
.builder-step span { display: block; font-size: 11px; }
.builder-step strong { display: block; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }
.builder-error { grid-column: 1 / -1; }
.builder-section { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 20px; margin-bottom: 16px; }
.builder-section h2 { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
.builder-section > p { color: var(--text-2); margin-bottom: 18px; }
.builder-section__label { margin-bottom: 6px; color: var(--text-2); font-size: 12px; font-weight: 600; }
.builder-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.builder-options { display: grid; gap: 10px; }
.builder-pipeline { display: grid; gap: 16px; margin-top: 18px; }
.builder-filter-stage { min-width: 0; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: color-mix(in srgb, var(--bg-input) 72%, transparent); }
.builder-filter-stage h3 { margin: 2px 0 5px; font-size: 16px; font-weight: 650; }
.builder-filter-stage > p { margin-bottom: 13px; color: var(--text-2); font-size: 12px; line-height: 1.45; }
.builder-filter-stage .builder-options { gap: 8px; }
.builder-filter-methods { margin-top: 12px; }
.builder-filter-methods > p { margin-bottom: 13px; color: var(--text-2); font-size: 12px; line-height: 1.45; }
.builder-filter-composition { margin-bottom: 13px; padding: 10px 12px; border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); color: var(--text-2); font-size: 12px; line-height: 1.45; }
.builder-filter-composition strong { color: var(--text); }
.builder-filter-option { overflow: hidden; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-filter-option.selected { border-color: color-mix(in srgb, var(--accent) 62%, var(--border)); }
.builder-filter-option .builder-option { border: 0; border-radius: 0; }
.builder-filter-option details { padding: 0 12px 11px 42px; color: var(--text-2); font-size: 12px; }
.builder-filter-option summary { cursor: pointer; color: var(--text); font-weight: 600; }
.builder-filter-option dl { display: grid; gap: 7px; margin-top: 9px; }
.builder-filter-option dl div { display: grid; grid-template-columns: 68px minmax(0, 1fr); gap: 8px; }
.builder-filter-option dt { color: var(--text); font-weight: 600; }
.builder-filter-option dd { margin: 0; line-height: 1.4; }
.builder-filter-python { margin-top: 10px; }
.builder-filter-python > strong { color: var(--text); font-size: 11px; }
.builder-filter-python pre { overflow-x: auto; margin: 6px 0 0; padding: 9px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-raised); color: var(--text); font-size: 11px; line-height: 1.45; }
.builder-filter-order { display: inline-flex !important; align-items: center; justify-content: center; min-width: 25px; margin-left: 7px; padding: 1px 6px; border-radius: 999px; background: var(--accent); color: white !important; font-size: 10px !important; vertical-align: 1px; }
.builder-filter-custom { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); }
.builder-filter-custom textarea { min-height: 150px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.builder-custom-filter-editor { display: grid; gap: 13px; margin-top: 12px; padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.builder-custom-filter-editor.expanded { position: fixed; inset: 18px; z-index: 350; overflow-y: auto; margin: 0; padding: 20px; box-shadow: 0 24px 80px rgba(0, 0, 0, .6); }
.builder-python-editor-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 7px; }
.builder-python-editor-heading label { margin: 0; }
.builder-python-editor-heading div { display: flex; align-items: center; gap: 10px; color: var(--text-2); font-size: 11px; }
.builder-filter-custom .builder-python-editor { min-height: 420px; resize: vertical; tab-size: 4; white-space: pre; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13px; line-height: 1.55; }
.builder-custom-filter-editor.expanded .builder-python-editor { min-height: 58vh; }
.builder-expression-help { display: block; margin-top: 6px; color: var(--text-2); font-size: 11px; line-height: 1.5; }
.builder-variable-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.builder-expression-status { padding: 10px 12px; border: 1px solid; border-radius: 7px; font-size: 12px; line-height: 1.4; }
.builder-expression-status.valid { border-color: rgba(34, 197, 94, .5); background: rgba(34, 197, 94, .12); color: #15803d; }
.builder-expression-status.error { border-color: rgba(239, 68, 68, .5); background: rgba(239, 68, 68, .1); color: var(--danger); }
.builder-filter-reference { border-top: 1px solid var(--border); padding-top: 11px; }
.builder-filter-reference summary { cursor: pointer; font-size: 12px; font-weight: 650; }
.builder-filter-reference > p { margin-top: 10px; color: var(--text-2); font-size: 12px; }
.builder-filter-table-wrap { overflow-x: auto; margin-top: 10px; }
.builder-filter-table-wrap table { width: 100%; min-width: 620px; border-collapse: collapse; font-size: 11px; }
.builder-filter-table-wrap th, .builder-filter-table-wrap td { padding: 7px 8px; border-top: 1px solid var(--border); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
.builder-filter-table-wrap th { color: var(--text-2); font-weight: 600; }
.builder-option { display: flex; align-items: flex-start; gap: 10px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-option input { margin-top: 3px; accent-color: var(--accent); }
.builder-option strong { display: block; font-weight: 600; margin-bottom: 2px; }
.builder-option span { color: var(--text-2); font-size: 12px; line-height: 1.35; }
.builder-warning { padding: 12px; border: 1px solid rgba(245, 158, 11, .55); border-radius: 8px; background: rgba(245, 158, 11, .14); color: #92400e; margin-top: 12px; }
.builder-preview { position: sticky; top: calc(var(--navbar-h) + 18px); background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 18px; }
.builder-preview h2 { font-size: 18px; font-weight: 600; margin-bottom: 14px; }
.builder-row { display: flex; justify-content: space-between; gap: 12px; border-top: 1px solid var(--border); padding: 11px 0; }
.builder-row:first-of-type { border-top: none; }
.builder-row span { color: var(--text-2); }
.builder-row strong { text-align: right; font-weight: 500; }
.builder-actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 18px; }
.builder-main-nav { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 4px; }
.builder-publish-backdrop { position: fixed; inset: 0; z-index: 300; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(0, 0, 0, .62); }
.builder-publish-dialog { width: min(440px, 100%); padding: 22px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); box-shadow: 0 24px 60px rgba(0, 0, 0, .4); }
.builder-publish-dialog h2 { margin-bottom: 8px; font-size: 20px; font-weight: 650; }
.builder-publish-dialog p { color: var(--text-2); line-height: 1.5; }
.builder-publish-dialog__actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 20px; }
.builder-review { display: grid; gap: 10px; }
.builder-review__row { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--border); }
.builder-review__row:last-child { border-bottom: 0; }
.builder-review__row span { color: var(--text-2); }
.builder-review__row strong { max-width: 62%; text-align: right; font-weight: 600; }
.builder-file { display: grid; gap: 6px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-file strong { font-weight: 600; }
.builder-file span { color: var(--text-2); font-size: 12px; line-height: 1.35; }
.builder-format { grid-column: 1 / -1; padding: 14px 0; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.builder-format__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.builder-format__head strong { display: block; font-weight: 600; }
.builder-format__head span { display: block; margin-top: 3px; color: var(--text-2); font-size: 12px; line-height: 1.4; }
.builder-format__table-wrap { overflow-x: auto; }
.builder-format table { width: 100%; min-width: 620px; border-collapse: collapse; font-size: 12px; }
.builder-format th, .builder-format td { padding: 8px 10px; border-top: 1px solid var(--border); text-align: left; vertical-align: top; }
.builder-format th { color: var(--text-2); font-weight: 500; }
.builder-format code { overflow-wrap: anywhere; }
.builder-import-status { display: block; margin-top: 6px; color: #15803d; font-size: 12px; line-height: 1.4; }
.builder-import-status.error { color: var(--danger); }
.builder-datasets { margin-top: 16px; }
.builder-dataset-state { padding: 12px 0; color: var(--text-2); font-size: 13px; }
.builder-personas { margin-top: 16px; border-top: 1px solid var(--border); }
.builder-persona { padding: 16px 0; border-bottom: 1px solid var(--border); }
.builder-persona__head { display: grid; grid-template-columns: minmax(0, 1fr) 150px; gap: 12px; }
.builder-prompt-action { display: flex; justify-content: flex-end; margin-top: 18px; padding-top: 18px; border-top: 1px solid var(--border); }
.builder-prompt-dialog { width: min(760px, 100%); max-height: calc(100vh - 36px); overflow-y: auto; }
.builder-prompt-fields { display: grid; gap: 14px; margin-top: 18px; }
.builder-prompt-field { padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-prompt-field textarea { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.5; }
.builder-prompt-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
.builder-prompt-state { color: var(--text-2); font-size: 11px; }
.builder-prompt-variables { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.builder-prompt-variable { min-height: 26px; padding: 3px 8px; border-radius: 7px; background: var(--chip); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
.builder-prompt-variable.required { color: var(--link); }
.builder-prompt-help { margin-top: 7px; color: var(--text-2); font-size: 11px; line-height: 1.4; }
.builder-invitation-result { display: grid; gap: 8px; margin-top: 14px; }
.builder-invitation-link { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.builder-invitation-link input { min-width: 0; }
.builder-catalog { display: grid; gap: 12px; margin-top: 16px; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-catalog__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.builder-catalog__item { padding: 13px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.builder-catalog__meta, .builder-catalog__actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.builder-catalog__meta { color: var(--text-2); font-size: 12px; }
.builder-catalog__source { max-height: 320px; overflow: auto; margin-top: 10px; padding: 12px; border-radius: 7px; background: var(--bg-input); white-space: pre-wrap; }
.question-row { display: grid; grid-template-columns: minmax(0, 1fr) 190px 40px; gap: 10px; align-items: center; margin-bottom: 10px; }
@media (max-width: 980px) {
  .builder-layout { grid-template-columns: 1fr; }
  .builder-preview { position: static; }
}
@media (max-width: 680px) {
  .builder-head { align-items: flex-start; flex-direction: column; }
  .builder-steps { display: flex; overflow-x: auto; }
  .builder-step { flex: 0 0 132px; }
  .builder-grid, .question-row { grid-template-columns: 1fr; }
  .builder-persona__head, .builder-invitation-link { grid-template-columns: 1fr; }
  .builder-format__head { flex-direction: column; }
}
`

const BUILDER_STEPS = ['Study', 'Data', 'Recommender', 'Participants', 'Participant flow', 'Review'] as const

const PURPOSE_OPTIONS: Array<{ value: ExperimentPurpose; label: string; hint: string }> = [
  {
    value: 'recommender',
    label: 'Evaluate recommender systems',
    hint: 'Compare one or more recommenders through participant interactions.',
  },
  {
    value: 'training',
    label: 'Collect algorithm training data',
    hint: 'Collect feedback on random or predefined videos without running recommendations.',
  },
]

const TRAINING_SELECTION_OPTIONS: Array<{ value: TrainingVideoSelection; label: string; hint: string }> = [
  {
    value: 'random',
    label: 'Random videos',
    hint: 'Give each participant a stable randomized sample from the selected dataset.',
  },
  {
    value: 'predefined',
    label: 'Predefined videos',
    hint: 'Show the entered videos in the same order to every participant.',
  },
]

const PARTICIPANT_MODE_OPTIONS: Array<{ value: ParticipantMode; label: string; hint: string }> = [
  {
    value: 'openCode',
    label: 'Open enrollment by study code',
    hint: 'Anyone with the published study code can join using their participant account.',
  },
  {
    value: 'emailInvites',
    label: 'Verified email invitations',
    hint: 'Send each recipient a unique link that is verified against their signed-in email address.',
  },
  {
    value: 'synthetic',
    label: 'LLM-driven synthetic personas',
    hint: 'Run the experiment automatically with configurable personas whose decisions are generated by an LLM.',
  },
]

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function parseParticipantEmails(value: string): string[] {
  return Array.from(new Set(
    value
      .split(/[\n,;]+/)
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  ))
}

function defaultPersona(index: number): SyntheticPersona {
  return {
    id: createId(),
    name: `Persona ${index + 1}`,
    description: '',
    runCount: 1,
  }
}

const DATASET_OPTIONS: Array<{ value: DatasetMode; label: string; hint: string }> = [
  { value: 'existing', label: 'Choose existing dataset', hint: 'Start from shared public datasets and seeded videos.' },
  { value: 'videoIds', label: 'Import video IDs', hint: 'Provide YouTube IDs, YouTube URLs, or direct MP4/WebM URLs.' },
  {
    value: 'interactions',
    label: 'Import users, videos, and feedback',
    hint: 'Provide ratings, reactions, watch time, clicks, text responses, impressions, or custom feedback fields.',
  },
]

const FORMAT_OPTIONS: Array<{ value: VideoFormat; label: string; hint: string }> = [
  { value: 'long', label: 'Long videos', hint: 'Classic YouTube watch page with related videos and comments.' },
  { value: 'short', label: 'Short videos', hint: 'Vertical short-form interface for swipe-style experiments.' },
]

const QUESTION_TYPES: Array<{ value: QuestionType; label: string }> = [
  { value: 'text', label: 'Text answer' },
  { value: 'agreement', label: 'Strongly disagree to strongly agree' },
  { value: 'likert', label: 'Likert scale' },
]

function ToggleOption({
  checked,
  title,
  hint,
  onChange,
}: {
  checked: boolean
  title: string
  hint: string
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="builder-option">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span>
        <strong>{title}</strong>
        <span>{hint}</span>
      </span>
    </label>
  )
}

interface PythonMethodDetail {
  id: string
  label: string
  hint: string
  rule: string
  data: string
  tradeoff: string
  python: string
}

function PythonMethodOption({
  method,
  checked,
  order,
  onChange,
}: {
  method: PythonMethodDetail
  checked: boolean
  order: number | null
  onChange: (checked: boolean) => void
}) {
  return (
    <div className={`builder-filter-option${checked ? ' selected' : ''}`}>
      <label className="builder-option">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.currentTarget.checked)} />
        <span>
          <strong>
            {method.label}
            {order !== null && <span className="builder-filter-order">#{order}</span>}
          </strong>
          <span>{method.hint}</span>
        </span>
      </label>
      <details>
        <summary>How it works</summary>
        <dl>
          <div><dt>Rule</dt><dd>{method.rule}</dd></div>
          <div><dt>Uses</dt><dd>{method.data}</dd></div>
          <div><dt>Trade-off</dt><dd>{method.tradeoff}</dd></div>
        </dl>
        <div className="builder-filter-python">
          <strong>Python implementation used by the service</strong>
          <pre><code>{method.python}</code></pre>
        </div>
      </details>
    </div>
  )
}

function CustomPythonMethodEditor({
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
          <label htmlFor={textareaId}>Python implementation</label>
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

function PromptVariableButtons({
  kind,
  textareaId,
  value,
  onChange,
}: {
  kind: SyntheticPromptKind
  textareaId: string
  value: string
  onChange: (value: string) => void
}) {
  const templateErrors = validateSyntheticPromptTemplate(kind, value)

  function insertVariable(name: string) {
    const placeholder = promptPlaceholder(name)
    const textarea = document.getElementById(textareaId) as HTMLTextAreaElement | null
    const start = textarea?.selectionStart ?? value.length
    const end = textarea?.selectionEnd ?? start
    onChange(`${value.slice(0, start)}${placeholder}${value.slice(end)}`)
    window.requestAnimationFrame(() => {
      textarea?.focus()
      textarea?.setSelectionRange(start + placeholder.length, start + placeholder.length)
    })
  }

  return (
    <>
      <div className="builder-prompt-variables" aria-label={`${kind} prompt variables`}>
        {SYNTHETIC_PROMPT_VARIABLES[kind].map((variable) => (
          <button
            key={variable.name}
            type="button"
            className={`builder-prompt-variable${variable.required ? ' required' : ''}`}
            title={variable.description}
            onClick={() => insertVariable(variable.name)}
          >
            {promptPlaceholder(variable.name)}{variable.required ? ' *' : ''}
          </button>
        ))}
      </div>
      <div className="builder-prompt-help">
        Select a variable to insert it at the cursor. Variables marked * are required and are resolved at runtime without recursively interpreting their contents.
      </div>
      {templateErrors.length > 0 && (
        <div className="form-error" style={{ marginTop: 7 }} role="alert">
          {templateErrors.join(' ')}
        </div>
      )}
    </>
  )
}

export default function CreateExperimentPage() {
  const navigate = useNavigate()
  const { id: editingExperimentId = '' } = useParams<{ id: string }>()
  const { user } = useAuth()
  const [experimentId] = useState(() => editingExperimentId || createId())
  const [loadedCode, setLoadedCode] = useState('')
  const [originalCreatedAt, setOriginalCreatedAt] = useState('')
  const [editingLoading, setEditingLoading] = useState(Boolean(editingExperimentId))
  const [name, setName] = useState('Recommender Study')
  const [experimentPurpose, setExperimentPurpose] = useState<ExperimentPurpose>('recommender')
  const [trainingVideoSelection, setTrainingVideoSelection] = useState<TrainingVideoSelection>('random')
  const [trainingVideoIds, setTrainingVideoIds] = useState('')
  const [participantInstructions, setParticipantInstructions] = useState('')
  const [datasetMode, setDatasetMode] = useState<DatasetMode>('existing')
  const [datasetName, setDatasetName] = useState('')
  const [availableDatasets, setAvailableDatasets] = useState<SharedResearchDatasetSummary[]>([])
  const [availableDatasetsLoading, setAvailableDatasetsLoading] = useState(true)
  const [availableDatasetsError, setAvailableDatasetsError] = useState<string | null>(null)
  const [selectedExistingDatasetId, setSelectedExistingDatasetId] = useState('')
  const [selectedExistingDatabase, setSelectedExistingDatabase] = useState<ExperimentDatabase | null>(null)
  const [existingDatasetLoadingId, setExistingDatasetLoadingId] = useState<string | null>(null)
  const existingDatasetRequest = useRef(0)
  const [videoIds, setVideoIds] = useState('')
  const [interactions, setInteractions] = useState('')
  const [metadata, setMetadata] = useState('')
  const [videoFormat, setVideoFormat] = useState<VideoFormat>('long')
  const [userIds, setUserIds] = useState('')
  const [participantMode, setParticipantMode] = useState<ParticipantMode>('openCode')
  const [participantEmailsText, setParticipantEmailsText] = useState('')
  const [openRouterKey, setOpenRouterKey] = useState('')
  const [openRouterModel, setOpenRouterModel] = useState('openai/gpt-4.1-mini')
  const [syntheticPersonas, setSyntheticPersonas] = useState<SyntheticPersona[]>([defaultPersona(0)])
  const [syntheticSystemPrompt, setSyntheticSystemPrompt] = useState(DEFAULT_SYNTHETIC_PROMPTS.system)
  const [syntheticChoicePrompt, setSyntheticChoicePrompt] = useState(DEFAULT_SYNTHETIC_PROMPTS.choice)
  const [syntheticDecisionPrompt, setSyntheticDecisionPrompt] = useState(DEFAULT_SYNTHETIC_PROMPTS.feedback)
  const [syntheticQuestionnairePrompt, setSyntheticQuestionnairePrompt] = useState(DEFAULT_SYNTHETIC_PROMPTS.questionnaire)
  const [customizedPrompts, setCustomizedPrompts] = useState<Record<SyntheticPromptKind, boolean>>({
    system: false,
    choice: false,
    feedback: false,
    questionnaire: false,
  })
  const [algorithms, setAlgorithms] = useState<string[]>(['popularity', 'content-tags', 'python-http'])
  const [publishedAlgorithms, setPublishedAlgorithms] = useState<PublishedAlgorithmDetail[]>([])
  const [algorithmCatalog, setAlgorithmCatalog] = useState<PublishedAlgorithmSummary[]>([])
  const [catalogDetails, setCatalogDetails] = useState<Record<string, PublishedAlgorithmDetail>>({})
  const [catalogExpandedId, setCatalogExpandedId] = useState('')
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [catalogMessage, setCatalogMessage] = useState<string | null>(null)
  const [publishingAlgorithm, setPublishingAlgorithm] = useState(false)
  const [publishAcknowledged, setPublishAcknowledged] = useState(false)
  const [publishFamilyId, setPublishFamilyId] = useState('')
  const [customAlgorithmDescription, setCustomAlgorithmDescription] = useState('')
  const [algorithmAssignmentMode, setAlgorithmAssignmentMode] = useState<AlgorithmAssignmentMode>('roundRobin')
  const [customAlgorithmEnabled, setCustomAlgorithmEnabled] = useState(false)
  const [customAlgorithmName, setCustomAlgorithmName] = useState('')
  const [customAlgorithmCode, setCustomAlgorithmCode] = useState(DEFAULT_ALGORITHM_PYTHON)
  const [preFilteringEnabled, setPreFilteringEnabled] = useState(false)
  const [preFilterMethods, setPreFilterMethods] = useState<PreFilterMethod[]>([])
  const [postFilteringEnabled, setPostFilteringEnabled] = useState(false)
  const [postFilterMethods, setPostFilterMethods] = useState<PostFilterMethod[]>([])
  const [customPreFilterEnabled, setCustomPreFilterEnabled] = useState(false)
  const [customPreFilterName, setCustomPreFilterName] = useState('')
  const [customPreFilterCode, setCustomPreFilterCode] = useState(DEFAULT_PRE_FILTER_PYTHON)
  const [customPostFilterEnabled, setCustomPostFilterEnabled] = useState(false)
  const [customPostFilterName, setCustomPostFilterName] = useState('')
  const [customPostFilterCode, setCustomPostFilterCode] = useState(DEFAULT_POST_FILTER_PYTHON)
  const [warmupEnabled, setWarmupEnabled] = useState(false)
  const [warmupVideoIds, setWarmupVideoIds] = useState('')
  const [warmupMinWatchSeconds, setWarmupMinWatchSeconds] = useState(5)
  const [feedbackTypes, setFeedbackTypes] = useState<FeedbackType[]>(['likeDislike', 'implicit'])
  const [interactionDepth, setInteractionDepth] = useState(20)
  const [recommendationLimit, setRecommendationLimit] = useState(20)
  const [endFormEnabled, setEndFormEnabled] = useState(true)
  const [questions, setQuestions] = useState<FeedbackQuestion[]>([
    { id: createId(), text: 'The recommendations matched my interests.', type: 'agreement' },
  ])
  const [shareData, setShareData] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [csvImportMessage, setCsvImportMessage] = useState<string | null>(null)
  const [interactionImportMessage, setInteractionImportMessage] = useState<string | null>(null)
  const [activeStep, setActiveStep] = useState(0)
  const [saving, setSaving] = useState(false)
  const [invitationDeliveries, setInvitationDeliveries] = useState<ResearchInvitationDelivery[]>([])
  const [publishConfirmationOpen, setPublishConfirmationOpen] = useState(false)
  const [promptEditorOpen, setPromptEditorOpen] = useState(false)
  const publishConfirmButtonRef = useRef<HTMLButtonElement>(null)
  const promptEditorButtonRef = useRef<HTMLButtonElement>(null)

  const generatedCode = useMemo(() => createExperimentCode(name), [name])
  const code = loadedCode || generatedCode
  const interactionValidation = useMemo(
    () => interactions.trim() ? validateInteractionImport(interactions) : null,
    [interactions],
  )
  const selectedExistingDataset = availableDatasets.find(
    (dataset) => dataset.id === selectedExistingDatasetId,
  ) ?? null
  const videoCount = datasetMode === 'existing'
    ? selectedExistingDataset?.videoCount ?? 0
    : datasetMode === 'interactions'
      ? interactionValidation?.valid ? interactionValidation.videoCount : 0
      : countNonEmptyLines(videoIds)
  const userCount = datasetMode === 'interactions' && interactionValidation?.valid
    ? interactionValidation.userCount
    : datasetMode === 'existing' && selectedExistingDataset
      ? selectedExistingDataset.userCount
    : countNonEmptyLines(userIds)
  const warmupVideoCount = warmupEnabled ? countNonEmptyLines(warmupVideoIds) : 0
  const trainingVideoCount = trainingVideoSelection === 'predefined' ? countNonEmptyLines(trainingVideoIds) : 0
  const participantEmails = useMemo(() => parseParticipantEmails(participantEmailsText), [participantEmailsText])
  const syntheticRunCount = syntheticPersonas.reduce((sum, persona) => sum + persona.runCount, 0)
  const syntheticUsers = participantMode === 'synthetic'
  const algorithmCount = algorithms.length + publishedAlgorithms.length + (customAlgorithmEnabled ? 1 : 0)
  const filterMethodCount = (preFilteringEnabled ? preFilterMethods.length + (customPreFilterEnabled ? 1 : 0) : 0)
    + (postFilteringEnabled ? postFilterMethods.length + (customPostFilterEnabled ? 1 : 0) : 0)
  const preFilterCount = preFilteringEnabled ? preFilterMethods.length + (customPreFilterEnabled ? 1 : 0) : 0
  const postFilterCount = postFilteringEnabled ? postFilterMethods.length + (customPostFilterEnabled ? 1 : 0) : 0
  const needsRatings = experimentPurpose === 'recommender' && datasetMode === 'videoIds' && algorithms.includes('item-knn')
  const builderSteps = experimentPurpose === 'training'
    ? ['Study', 'Data', 'Video selection', 'Participants', 'Participant flow', 'Review']
    : BUILDER_STEPS
  const generatedPromptDefaults = useMemo(() => createSyntheticPromptDefaults({
    experimentPurpose,
    videoFormat,
    feedbackTypes,
    endFormEnabled,
    questionCount: questions.filter((question) => question.text.trim()).length,
  }), [endFormEnabled, experimentPurpose, feedbackTypes, questions, videoFormat])

  useEffect(() => {
    if (!customizedPrompts.system) setSyntheticSystemPrompt(generatedPromptDefaults.system)
    if (!customizedPrompts.choice) setSyntheticChoicePrompt(generatedPromptDefaults.choice)
    if (!customizedPrompts.feedback) setSyntheticDecisionPrompt(generatedPromptDefaults.feedback)
    if (!customizedPrompts.questionnaire) setSyntheticQuestionnairePrompt(generatedPromptDefaults.questionnaire)
  }, [customizedPrompts, generatedPromptDefaults])

  useEffect(() => {
    let cancelled = false
    setAvailableDatasetsLoading(true)
    setAvailableDatasetsError(null)
    getSharedResearchDatasets()
      .then((page) => {
        if (!cancelled) setAvailableDatasets(page.items)
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setAvailableDatasetsError(
            loadError instanceof Error ? loadError.message : 'Could not load the available datasets.',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setAvailableDatasetsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!editingExperimentId || !user) {
      setEditingLoading(false)
      return
    }
    let cancelled = false
    setEditingLoading(true)
    setError(null)
    getResearchExperimentDatabase(editingExperimentId)
      .then((payload) => {
        if (cancelled) return
        const experiment = payload.experiment as Partial<ExperimentDraft>
        if (!experiment || experiment.id !== editingExperimentId || typeof experiment.name !== 'string') {
          throw new Error('The saved experiment has an invalid definition.')
        }
        setLoadedCode(experiment.code ?? '')
        setOriginalCreatedAt(experiment.createdAt ?? '')
        setName(experiment.name)
        setExperimentPurpose(experiment.experimentPurpose === 'training' ? 'training' : 'recommender')
        setTrainingVideoSelection(experiment.trainingVideoSelection === 'predefined' ? 'predefined' : 'random')
        setTrainingVideoIds(experiment.trainingVideoIds ?? '')
        setParticipantInstructions(experiment.participantInstructions ?? '')
        setDatasetMode(experiment.datasetMode ?? 'existing')
        setDatasetName(experiment.datasetName ?? '')
        setVideoIds(experiment.videoIds ?? '')
        setInteractions(experiment.interactions ?? '')
        setMetadata(experiment.metadata ?? '')
        setVideoFormat(experiment.videoFormat === 'short' ? 'short' : 'long')
        setUserIds(experiment.userIds ?? '')
        setParticipantMode(experiment.participantMode ?? 'openCode')
        setParticipantEmailsText((experiment.participantEmails ?? []).join('\n'))
        setOpenRouterModel(experiment.openRouterModel || 'openai/gpt-4.1-mini')
        setSyntheticPersonas(experiment.syntheticPersonas?.length ? experiment.syntheticPersonas : [defaultPersona(0)])
        setSyntheticSystemPrompt(experiment.syntheticSystemPrompt || DEFAULT_SYNTHETIC_PROMPTS.system)
        setSyntheticChoicePrompt(experiment.syntheticChoicePrompt || DEFAULT_SYNTHETIC_PROMPTS.choice)
        setSyntheticDecisionPrompt(experiment.syntheticDecisionPrompt || DEFAULT_SYNTHETIC_PROMPTS.feedback)
        setSyntheticQuestionnairePrompt(experiment.syntheticQuestionnairePrompt || DEFAULT_SYNTHETIC_PROMPTS.questionnaire)
        setAlgorithms(experiment.algorithms ?? [])
        setPublishedAlgorithms(experiment.publishedAlgorithms ?? [])
        setAlgorithmAssignmentMode(experiment.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin')
        setCustomAlgorithmEnabled(Boolean(experiment.customAlgorithmName || experiment.customAlgorithmCode))
        setCustomAlgorithmName(experiment.customAlgorithmName ?? '')
        setCustomAlgorithmCode(experiment.customAlgorithmCode || DEFAULT_ALGORITHM_PYTHON)
        setPreFilteringEnabled(Boolean(experiment.preFilterMethods?.length || experiment.customPreFilterName))
        setPreFilterMethods(experiment.preFilterMethods ?? [])
        setCustomPreFilterEnabled(Boolean(experiment.customPreFilterName || experiment.customPreFilterCode))
        setCustomPreFilterName(experiment.customPreFilterName ?? '')
        setCustomPreFilterCode(experiment.customPreFilterCode || DEFAULT_PRE_FILTER_PYTHON)
        setPostFilteringEnabled(Boolean(experiment.postFilterMethods?.length || experiment.customPostFilterName))
        setPostFilterMethods(experiment.postFilterMethods ?? [])
        setCustomPostFilterEnabled(Boolean(experiment.customPostFilterName || experiment.customPostFilterCode))
        setCustomPostFilterName(experiment.customPostFilterName ?? '')
        setCustomPostFilterCode(experiment.customPostFilterCode || DEFAULT_POST_FILTER_PYTHON)
        setWarmupEnabled(Boolean(experiment.warmupVideoIds))
        setWarmupVideoIds(experiment.warmupVideoIds ?? '')
        setWarmupMinWatchSeconds(experiment.warmupMinWatchSeconds ?? 5)
        setFeedbackTypes(experiment.feedbackTypes ?? [])
        setInteractionDepth(experiment.interactionDepth ?? 20)
        setRecommendationLimit(experiment.recommendationLimit ?? 20)
        setEndFormEnabled(Boolean(experiment.endFormEnabled))
        setQuestions(experiment.questions?.length ? experiment.questions : [{ id: createId(), text: '', type: 'text' }])
        setShareData(Boolean(experiment.shareData))
        if (experiment.datasetMode === 'existing' && isExperimentDatabase(payload.database)) {
          setSelectedExistingDatasetId(`saved:${editingExperimentId}`)
          setSelectedExistingDatabase(payload.database)
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : 'Could not load this draft.')
      })
      .finally(() => {
        if (!cancelled) setEditingLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [editingExperimentId, user])

  useEffect(() => {
    let cancelled = false
    setCatalogLoading(true)
    setCatalogError(null)
    getPublishedAlgorithms()
      .then((page) => {
        if (!cancelled) setAlgorithmCatalog(page.items)
      })
      .catch((loadError: unknown) => {
        if (!cancelled) setCatalogError(loadError instanceof Error ? loadError.message : 'Could not load published algorithms.')
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!publishConfirmationOpen) return
    publishConfirmButtonRef.current?.focus()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPublishConfirmationOpen(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [publishConfirmationOpen])

  useEffect(() => {
    if (!promptEditorOpen) return
    promptEditorButtonRef.current?.focus()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPromptEditorOpen(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [promptEditorOpen])

  function chooseDatasetMode(mode: DatasetMode) {
    setDatasetMode(mode)
    if (mode !== 'existing') return
    setDatasetName(selectedExistingDataset?.datasetName || selectedExistingDataset?.name || '')
  }

  async function chooseSharedDataset(dataset: SharedResearchDatasetSummary) {
    const request = ++existingDatasetRequest.current
    setSelectedExistingDatasetId(dataset.id)
    setSelectedExistingDatabase(null)
    setExistingDatasetLoadingId(dataset.id)
    setAvailableDatasetsError(null)
    setDatasetName(dataset.datasetName || dataset.name)
    try {
      const payload = await getSharedResearchDatasetDatabase(dataset.id)
      if (!isExperimentDatabase(payload.database)) throw new Error('The selected dataset has an invalid database.')
      if (request === existingDatasetRequest.current) setSelectedExistingDatabase(payload.database)
    } catch (loadError) {
      if (request === existingDatasetRequest.current) {
        setAvailableDatasetsError(
          loadError instanceof Error ? loadError.message : 'Could not load the selected dataset.',
        )
      }
    } finally {
      if (request === existingDatasetRequest.current) setExistingDatasetLoadingId(null)
    }
  }

  async function inspectPublishedAlgorithm(summary: PublishedAlgorithmSummary): Promise<PublishedAlgorithmDetail | null> {
    const cached = catalogDetails[summary.id]
    if (cached?.version === summary.version) return cached
    setCatalogError(null)
    try {
      const detail = await getPublishedAlgorithm(summary.id, summary.version)
      setCatalogDetails((current) => ({ ...current, [summary.id]: detail }))
      return detail
    } catch (loadError) {
      setCatalogError(loadError instanceof Error ? loadError.message : 'Could not load this algorithm.')
      return null
    }
  }

  async function togglePublishedAlgorithm(summary: PublishedAlgorithmSummary, checked: boolean) {
    if (!checked) {
      setPublishedAlgorithms((current) => current.filter((algorithm) => algorithm.id !== summary.id))
      return
    }
    const detail = await inspectPublishedAlgorithm(summary)
    if (!detail) return
    setPublishedAlgorithms((current) => [
      ...current.filter((algorithm) => algorithm.id !== detail.id),
      detail,
    ])
  }

  async function publishCustomAlgorithmVersion() {
    setCatalogError(null)
    setCatalogMessage(null)
    if (!publishAcknowledged) {
      setCatalogError('Confirm that the source will become public before publishing.')
      return
    }
    const structureError = validatePythonMethodStructure('algorithm', customAlgorithmCode)
    if (!customAlgorithmEnabled || !customAlgorithmName.trim() || structureError) {
      setCatalogError(structureError || 'Enable the researcher-defined algorithm and provide a name first.')
      return
    }
    if (!customAlgorithmDescription.trim()) {
      setCatalogError('Add a short public description before publishing.')
      return
    }
    setPublishingAlgorithm(true)
    try {
      const validation = await validateResearchPythonFilter({
        stage: 'algorithm',
        source: customAlgorithmCode,
        samples: sampleAlgorithmRows().map((sample, index) => ({
          id: String(index),
          candidate: sample.candidate,
          context: sample.context,
        })) as ResearchPythonFilterSample[],
      })
      if (!validation.valid) throw new Error(validation.error || 'The Python implementation did not pass validation.')
      const published = await publishResearchAlgorithm({
        id: publishFamilyId || undefined,
        name: customAlgorithmName.trim(),
        description: customAlgorithmDescription.trim(),
        source: customAlgorithmCode,
      })
      setCatalogDetails((current) => ({ ...current, [published.id]: published }))
      setAlgorithmCatalog((current) => [published, ...current.filter((algorithm) => algorithm.id !== published.id)])
      setPublishedAlgorithms((current) => [
        ...current.filter((algorithm) => algorithm.id !== published.id),
        published,
      ])
      setPublishFamilyId(published.id)
      setPublishAcknowledged(false)
      setCatalogMessage(
        `Published ${published.name} v${published.version}. Its source is now publicly inspectable and reusable; experiments keep this immutable snapshot even if the catalog entry is later unpublished.`,
      )
    } catch (publishError) {
      setCatalogError(publishError instanceof Error ? publishError.message : 'Could not publish this algorithm.')
    } finally {
      setPublishingAlgorithm(false)
    }
  }

  async function prepareNewPublishedVersion(summary: PublishedAlgorithmSummary) {
    const detail = await inspectPublishedAlgorithm(summary)
    if (!detail) return
    setCustomAlgorithmEnabled(true)
    setCustomAlgorithmName(detail.name)
    setCustomAlgorithmDescription(detail.description)
    setCustomAlgorithmCode(detail.source)
    setPublishFamilyId(detail.id)
    setCatalogMessage(`Editing a new version of ${detail.name}. Existing experiments will continue using v${detail.version}.`)
  }

  async function unpublishAlgorithm(summary: PublishedAlgorithmSummary) {
    const confirmed = window.confirm(
      `Unpublish “${summary.name}” from the catalog? Existing experiments keep their immutable snapshots and remain runnable.`,
    )
    if (!confirmed) return
    setCatalogError(null)
    try {
      await unpublishResearchAlgorithm(summary.id)
      const page = await getPublishedAlgorithms()
      setAlgorithmCatalog(page.items)
      setCatalogExpandedId('')
      setCatalogMessage(`${summary.name} was removed from the catalog. Existing experiment snapshots remain runnable.`)
    } catch (removeError) {
      setCatalogError(removeError instanceof Error ? removeError.message : 'Could not unpublish this algorithm.')
    }
  }

  function toggleAlgorithm(id: string, checked: boolean) {
    setAlgorithms((current) => (checked ? Array.from(new Set([...current, id])) : current.filter((item) => item !== id)))
  }

  function togglePreFilter(id: PreFilterMethod, checked: boolean) {
    setPreFilterMethods((current) => {
      const selected = new Set(checked ? [...current, id] : current.filter((item) => item !== id))
      return PRE_FILTER_METHODS.map((method) => method.id).filter((method) => selected.has(method))
    })
  }

  function togglePostFilter(id: PostFilterMethod, checked: boolean) {
    setPostFilterMethods((current) => {
      const selected = new Set(checked ? [...current, id] : current.filter((item) => item !== id))
      return POST_FILTER_METHODS.map((method) => method.id).filter((method) => selected.has(method))
    })
  }

  function toggleFeedback(id: FeedbackType, checked: boolean) {
    setFeedbackTypes((current) => (checked ? Array.from(new Set([...current, id])) : current.filter((item) => item !== id)))
  }

  function chooseParticipantMode(mode: ParticipantMode) {
    setParticipantMode(mode)
    setInvitationDeliveries([])
    if (mode !== 'openCode') setAlgorithmAssignmentMode('roundRobin')
  }

  function setSyntheticPersonaCount(count: number) {
    const nextCount = Math.max(1, Math.min(50, Math.round(count) || 1))
    setSyntheticPersonas((current) => (
      nextCount <= current.length
        ? current.slice(0, nextCount)
        : [
            ...current,
            ...Array.from({ length: nextCount - current.length }, (_, index) => defaultPersona(current.length + index)),
          ]
    ))
  }

  function updateSyntheticPersona(id: string, patch: Partial<SyntheticPersona>) {
    setSyntheticPersonas((current) => current.map((persona) => (
      persona.id === id ? { ...persona, ...patch } : persona
    )))
  }

  function updateSyntheticPrompt(kind: SyntheticPromptKind, value: string) {
    if (kind === 'system') setSyntheticSystemPrompt(value)
    else if (kind === 'choice') setSyntheticChoicePrompt(value)
    else if (kind === 'feedback') setSyntheticDecisionPrompt(value)
    else setSyntheticQuestionnairePrompt(value)
    setCustomizedPrompts((current) => ({ ...current, [kind]: true }))
  }

  function resetSyntheticPrompts() {
    setSyntheticSystemPrompt(generatedPromptDefaults.system)
    setSyntheticChoicePrompt(generatedPromptDefaults.choice)
    setSyntheticDecisionPrompt(generatedPromptDefaults.feedback)
    setSyntheticQuestionnairePrompt(generatedPromptDefaults.questionnaire)
    setCustomizedPrompts({ system: false, choice: false, feedback: false, questionnaire: false })
  }

  function updateQuestion(id: string, patch: Partial<FeedbackQuestion>) {
    setQuestions((current) => current.map((question) => (question.id === id ? { ...question, ...patch } : question)))
  }

  function removeQuestion(id: string) {
    setQuestions((current) => current.filter((question) => question.id !== id))
  }

  async function loadVideoCsv(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    setError(null)
    setCsvImportMessage(null)
    try {
      const text = await file.text()
      const lines = csvToVideoLines(text)
      if (lines.length === 0) {
        setError('The CSV did not contain any video IDs. Use a video_id, youtube_id, url, or id column.')
        return
      }
      if (datasetMode !== 'interactions') setDatasetMode('videoIds')
      setDatasetName(file.name.replace(/\.[^.]+$/, '') || datasetName)
      setVideoIds(lines.join('\n'))
      setMetadata((current) => current || `Imported CSV: ${file.name}\n\n${text}`)
      setCsvImportMessage(`Loaded ${lines.length} video${lines.length === 1 ? '' : 's'} from ${file.name}.`)
    } catch {
      setError('Could not read the CSV file.')
    }
  }

  async function loadInteractionCsv(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    setError(null)
    setInteractionImportMessage(null)
    try {
      const text = await file.text()
      const validation = validateInteractionImport(text)
      if (!validation.valid) {
        setError(validation.errors.slice(0, 3).join(' '))
        return
      }

      setDatasetMode('interactions')
      setDatasetName(file.name.replace(/\.[^.]+$/, '') || datasetName)
      setInteractions(text)
      setInteractionImportMessage(
        `Loaded ${validation.rowCount} interaction${validation.rowCount === 1 ? '' : 's'} from ${file.name}.`,
      )
    } catch {
      setError('Could not read the feedback CSV file.')
    }
  }

  function buildExperimentDraft(status: 'draft' | 'published'): ExperimentDraft {
    const now = new Date().toISOString()
    return {
      id: experimentId,
      researcherId: user?.id,
      code,
      name: name.trim(),
      status,
      experimentPurpose,
      trainingVideoSelection,
      trainingVideoIds: experimentPurpose === 'training' && trainingVideoSelection === 'predefined' ? trainingVideoIds.trim() : '',
      participantInstructions: participantInstructions.trim(),
      datasetMode,
      datasetName,
      videoIds,
      interactions,
      metadata,
      videoFormat,
      userIds: participantMode === 'openCode' ? userIds : '',
      participantMode,
      participantEmails: participantMode === 'emailInvites' ? participantEmails : [],
      syntheticUsers,
      openRouterModel,
      syntheticPersonas: participantMode === 'synthetic'
        ? syntheticPersonas.map((persona) => ({ ...persona, name: persona.name.trim(), description: persona.description.trim() }))
        : [],
      syntheticSystemPrompt: syntheticSystemPrompt.trim(),
      syntheticChoicePrompt: syntheticChoicePrompt.trim(),
      syntheticDecisionPrompt: syntheticDecisionPrompt.trim(),
      syntheticQuestionnairePrompt: syntheticQuestionnairePrompt.trim(),
      syntheticPromptVersion: 2,
      syntheticRunStatus: 'idle',
      syntheticRunCompleted: 0,
      syntheticRunTotal: participantMode === 'synthetic' ? syntheticRunCount : 0,
      syntheticRunError: '',
      algorithms: experimentPurpose === 'training' ? ['data-collection'] : algorithms,
      publishedAlgorithms: experimentPurpose === 'recommender' ? publishedAlgorithms : [],
      algorithmAssignmentMode,
      customAlgorithmName: experimentPurpose === 'recommender' && customAlgorithmEnabled ? customAlgorithmName.trim() : '',
      customAlgorithmCode: experimentPurpose === 'recommender' && customAlgorithmEnabled ? customAlgorithmCode : '',
      preFilterMethods: experimentPurpose === 'recommender' && preFilteringEnabled ? preFilterMethods : [],
      postFilterMethods: experimentPurpose === 'recommender' && postFilteringEnabled ? postFilterMethods : [],
      customPreFilterName: experimentPurpose === 'recommender' && preFilteringEnabled && customPreFilterEnabled ? customPreFilterName.trim() : '',
      customPreFilterCode: experimentPurpose === 'recommender' && preFilteringEnabled && customPreFilterEnabled ? customPreFilterCode : '',
      customPostFilterName: experimentPurpose === 'recommender' && postFilteringEnabled && customPostFilterEnabled ? customPostFilterName.trim() : '',
      customPostFilterCode: experimentPurpose === 'recommender' && postFilteringEnabled && customPostFilterEnabled ? customPostFilterCode : '',
      shareAlgorithm: false,
      trainBeforeStart: false,
      warmupInteractions: 0,
      warmupVideoIds: experimentPurpose === 'recommender' && warmupEnabled ? warmupVideoIds.trim() : '',
      warmupMinWatchSeconds: Math.min(3600, Math.max(1, warmupMinWatchSeconds || 5)),
      feedbackTypes,
      interactionDepth,
      recommendationLimit,
      endFormEnabled,
      questions: endFormEnabled ? questions.filter((question) => question.text.trim()) : [],
      shareData,
      participantCount: 0,
      createdAt: originalCreatedAt || now,
      updatedAt: now,
    }
  }

  async function saveExperiment(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    setError(null)
    setInvitationDeliveries([])
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    const publishNow = submitter?.value === 'publish'
    if (publishNow) setPublishConfirmationOpen(false)
    const cleanName = name.trim()
    if (!cleanName) {
      setError('Experiment name is required.')
      setActiveStep(0)
      return
    }
    if (!publishNow) {
      if (!user) {
        setError('You need to be signed in as a researcher to save this draft.')
        return
      }
      setSaving(true)
      try {
        await upsertExperiment(
          buildExperimentDraft('draft'),
          user.id,
          datasetMode === 'existing' ? selectedExistingDatabase ?? undefined : undefined,
        )
        navigate('/researcher')
      } catch (saveError) {
        setError(saveError instanceof Error ? saveError.message : 'The draft could not be saved.')
      } finally {
        setSaving(false)
      }
      return
    }
    if (experimentPurpose === 'recommender' && algorithmCount === 0) {
      setError('Choose at least one baseline or define a custom algorithm.')
      setActiveStep(2)
      return
    }
    if (
      experimentPurpose === 'recommender'
      && customAlgorithmEnabled
      && (!customAlgorithmName.trim() || !customAlgorithmCode.trim())
    ) {
      setError('Give the researcher-defined algorithm a name and Python implementation, or disable it.')
      setActiveStep(2)
      return
    }
    if (
      experimentPurpose === 'recommender'
      && algorithmAssignmentMode === 'manual'
      && algorithmCount > 1
      && participantMode === 'openCode'
    ) {
      const validation = validateManualAlgorithmAssignments(userIds, [
        ...algorithms,
        ...publishedAlgorithms.map((algorithm) => publishedAlgorithmArmId(algorithm.id)),
        ...(customAlgorithmEnabled && customAlgorithmName.trim() ? [customAlgorithmName.trim()] : []),
      ])
      if (!validation.valid) {
        setError(validation.errors.slice(0, 3).join(' '))
        setActiveStep(3)
        return
      }
    }
    if (experimentPurpose === 'recommender' && customAlgorithmEnabled) {
      const cleanAlgorithmName = customAlgorithmName.trim()
      if (cleanAlgorithmName.length > 160) {
        setError('The researcher-defined algorithm name must contain at most 160 characters.')
        setActiveStep(2)
        return
      }
      if (BASELINE_ALGORITHMS.some((algorithm) => algorithm.id.toLowerCase() === cleanAlgorithmName.toLowerCase())) {
        setError('Choose a researcher-defined algorithm name that does not match a built-in algorithm ID.')
        setActiveStep(2)
        return
      }
      const pythonError = validatePythonMethodStructure('algorithm', customAlgorithmCode)
      if (pythonError) {
        setError(`Researcher-defined algorithm: ${pythonError}`)
        setActiveStep(2)
        return
      }
    }
    if (
      experimentPurpose === 'recommender'
      && preFilteringEnabled
      && customPreFilterEnabled
      && (!customPreFilterName.trim() || !customPreFilterCode.trim())
    ) {
      setError('Give the custom pre-filter a name and implementation, or disable it.')
      setActiveStep(2)
      return
    }
    if (experimentPurpose === 'recommender' && preFilteringEnabled && customPreFilterEnabled) {
      const pythonError = validatePythonMethodStructure('pre', customPreFilterCode)
      if (pythonError) {
        setError(`Custom pre-filter: ${pythonError}`)
        setActiveStep(2)
        return
      }
    }
    if (
      experimentPurpose === 'recommender'
      && postFilteringEnabled
      && customPostFilterEnabled
      && (!customPostFilterName.trim() || !customPostFilterCode.trim())
    ) {
      setError('Give the custom post-filter a name and implementation, or disable it.')
      setActiveStep(2)
      return
    }
    if (experimentPurpose === 'recommender' && postFilteringEnabled && customPostFilterEnabled) {
      const pythonError = validatePythonMethodStructure('post', customPostFilterCode)
      if (pythonError) {
        setError(`Custom post-filter: ${pythonError}`)
        setActiveStep(2)
        return
      }
    }
    if (
      experimentPurpose === 'recommender'
      && algorithmAssignmentMode === 'manual'
      && algorithmCount > 1
      && participantMode === 'openCode'
      && countNonEmptyLines(userIds) === 0
    ) {
      setError('Manual recommender assignment needs participant IDs with an algorithm_id column, or use round-robin assignment.')
      setActiveStep(3)
      return
    }
    if (feedbackTypes.length === 0) {
      setError('Choose at least one feedback signal.')
      setActiveStep(4)
      return
    }
    if (!Number.isInteger(interactionDepth) || interactionDepth < 1 || interactionDepth > 500) {
      setError('Videos per participant must be between 1 and 500.')
      setActiveStep(4)
      return
    }
    if (!Number.isInteger(recommendationLimit) || recommendationLimit < 1 || recommendationLimit > 500) {
      setError('Recommendations shown must be between 1 and 500.')
      setActiveStep(4)
      return
    }
    if (syntheticUsers && !openRouterModel.trim()) {
      setError('Choose a model for synthetic users.')
      setActiveStep(3)
      return
    }
    if (participantMode === 'emailInvites') {
      const enteredEmails = participantEmailsText
        .split(/[\n,;]+/)
        .map((email) => email.trim())
        .filter(Boolean)
      if (participantEmails.length === 0) {
        setError('Add at least one participant email address.')
        setActiveStep(3)
        return
      }
      if (enteredEmails.some((email) => !EMAIL_RE.test(email))) {
        setError('Every participant email address must be valid.')
        setActiveStep(3)
        return
      }
      if (participantEmails.length > 5_000) {
        setError('Email invitation studies support at most 5,000 recipients.')
        setActiveStep(3)
        return
      }
    }
    if (participantMode === 'synthetic') {
      if (
        syntheticPersonas.some((persona) => !persona.name.trim() || !persona.description.trim())
      ) {
        setError('Give every synthetic persona a name and description.')
        setActiveStep(3)
        return
      }
      if (
        syntheticPersonas.some((persona) => !Number.isInteger(persona.runCount) || persona.runCount < 1 || persona.runCount > 100)
      ) {
        setError('Each persona must run the experiment between 1 and 100 times.')
        setActiveStep(3)
        return
      }
      if (syntheticRunCount > 500) {
        setError('Synthetic studies support at most 500 total persona runs.')
        setActiveStep(3)
        return
      }
      const promptErrors = [
        ...validateSyntheticPromptTemplate('system', syntheticSystemPrompt),
        ...(experimentPurpose === 'recommender'
          ? validateSyntheticPromptTemplate('choice', syntheticChoicePrompt)
          : []),
        ...validateSyntheticPromptTemplate('feedback', syntheticDecisionPrompt),
        ...(endFormEnabled && questions.some((question) => question.text.trim())
          ? validateSyntheticPromptTemplate('questionnaire', syntheticQuestionnairePrompt)
          : []),
      ]
      if (promptErrors.length > 0) {
        setError(promptErrors.slice(0, 3).join(' '))
        setActiveStep(3)
        setPromptEditorOpen(true)
        return
      }
    }
    if (participantMode !== 'openCode' && algorithmAssignmentMode === 'manual') {
      setError('Email and synthetic participants use automatic round-robin algorithm assignment.')
      setActiveStep(3)
      return
    }
    if (
      datasetMode === 'existing'
      && !selectedExistingDatasetId
    ) {
      setError('Choose one of the available datasets.')
      setActiveStep(1)
      return
    }
    if (
      datasetMode === 'existing'
      && !selectedExistingDatabase
    ) {
      setError('Wait for the selected dataset to finish loading, or choose another available dataset.')
      setActiveStep(1)
      return
    }
    if (
      datasetMode === 'videoIds'
      && countNonEmptyLines(videoIds) === 0
      && !(experimentPurpose === 'training' && trainingVideoSelection === 'predefined')
    ) {
      setError('Provide at least one video ID or load a video CSV file.')
      setActiveStep(1)
      return
    }
    if (datasetMode === 'interactions' && !interactions.trim()) {
      setError('Paste user-item feedback rows or load a feedback CSV file.')
      setActiveStep(1)
      return
    }
    if (datasetMode === 'interactions') {
      const validation = validateInteractionImport(interactions)
      if (!validation.valid) {
        setError(validation.errors.slice(0, 3).join(' '))
        setActiveStep(1)
        return
      }
    }
    if (
      experimentPurpose === 'training'
      && trainingVideoSelection === 'predefined'
      && trainingVideoCount === 0
    ) {
      setError('Add at least one predefined video ID or choose random video selection.')
      setActiveStep(2)
      return
    }
    if (
      experimentPurpose === 'training'
      && trainingVideoSelection === 'predefined'
      && trainingVideoCount > 500
    ) {
      setError('Training studies support at most 500 predefined videos.')
      setActiveStep(2)
      return
    }
    if (
      experimentPurpose === 'training'
      && trainingVideoSelection === 'predefined'
      && datasetMode !== 'existing'
      && parseExternalVideoIds(trainingVideoIds).some((video) => video.source === 'unsupported')
    ) {
      setError('Every predefined entry must be a valid YouTube ID, YouTube URL, or direct video URL.')
      setActiveStep(2)
      return
    }
    if (experimentPurpose === 'recommender' && warmupEnabled && warmupVideoCount === 0) {
      setError('Add at least one warmup video ID or disable the warmup phase.')
      setActiveStep(4)
      return
    }
    if (experimentPurpose === 'recommender' && warmupVideoCount > 50) {
      setError('The warmup phase supports at most 50 videos.')
      setActiveStep(4)
      return
    }
    if (
      experimentPurpose === 'recommender'
      && warmupEnabled
      && (!Number.isInteger(warmupMinWatchSeconds) || warmupMinWatchSeconds < 1 || warmupMinWatchSeconds > 3600)
    ) {
      setError('Warmup watch time must be between 1 and 3600 seconds.')
      setActiveStep(4)
      return
    }
    if (
      experimentPurpose === 'recommender'
      && warmupEnabled
      && datasetMode !== 'existing'
      && parseExternalVideoIds(warmupVideoIds).some((video) => video.source === 'unsupported')
    ) {
      setError('Every warmup entry must be a valid YouTube ID, YouTube URL, or direct video URL.')
      setActiveStep(4)
      return
    }

    const experiment = buildExperimentDraft('published')
    if (!user) {
      setError('You need to be signed in as a researcher to save this experiment.')
      return
    }
    setSaving(true)
    try {
      await upsertExperiment(
        experiment,
        user.id,
        datasetMode === 'existing' ? selectedExistingDatabase ?? undefined : undefined,
      )
      if (publishNow && participantMode === 'emailInvites') {
        const delivery = await sendResearchExperimentInvitations(experiment.id, window.location.origin)
        const unsent = delivery.invitations.filter((invitation) => invitation.status !== 'sent')
        if (unsent.length > 0) {
          setInvitationDeliveries(delivery.invitations)
          setActiveStep(3)
          setError(
            delivery.deliveryConfigured
              ? `${unsent.length} invitation email${unsent.length === 1 ? '' : 's'} could not be sent. Copy the unique links below or publish again to retry.`
              : 'The study was published, but server email delivery is not configured. Set RESEND_API_KEY and EMAIL_FROM, or use the generated links below.',
          )
          return
        }
      }
      if (publishNow && participantMode === 'synthetic') {
        await startResearchSyntheticRuns(experiment.id, openRouterKey.trim())
      }
      localStorage.setItem('yeh.lastOpenRouterKeyPresent', openRouterKey ? 'true' : 'false')
      navigate('/researcher')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The experiment could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  if (editingLoading) return <div className="page-fallback" role="status">Loading experiment setup…</div>

  return (
    <div className="builder-page">
      <style>{PAGE_CSS}</style>
      <div className="builder-head">
        <div>
          <h1>{editingExperimentId ? 'Edit experiment' : 'Create experiment'}</h1>
          <p>Configure the dataset, recommender algorithms, participant flow, and recorded feedback.</p>
        </div>
        <Link to="/researcher" className="btn">Back to dashboard</Link>
      </div>

      <form className="builder-layout" onSubmit={saveExperiment}>
        <nav className="builder-steps" aria-label="Experiment setup steps">
          {builderSteps.map((step, index) => (
            <button
              key={step}
              type="button"
              className={activeStep === index ? 'builder-step active' : 'builder-step'}
              aria-current={activeStep === index ? 'step' : undefined}
              onClick={() => setActiveStep(index)}
            >
              <span>Step {index + 1}</span>
              <strong>{step}</strong>
            </button>
          ))}
        </nav>
        {error && <div className="form-error builder-error" role="alert">{error}</div>}
        <div className="builder-main">
          {activeStep === 0 && (
          <section className="builder-section">
            <div className="builder-section__label">Step 1 of 6</div>
            <h2>Study setup</h2>
            <p>Name the study and choose the video interface participants will use.</p>
            <div className="builder-grid">
              <div className="field">
                <label htmlFor="experiment-name">Experiment name</label>
                <input id="experiment-name" className="input" value={name} onChange={(e) => setName(e.currentTarget.value)} />
              </div>
              <div className="field">
                <label htmlFor="experiment-code">Participant code</label>
                <input id="experiment-code" className="input" value={code} readOnly />
              </div>
            </div>
            <div className="builder-section__label" style={{ marginTop: 16 }}>Study purpose</div>
            <div className="builder-options">
              {PURPOSE_OPTIONS.map((option) => (
                <label className="builder-option" key={option.value}>
                  <input
                    type="radio"
                    name="experiment-purpose"
                    checked={experimentPurpose === option.value}
                    onChange={() => setExperimentPurpose(option.value)}
                  />
                  <span>
                    <strong>{option.label}</strong>
                    <span>{option.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="builder-section__label" style={{ marginTop: 16 }}>Video interface</div>
            <div className="builder-options">
              {FORMAT_OPTIONS.map((option) => (
                <label className="builder-option" key={option.value}>
                  <input
                    type="radio"
                    name="format"
                    checked={videoFormat === option.value}
                    onChange={() => setVideoFormat(option.value)}
                  />
                  <span>
                    <strong>{option.label}</strong>
                    <span>{option.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="field" style={{ marginTop: 16 }}>
              <label htmlFor="participant-instructions">Participant instructions (optional)</label>
              <textarea
                id="participant-instructions"
                className="input"
                maxLength={10000}
                value={participantInstructions}
                onChange={(event) => setParticipantInstructions(event.currentTarget.value)}
                placeholder="Add consent reminders, study-specific tasks, or other instructions shown before the first video."
              />
            </div>
          </section>
          )}

          {activeStep === 1 && (
          <>
          <section className="builder-section">
            <div className="builder-section__label">Step 2 of 6</div>
            <h2>Dataset</h2>
            <p>Use a shared dataset, provide external video IDs, or import user-item feedback in any supported format.</p>
            <div className="builder-options">
              {DATASET_OPTIONS.map((option) => (
                <label className="builder-option" key={option.value}>
                  <input
                    type="radio"
                    name="dataset"
                    checked={datasetMode === option.value}
                    onChange={() => chooseDatasetMode(option.value)}
                  />
                  <span>
                    <strong>{option.label}</strong>
                    <span>{option.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            {datasetMode === 'existing' ? (
              <div className="builder-datasets">
                <div className="field">
                  <label htmlFor="available-dataset">Available datasets</label>
                  <select
                    id="available-dataset"
                    className="input"
                    value={selectedExistingDatasetId}
                    disabled={availableDatasetsLoading || availableDatasets.length === 0}
                    onChange={(event) => {
                      const dataset = availableDatasets.find((item) => item.id === event.currentTarget.value)
                      if (dataset) void chooseSharedDataset(dataset)
                    }}
                  >
                    <option value="" disabled>
                      {availableDatasetsLoading ? 'Loading available datasets...' : 'Choose an available dataset'}
                    </option>
                    {availableDatasets.map((dataset) => (
                      <option key={dataset.id} value={dataset.id}>
                        {dataset.datasetName || dataset.name} ({dataset.videoCount} videos, {dataset.userCount} users, {dataset.interactionCount} interactions)
                      </option>
                    ))}
                  </select>
                </div>
                {!availableDatasetsLoading && availableDatasets.length === 0 && !availableDatasetsError && (
                  <div className="builder-dataset-state">No shared datasets are available yet.</div>
                )}
                {existingDatasetLoadingId && (
                  <div className="builder-dataset-state" role="status">Loading the selected dataset...</div>
                )}
                {availableDatasetsError && (
                  <div className="form-error" role="alert" style={{ marginTop: 10 }}>
                    {availableDatasetsError}
                  </div>
                )}
              </div>
            ) : (
              <div className="field" style={{ marginTop: 16 }}>
                <label htmlFor="dataset-name">Dataset name</label>
                <input id="dataset-name" className="input" value={datasetName} onChange={(e) => setDatasetName(e.currentTarget.value)} />
              </div>
            )}
            {datasetMode !== 'existing' && (
              <div className="builder-grid">
                <div className="field">
                  <label htmlFor="video-ids">
                    {datasetMode === 'interactions'
                      ? 'Optional video details'
                      : experimentPurpose === 'training' && trainingVideoSelection === 'predefined'
                        ? 'Additional video IDs (optional)'
                        : 'Video IDs'}
                  </label>
                  <textarea id="video-ids" className="input" value={videoIds} onChange={(e) => setVideoIds(e.currentTarget.value)} placeholder="dQw4w9WgXcQ | Optional title" />
                </div>
                <label className="builder-file" htmlFor="video-csv">
                  <strong>{datasetMode === 'interactions' ? 'Add video details from CSV' : 'Load video CSV'}</strong>
                  <span>
                    Accepted columns: video_id, youtube_id, url or id. Optional column: title.
                    {datasetMode === 'interactions' ? ' Video IDs are otherwise read from the feedback rows.' : ''}
                  </span>
                  <input id="video-csv" className="input" type="file" accept=".csv,text/csv" onChange={(e) => void loadVideoCsv(e)} />
                  {csvImportMessage && <span>{csvImportMessage}</span>}
                </label>
                {datasetMode === 'interactions' && (
                  <>
                    <div className="builder-format">
                      <div className="builder-format__head">
                        <div>
                          <strong>Required interaction CSV format</strong>
                          <span>
                            The header and every data row are validated before import. The system creates
                            experiment and source values automatically.
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => downloadText(
                            'interaction-import-template.csv',
                            INTERACTION_IMPORT_TEMPLATE,
                            'text/csv;charset=utf-8',
                          )}
                        >
                          Download template
                        </button>
                      </div>
                      <div className="builder-format__table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Columns</th>
                              <th>Requirement</th>
                              <th>Values</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr>
                              <td><code>user_id, video_id, event_type</code></td>
                              <td>Required</td>
                              <td>Participant ID, video ID or URL, and an event such as rating, like, watch_time, click, or a custom type.</td>
                            </tr>
                            <tr>
                              <td><code>rating, liked, watch_time_ms, clicked, feedback_value, text_feedback</code></td>
                              <td>Optional feedback</td>
                              <td>Fill the columns relevant to each row and leave the others empty.</td>
                            </tr>
                            <tr>
                              <td><code>interaction_id, created_at, algorithm_id, rank</code></td>
                              <td>Optional context</td>
                              <td>Interaction IDs are generated when omitted.</td>
                            </tr>
                            <tr>
                              <td>Any additional named columns</td>
                              <td>Optional custom data</td>
                              <td>Stored in the interaction metadata JSON.</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>
                    <div className="field">
                      <label htmlFor="interactions">User-item feedback rows</label>
                      <textarea
                        id="interactions"
                        className="input"
                        value={interactions}
                        onChange={(e) => {
                          setInteractions(e.currentTarget.value)
                          setInteractionImportMessage(null)
                        }}
                        placeholder={`user_id,video_id,event_type,rating,liked,watch_time_ms,feedback_value\nP001,dQw4w9WgXcQ,rating,4,,,\nP002,dQw4w9WgXcQ,click,,,,true`}
                      />
                      {interactionValidation && (
                        <span
                          className={interactionValidation.valid ? 'builder-import-status' : 'builder-import-status error'}
                          role="status"
                        >
                          {interactionValidation.valid
                            ? `${interactionValidation.rowCount} interactions, ${interactionValidation.userCount} users, and ${interactionValidation.videoCount} videos ready to import.`
                            : interactionValidation.errors.slice(0, 2).join(' ')}
                        </span>
                      )}
                    </div>
                    <label className="builder-file" htmlFor="feedback-csv">
                      <strong>Load feedback CSV</strong>
                      <span>
                        Start from the template above. Files with missing required columns or incomplete
                        rows are rejected before they can change the experiment database.
                      </span>
                      <input
                        id="feedback-csv"
                        className="input"
                        type="file"
                        accept=".csv,text/csv"
                        onChange={(e) => void loadInteractionCsv(e)}
                      />
                      {interactionImportMessage && <span>{interactionImportMessage}</span>}
                    </label>
                  </>
                )}
              </div>
            )}
            <div className="field">
              <label htmlFor="metadata">Additional video metadata</label>
              <textarea id="metadata" className="input" value={metadata} onChange={(e) => setMetadata(e.currentTarget.value)} placeholder="JSON, CSV columns, tags, creator labels, duration, topic, language" />
            </div>
            {needsRatings && (
              <div className="builder-warning">
                Item-item collaborative filtering needs historical user-item feedback. Import feedback data or use another recommender.
              </div>
            )}
          </section>

          </>
          )}

          {activeStep === 2 && experimentPurpose === 'recommender' && (
          <section className="builder-section">
            <div className="builder-section__label">Step 3 of 6</div>
            <h2>Recommendation pipeline</h2>
            <p>Configure the stages in execution order: optional pre-filtering, recommendation algorithms, then optional post-filtering.</p>
            <div className="builder-pipeline" aria-label="Recommendation pipeline">
              <div className="builder-filter-stage">
                <div className="builder-section__label">Stage 1 · Before ranking</div>
                <ToggleOption
                  checked={preFilteringEnabled}
                  onChange={setPreFilteringEnabled}
                  title="Enable pre-filtering"
                  hint="Check this to choose methods that reduce the candidate pool before algorithm scoring."
                />
                {preFilteringEnabled && (
                  <div className="builder-filter-methods">
                    <h3>Pre-filtering methods</h3>
                    <p>Selected methods run in the order shown.</p>
                    <div className="builder-grid">
                      {PRE_FILTER_METHODS.map((method) => (
                        <PythonMethodOption
                          key={method.id}
                          method={method}
                          checked={preFilterMethods.includes(method.id)}
                          order={preFilterMethods.includes(method.id) ? preFilterMethods.indexOf(method.id) + 1 : null}
                          onChange={(checked) => togglePreFilter(method.id, checked)}
                        />
                      ))}
                    </div>
                    <div className="builder-filter-custom">
                      <ToggleOption
                        checked={customPreFilterEnabled}
                        onChange={setCustomPreFilterEnabled}
                        title="Researcher-defined pre-filter"
                        hint={`Write a Python pre_filter(candidate, context) function that runs after the built-ins${preFilterMethods.length > 0 ? ` as step #${preFilterMethods.length + 1}` : ''}.`}
                      />
                      {customPreFilterEnabled && (
                        <CustomPythonMethodEditor
                          stage="pre"
                          name={customPreFilterName}
                          code={customPreFilterCode}
                          onNameChange={setCustomPreFilterName}
                          onCodeChange={setCustomPreFilterCode}
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="builder-filter-stage">
                <div className="builder-section__label">Stage 2 · Ranking</div>
                <h3>Algorithms</h3>
                <p>Choose one or more Python ranking methods to compare in this study.</p>
                <div className="builder-filter-composition">
                  <strong>When several algorithms are checked:</strong> they become separate experimental arms. Each participant is assigned exactly one algorithm by the assignment method below; algorithms are not chained or blended. Numbered badges show assignment order.
                </div>
                <div className="builder-grid">
                  {BASELINE_ALGORITHMS.map((algorithm) => (
                    <PythonMethodOption
                      key={algorithm.id}
                      checked={algorithms.includes(algorithm.id)}
                      onChange={(checked) => toggleAlgorithm(algorithm.id, checked)}
                      method={algorithm}
                      order={algorithms.includes(algorithm.id) ? algorithms.indexOf(algorithm.id) + 1 : null}
                    />
                  ))}
                </div>
                <section className="builder-catalog" aria-labelledby="published-algorithm-title">
                  <div className="builder-catalog__head">
                    <div>
                      <h4 id="published-algorithm-title">Published researcher algorithms</h4>
                      <p className="muted">Inspect public Python, its variable contract, author, and immutable version before adding it as an arm.</p>
                    </div>
                    {catalogLoading && <span role="status">Loading catalog…</span>}
                  </div>
                  {catalogError && <div className="form-error" role="alert">{catalogError}</div>}
                  {!catalogLoading && algorithmCatalog.length === 0 && !catalogError && (
                    <p className="muted">No researcher algorithms have been published yet.</p>
                  )}
                  {algorithmCatalog.map((summary) => {
                    const selectedIndex = publishedAlgorithms.findIndex((algorithm) => algorithm.id === summary.id)
                    const selectedSnapshot = selectedIndex >= 0 ? publishedAlgorithms[selectedIndex] : undefined
                    const detail = catalogDetails[summary.id]
                    const expanded = catalogExpandedId === summary.id
                    return (
                      <article className="builder-catalog__item" key={`${summary.id}:${summary.version}`}>
                        <label className="builder-option">
                          <input
                            type="checkbox"
                            checked={selectedIndex >= 0}
                            onChange={(event) => void togglePublishedAlgorithm(summary, event.currentTarget.checked)}
                          />
                          <span>
                            <strong>
                              {summary.name}
                              {selectedIndex >= 0 && <span className="builder-filter-order">#{algorithms.length + selectedIndex + 1}</span>}
                            </strong>
                            <span>{summary.description || 'No public description provided.'}</span>
                          </span>
                        </label>
                        <div className="builder-catalog__meta">
                          <span>By {summary.authorDisplayName}</span>
                          <span>Contract {summary.contractVersion}</span>
                          <span>Latest v{summary.version}</span>
                          {selectedSnapshot && <span>Pinned v{selectedSnapshot.version}</span>}
                        </div>
                        <div className="builder-catalog__actions">
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => {
                              if (expanded) setCatalogExpandedId('')
                              else void inspectPublishedAlgorithm(summary).then((loaded) => loaded && setCatalogExpandedId(summary.id))
                            }}
                          >
                            {expanded ? 'Hide implementation' : 'Inspect code and variables'}
                          </button>
                          {(summary.ownedByMe || summary.isOwner) && (
                            <>
                              <button type="button" className="btn" onClick={() => void prepareNewPublishedVersion(summary)}>
                                Publish new version
                              </button>
                              <button type="button" className="btn btn-danger" onClick={() => void unpublishAlgorithm(summary)}>
                                Unpublish from catalog
                              </button>
                            </>
                          )}
                          {selectedSnapshot && selectedSnapshot.version !== summary.version && (
                            <button type="button" className="btn" onClick={() => void togglePublishedAlgorithm(summary, true)}>
                              Upgrade snapshot to latest v{summary.version}
                            </button>
                          )}
                        </div>
                        {expanded && detail && (
                          <div>
                            <div className="builder-catalog__meta">
                              <span>Checksum <code>{detail.checksum || 'pending'}</code></span>
                              <span>Published {detail.createdAt ? new Date(detail.createdAt).toLocaleDateString() : 'date unavailable'}</span>
                            </div>
                            <pre className="builder-catalog__source"><code>{detail.source || 'Source is redacted in participant mode.'}</code></pre>
                            <details className="builder-filter-reference">
                              <summary>Available candidate and context variables</summary>
                              <p>This version uses the fixed <code>candidate-context-v1</code> contract. Existing study snapshots will not change.</p>
                              <div className="builder-filter-table-wrap">
                                <table>
                                  <thead><tr><th>Variable</th><th>Type / range</th><th>Meaning</th></tr></thead>
                                  <tbody>
                                    {[...ALGORITHM_VARIABLES, ...ALGORITHM_CONTEXT_VARIABLES].map((variable) => (
                                      <tr key={variable.name}>
                                        <td><code>{variable.accessor}</code></td>
                                        <td>{variable.type} · {variable.range}</td>
                                        <td>{variable.description}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </details>
                          </div>
                        )}
                      </article>
                    )
                  })}
                  {publishedAlgorithms
                    .filter((snapshot) => !algorithmCatalog.some((summary) => summary.id === snapshot.id))
                    .map((snapshot) => (
                      <article className="builder-catalog__item" key={`pinned:${snapshot.id}:${snapshot.version}`}>
                        <label className="builder-option">
                          <input
                            type="checkbox"
                            checked
                            onChange={() => setPublishedAlgorithms((current) => current.filter((algorithm) => algorithm.id !== snapshot.id))}
                          />
                          <span>
                            <strong>{snapshot.name} <span className="builder-filter-order">#{algorithms.length + publishedAlgorithms.indexOf(snapshot) + 1}</span></strong>
                            <span>{snapshot.description}</span>
                          </span>
                        </label>
                        <div className="builder-catalog__meta">
                          <span>Pinned v{snapshot.version}</span>
                          <span>By {snapshot.authorDisplayName}</span>
                          <span>Not currently listed in catalog</span>
                          <span>Checksum <code>{snapshot.checksum}</code></span>
                        </div>
                        <details>
                          <summary>Inspect pinned Python snapshot</summary>
                          <pre className="builder-catalog__source"><code>{snapshot.source}</code></pre>
                        </details>
                      </article>
                    ))}
                </section>
                <div className="builder-filter-custom">
                  <ToggleOption
                    checked={customAlgorithmEnabled}
                    onChange={setCustomAlgorithmEnabled}
                    title="Researcher-defined algorithm"
                    hint={`Write a Python score_candidate(candidate, context) function as its own experimental arm${algorithms.length + publishedAlgorithms.length > 0 ? ` (#${algorithms.length + publishedAlgorithms.length + 1})` : ''}.`}
                  />
                  {customAlgorithmEnabled && (
                    <>
                      <CustomPythonMethodEditor
                        stage="algorithm"
                        name={customAlgorithmName}
                        code={customAlgorithmCode}
                        onNameChange={setCustomAlgorithmName}
                        onCodeChange={setCustomAlgorithmCode}
                      />
                      <div className="builder-catalog" style={{ marginTop: 12 }}>
                        <h4>{publishFamilyId ? 'Publish a new immutable version' : 'Publish to the researcher catalog'}</h4>
                        <p className="muted">
                          Publishing is optional and explicit. The Python source, documentation, author, version, and checksum become publicly inspectable and reusable. Existing experiments retain their exact snapshot after later versions or unpublishing.
                        </p>
                        <div className="field">
                          <label htmlFor="custom-algorithm-description">Public description</label>
                          <textarea
                            id="custom-algorithm-description"
                            className="input"
                            value={customAlgorithmDescription}
                            onChange={(event) => setCustomAlgorithmDescription(event.currentTarget.value)}
                            placeholder="Explain what this ranking method optimizes, the data it needs, and important limitations."
                            maxLength={2000}
                          />
                        </div>
                        {catalogMessage && <div className="builder-expression-status valid" role="status">{catalogMessage}</div>}
                        <label className="builder-option">
                          <input
                            type="checkbox"
                            checked={publishAcknowledged}
                            onChange={(event) => setPublishAcknowledged(event.currentTarget.checked)}
                          />
                          <span>
                            <strong>I understand this publication is public</strong>
                            <span>The Python source becomes publicly inspectable and reusable. Existing experiments retain their immutable snapshot even after a new version or unpublishing.</span>
                          </span>
                        </label>
                        <div className="builder-catalog__actions">
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={publishingAlgorithm || !publishAcknowledged}
                            onClick={() => void publishCustomAlgorithmVersion()}
                          >
                            {publishingAlgorithm ? 'Validating and publishing…' : publishFamilyId ? 'Publish new version' : 'Validate and publish publicly'}
                          </button>
                          {publishFamilyId && (
                            <button type="button" className="btn btn-ghost" onClick={() => setPublishFamilyId('')}>Publish as a new algorithm instead</button>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </div>
                {algorithmCount > 1 && participantMode === 'openCode' && (
                  <div className="builder-options" style={{ marginTop: 16 }}>
                    <label className="builder-option">
                      <input
                        type="radio"
                        name="algorithm-assignment"
                        checked={algorithmAssignmentMode === 'roundRobin'}
                        onChange={() => setAlgorithmAssignmentMode('roundRobin')}
                      />
                      <span>
                        <strong>Round-robin participant assignment</strong>
                        <span>The first participant gets the first recommender, the second gets the next, then the sequence loops.</span>
                      </span>
                    </label>
                    <label className="builder-option">
                      <input
                        type="radio"
                        name="algorithm-assignment"
                        checked={algorithmAssignmentMode === 'manual'}
                        onChange={() => setAlgorithmAssignmentMode('manual')}
                      />
                      <span>
                        <strong>Manual participant assignment</strong>
                        <span>Use participant_id,algorithm_id rows in the participant list.</span>
                      </span>
                    </label>
                  </div>
                )}
              </div>

              <div className="builder-filter-stage">
                <div className="builder-section__label">Stage 3 · After ranking</div>
                <ToggleOption
                  checked={postFilteringEnabled}
                  onChange={setPostFilteringEnabled}
                  title="Enable post-filtering"
                  hint="Check this to choose methods that re-rank the scored list before it is shown."
                />
                {postFilteringEnabled && (
                  <div className="builder-filter-methods">
                    <h3>Post-filtering methods</h3>
                    <p>Selected methods run in the order shown.</p>
                    <div className="builder-filter-composition">
                      <strong>When several methods are checked:</strong> each one re-ranks the output of the previous method in numbered order. Later methods therefore have more influence on the final order, and a researcher-defined formula runs last.
                    </div>
                    <div className="builder-grid">
                      {POST_FILTER_METHODS.map((method) => (
                        <PythonMethodOption
                          key={method.id}
                          method={method}
                          checked={postFilterMethods.includes(method.id)}
                          order={postFilterMethods.includes(method.id) ? postFilterMethods.indexOf(method.id) + 1 : null}
                          onChange={(checked) => togglePostFilter(method.id, checked)}
                        />
                      ))}
                    </div>
                    <div className="builder-filter-custom">
                      <ToggleOption
                        checked={customPostFilterEnabled}
                        onChange={setCustomPostFilterEnabled}
                        title="Researcher-defined post-filter"
                        hint={`Write a Python post_filter(candidate, context) function that runs after the built-ins${postFilterMethods.length > 0 ? ` as step #${postFilterMethods.length + 1}` : ''}.`}
                      />
                      {customPostFilterEnabled && (
                        <CustomPythonMethodEditor
                          stage="post"
                          name={customPostFilterName}
                          code={customPostFilterCode}
                          onNameChange={setCustomPostFilterName}
                          onCodeChange={setCustomPostFilterCode}
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
          )}

          {activeStep === 2 && experimentPurpose === 'training' && (
          <section className="builder-section">
            <div className="builder-section__label">Step 3 of 6</div>
            <h2>Training video selection</h2>
            <p>Choose how videos are assigned for feedback collection. No recommender is run during this study.</p>
            <div className="builder-options">
              {TRAINING_SELECTION_OPTIONS.map((option) => (
                <label className="builder-option" key={option.value}>
                  <input
                    type="radio"
                    name="training-video-selection"
                    checked={trainingVideoSelection === option.value}
                    onChange={() => setTrainingVideoSelection(option.value)}
                  />
                  <span>
                    <strong>{option.label}</strong>
                    <span>{option.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            {trainingVideoSelection === 'predefined' && (
              <div className="field" style={{ marginTop: 16 }}>
                <label htmlFor="training-video-ids">Ordered video IDs</label>
                <textarea
                  id="training-video-ids"
                  className="input"
                  value={trainingVideoIds}
                  onChange={(event) => setTrainingVideoIds(event.currentTarget.value)}
                  placeholder={datasetMode === 'existing'
                    ? 'Video ID from the selected dataset, one per line'
                    : 'YouTube ID, YouTube URL, or direct video URL, one per line'}
                />
                <span className="muted">
                  {trainingVideoCount} video{trainingVideoCount === 1 ? '' : 's'} configured.
                </span>
              </div>
            )}
          </section>
          )}

          {activeStep === 3 && (
          <section className="builder-section">
            <div className="builder-section__label">Step 4 of 6</div>
            <h2>Participants</h2>
            <p>Choose how participants enter the study and how their identity is recorded.</p>
            <div className="builder-options">
              {PARTICIPANT_MODE_OPTIONS.map((option) => (
                <label className="builder-option" key={option.value}>
                  <input
                    type="radio"
                    name="participant-mode"
                    checked={participantMode === option.value}
                    onChange={() => chooseParticipantMode(option.value)}
                  />
                  <span>
                    <strong>{option.label}</strong>
                    <span>{option.hint}</span>
                  </span>
                </label>
              ))}
            </div>

            {participantMode === 'openCode' && (
              <div className="field" style={{ marginTop: 16 }}>
                <label htmlFor="user-ids">Preassigned participant IDs (optional)</label>
                <textarea
                  id="user-ids"
                  className="input"
                  value={userIds}
                  onChange={(event) => setUserIds(event.currentTarget.value)}
                  placeholder={`participant_id,algorithm_id\nP001,popularity\nP002,content-tags`}
                />
                <span className="muted">
                  Leave empty for open enrollment. Add algorithm_id only when using manual recommender assignment.
                </span>
              </div>
            )}

            {participantMode === 'emailInvites' && (
              <>
                <div className="field" style={{ marginTop: 16 }}>
                  <label htmlFor="participant-emails">Participant email addresses</label>
                  <textarea
                    id="participant-emails"
                    className="input"
                    value={participantEmailsText}
                    onChange={(event) => {
                      setParticipantEmailsText(event.currentTarget.value)
                      setInvitationDeliveries([])
                    }}
                    placeholder={'participant1@example.com\nparticipant2@example.com'}
                  />
                  <span className="muted">
                    {participantEmails.length} unique recipient{participantEmails.length === 1 ? '' : 's'}. On publication, each receives a unique link that only works when signed in with the invited email address.
                  </span>
                  <span className="muted">
                    Automatic delivery requires RESEND_API_KEY and EMAIL_FROM on the server. Unique links are generated as a fallback when email is not configured.
                  </span>
                </div>
                {invitationDeliveries.length > 0 && (
                  <div className="builder-invitation-result">
                    {invitationDeliveries.map((invitation) => (
                      <div className="builder-invitation-link" key={invitation.email}>
                        <input
                          className="input"
                          value={`${invitation.email}: ${invitation.inviteUrl}`}
                          readOnly
                          aria-label={`Invitation link for ${invitation.email}`}
                        />
                        <button
                          type="button"
                          className="btn"
                          onClick={() => void navigator.clipboard.writeText(invitation.inviteUrl)}
                        >
                          Copy link
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {participantMode === 'synthetic' && (
              <>
                <div className="builder-grid" style={{ marginTop: 16 }}>
                  <div className="field">
                    <label htmlFor="openrouter-model">OpenRouter model ID</label>
                    <input
                      id="openrouter-model"
                      className="input"
                      value={openRouterModel}
                      onChange={(event) => setOpenRouterModel(event.currentTarget.value)}
                      placeholder="Provider/model-name"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="openrouter-key">OpenRouter API key</label>
                    <input
                      id="openrouter-key"
                      className="input"
                      type="password"
                      autoComplete="off"
                      value={openRouterKey}
                      onChange={(event) => setOpenRouterKey(event.currentTarget.value)}
                      placeholder="Optional when configured on the server"
                    />
                    <span className="muted">Keys entered here are used for this run and are never stored.</span>
                  </div>
                  <div className="field">
                    <label htmlFor="persona-count">Number of different personas</label>
                    <input
                      id="persona-count"
                      className="input"
                      type="number"
                      min={1}
                      max={50}
                      value={syntheticPersonas.length}
                      onChange={(event) => setSyntheticPersonaCount(Number(event.currentTarget.value))}
                    />
                  </div>
                  <div className="field">
                    <label>Total experiment runs</label>
                    <div className="input" aria-readonly="true">{syntheticRunCount}</div>
                  </div>
                </div>

                <div className="builder-personas">
                  {syntheticPersonas.map((persona, index) => (
                    <div className="builder-persona" key={persona.id}>
                      <div className="builder-persona__head">
                        <div className="field">
                          <label htmlFor={`persona-name-${persona.id}`}>Persona {index + 1} name</label>
                          <input
                            id={`persona-name-${persona.id}`}
                            className="input"
                            value={persona.name}
                            onChange={(event) => updateSyntheticPersona(persona.id, { name: event.currentTarget.value })}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`persona-runs-${persona.id}`}>Number of runs</label>
                          <input
                            id={`persona-runs-${persona.id}`}
                            className="input"
                            type="number"
                            min={1}
                            max={100}
                            value={persona.runCount}
                            onChange={(event) => updateSyntheticPersona(persona.id, {
                              runCount: Math.max(1, Math.min(100, Number(event.currentTarget.value) || 1)),
                            })}
                          />
                        </div>
                      </div>
                      <div className="field">
                        <label htmlFor={`persona-description-${persona.id}`}>Persona description</label>
                        <textarea
                          id={`persona-description-${persona.id}`}
                          className="input"
                          value={persona.description}
                          onChange={(event) => updateSyntheticPersona(persona.id, { description: event.currentTarget.value })}
                          placeholder="Age range, interests, media habits, preferences, goals, and behavior."
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="builder-prompt-action">
                  <button type="button" className="btn" onClick={() => setPromptEditorOpen(true)}>
                    Modify prompts
                  </button>
                </div>
              </>
            )}
          </section>
          )}

          {activeStep === 4 && (
          <>
          {experimentPurpose === 'recommender' && (
          <section className="builder-section">
            <div className="builder-section__label">Step 5 of 6</div>
            <h2>Mandatory warmup phase</h2>
            <p>Collect initial preferences before the recommender starts. Participants see these videos in the entered order.</p>
            <ToggleOption
              checked={warmupEnabled}
              onChange={setWarmupEnabled}
              title="Require a warmup phase"
              hint="Every participant must watch each warmup video and complete all selected feedback before recommendations begin."
            />
            {warmupEnabled && (
              <div className="builder-grid" style={{ marginTop: 14 }}>
                <div className="field">
                  <label htmlFor="warmup-video-ids">Ordered warmup video IDs</label>
                  <textarea
                    id="warmup-video-ids"
                    className="input"
                    value={warmupVideoIds}
                    onChange={(event) => setWarmupVideoIds(event.currentTarget.value)}
                    placeholder={datasetMode === 'existing'
                      ? 'Platform video ID, one per line'
                      : 'YouTube ID, YouTube URL, or direct video URL, one per line'}
                  />
                  <span className="muted">
                    {datasetMode === 'existing'
                      ? 'Use IDs from the selected platform dataset.'
                      : 'Warmup videos are added automatically and excluded from recommendations.'}
                  </span>
                </div>
                <div className="field">
                  <label htmlFor="warmup-watch-seconds">Minimum watch time per video</label>
                  <input
                    id="warmup-watch-seconds"
                    className="input"
                    type="number"
                    min={1}
                    max={3600}
                    value={warmupMinWatchSeconds}
                    onChange={(event) => setWarmupMinWatchSeconds(Number(event.currentTarget.value))}
                  />
                  <span className="muted">Seconds required before the warmup video can be completed.</span>
                </div>
              </div>
            )}
          </section>
          )}

          <section className="builder-section">
            <h2>{experimentPurpose === 'training' ? 'Feedback collection' : 'Recommendations and feedback'}</h2>
            <p>
              {experimentPurpose === 'training'
                ? 'Set the number of videos and choose the feedback participants must complete on every video.'
                : 'Configure the recommender phase that begins after warmup and select the feedback required on every video.'}
            </p>
            <div className="builder-grid">
              {(experimentPurpose === 'recommender' || trainingVideoSelection === 'random') ? (
              <div className="field">
                <label htmlFor="depth">
                  {experimentPurpose === 'training' ? 'Videos per participant' : 'Recommended videos per participant'}
                </label>
                <input id="depth" className="input" type="number" min={1} max={500} value={interactionDepth} onChange={(e) => setInteractionDepth(Number(e.currentTarget.value))} />
              </div>
              ) : (
                <div className="field">
                  <label>Videos per participant</label>
                  <div className="input" aria-readonly="true">
                    {trainingVideoCount || 'Add predefined videos in step 3'}
                  </div>
                </div>
              )}
              {experimentPurpose === 'recommender' && (
              <div className="field">
                <label htmlFor="recommendation-limit">Recommendations shown</label>
                <input
                  id="recommendation-limit"
                  className="input"
                  type="number"
                  min={1}
                  max={500}
                  value={recommendationLimit}
                  onChange={(e) => setRecommendationLimit(Number(e.currentTarget.value))}
                />
              </div>
              )}
              <ToggleOption
                checked={shareData}
                onChange={setShareData}
                title="Share data after completion"
                hint="Publish anonymized interaction logs and feedback for reuse."
              />
            </div>
            <div className="builder-grid" style={{ marginTop: 12 }}>
              {FEEDBACK_OPTIONS.map((option) => (
                <ToggleOption
                  key={option.id}
                  checked={feedbackTypes.includes(option.id)}
                  onChange={(checked) => toggleFeedback(option.id, checked)}
                  title={option.label}
                  hint={option.id === 'implicit' ? 'Records watch time and repeated plays.' : 'Collected in the participant interface.'}
                />
              ))}
            </div>
          </section>

          <section className="builder-section">
            <h2>End feedback form</h2>
            <p>Add questions that appear after the participant reaches the configured interaction depth.</p>
            <ToggleOption
              checked={endFormEnabled}
              onChange={setEndFormEnabled}
              title="Show final questionnaire"
              hint="Ask participants about perceived relevance, diversity, trust, or effort."
            />
            {endFormEnabled && (
              <div style={{ marginTop: 14 }}>
                {questions.map((question) => (
                  <div className="question-row" key={question.id}>
                    <input className="input" value={question.text} onChange={(e) => updateQuestion(question.id, { text: e.currentTarget.value })} placeholder="Question text" />
                    <select className="input" value={question.type} onChange={(e) => updateQuestion(question.id, { type: e.currentTarget.value as QuestionType })}>
                      {QUESTION_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
                    </select>
                    <button type="button" className="icon-btn" aria-label="Remove question" onClick={() => removeQuestion(question.id)}>
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
                      </svg>
                    </button>
                  </div>
                ))}
                <button type="button" className="btn" onClick={() => setQuestions((items) => [...items, { id: createId(), text: '', type: 'text' }])}>
                  Add question
                </button>
              </div>
            )}
          </section>
          </>
          )}

          {activeStep === 5 && (
            <section className="builder-section">
              <div className="builder-section__label">Step 6 of 6</div>
              <h2>{participantMode === 'synthetic' ? 'Review and run' : 'Review and publish'}</h2>
              <p>{participantMode === 'synthetic' ? 'Confirm the LLM experiment configuration before starting the run.' : 'Confirm the participant journey before saving the study.'}</p>
              <div className="builder-review">
                <div className="builder-review__row"><span>Study</span><strong>{name.trim() || 'Unnamed experiment'}</strong></div>
                <div className="builder-review__row">
                  <span>Purpose</span>
                  <strong>{experimentPurpose === 'training' ? 'Algorithm training data collection' : 'Recommender-system evaluation'}</strong>
                </div>
                <div className="builder-review__row"><span>Interface</span><strong>{videoFormat === 'short' ? 'Short videos' : 'Long videos'}</strong></div>
                <div className="builder-review__row"><span>Dataset</span><strong>{datasetName || DATASET_OPTIONS.find((option) => option.value === datasetMode)?.label}</strong></div>
                {experimentPurpose === 'training' ? (
                  <div className="builder-review__row">
                    <span>Video selection</span>
                    <strong>
                      {trainingVideoSelection === 'random'
                        ? `${interactionDepth} randomized videos per participant`
                        : `${trainingVideoCount} predefined videos`}
                    </strong>
                  </div>
                ) : (
                  <>
                    <div className="builder-review__row"><span>Warmup</span><strong>{warmupVideoCount > 0 ? `${warmupVideoCount} mandatory videos, ${warmupMinWatchSeconds}s minimum each` : 'Disabled'}</strong></div>
                    <div className="builder-review__row"><span>Recommender phase</span><strong>{interactionDepth} videos with {recommendationLimit} recommendations shown</strong></div>
                    <div className="builder-review__row">
                      <span>Filtering pipeline</span>
                      <strong>
                        {filterMethodCount > 0
                          ? `${preFilterCount} pre-filter${preFilterCount === 1 ? '' : 's'} → algorithm → ${postFilterCount} post-filter${postFilterCount === 1 ? '' : 's'}`
                          : 'Algorithm only'}
                      </strong>
                    </div>
                  </>
                )}
                <div className="builder-review__row">
                  <span>Participants</span>
                  <strong>
                    {participantMode === 'emailInvites'
                      ? `${participantEmails.length} verified email invitations`
                      : participantMode === 'synthetic'
                        ? `${syntheticPersonas.length} personas across ${syntheticRunCount} LLM-driven runs`
                        : countNonEmptyLines(userIds) > 0
                          ? `${countNonEmptyLines(userIds)} preassigned IDs plus study-code access`
                          : 'Open enrollment by study code'}
                  </strong>
                </div>
                <div className="builder-review__row"><span>Participant instructions</span><strong>{participantInstructions.trim() ? 'Configured' : 'None'}</strong></div>
                <div className="builder-review__row"><span>Required feedback</span><strong>{feedbackTypes.map((type) => FEEDBACK_OPTIONS.find((option) => option.id === type)?.label ?? type).join(', ') || 'None'}</strong></div>
                <div className="builder-review__row"><span>Final questionnaire</span><strong>{endFormEnabled ? `${questions.filter((question) => question.text.trim()).length} questions` : 'Disabled'}</strong></div>
              </div>
            </section>
          )}

          <div className="builder-main-nav">
            <button type="button" className="btn" disabled={activeStep === 0} onClick={() => setActiveStep((step) => Math.max(0, step - 1))}>
              Previous
            </button>
            {activeStep === builderSteps.length - 1 ? (
              <button type="button" className="btn btn-primary" disabled={saving} onClick={() => setPublishConfirmationOpen(true)}>
                {participantMode === 'synthetic' ? 'Run experiment' : 'Publish study'}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setActiveStep((step) => Math.min(builderSteps.length - 1, step + 1))}>
                Next
              </button>
            )}
          </div>
        </div>

        <aside className="builder-preview" aria-label="Experiment summary">
          <h2>Preview setup</h2>
          <div className="builder-row"><span>Code</span><strong>{code}</strong></div>
          <div className="builder-row"><span>Purpose</span><strong>{experimentPurpose === 'training' ? 'Training data' : 'Recommender test'}</strong></div>
          <div className="builder-row"><span>Videos</span><strong>{videoCount || 'Existing'}</strong></div>
          <div className="builder-row">
            <span>Participants</span>
            <strong>
              {participantMode === 'emailInvites'
                ? `${participantEmails.length} invited`
                : participantMode === 'synthetic'
                  ? `${syntheticRunCount} synthetic runs`
                  : userCount || 'Open code'}
            </strong>
          </div>
          {experimentPurpose === 'recommender' ? (
            <>
              <div className="builder-row"><span>Algorithms</span><strong>{algorithmCount}</strong></div>
              <div className="builder-row"><span>Assignment</span><strong>{algorithmCount > 1 && algorithmAssignmentMode === 'manual' ? 'Manual' : 'Round-robin'}</strong></div>
              <div className="builder-row"><span>Pipeline</span><strong>{filterMethodCount ? `${preFilterCount} → algorithm → ${postFilterCount}` : 'Algorithm only'}</strong></div>
              <div className="builder-row"><span>Warmup</span><strong>{warmupVideoCount ? `${warmupVideoCount} videos` : 'Off'}</strong></div>
            </>
          ) : (
            <div className="builder-row">
              <span>Selection</span>
              <strong>{trainingVideoSelection === 'random' ? 'Random' : `${trainingVideoCount} predefined`}</strong>
            </div>
          )}
          <div className="builder-row"><span>Feedback signals</span><strong>{feedbackTypes.length}</strong></div>
          <div className="builder-row"><span>Depth</span><strong>{interactionDepth} videos</strong></div>
          {experimentPurpose === 'recommender' && (
            <div className="builder-row"><span>Recommendations</span><strong>{recommendationLimit} shown</strong></div>
          )}
          <div className="builder-actions">
            <button
              type="submit"
              className="btn btn-primary"
              value="draft"
              disabled={saving || (datasetMode === 'existing' && Boolean(existingDatasetLoadingId))}
            >
              {saving ? 'Saving...' : 'Save draft'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={saving || (datasetMode === 'existing' && Boolean(existingDatasetLoadingId))}
              onClick={() => setPublishConfirmationOpen(true)}
            >
              {participantMode === 'synthetic' ? 'Run experiment' : 'Publish study'}
            </button>
            {editingExperimentId ? (
              <Link to={`/experiment/${code}?preview=1`} className="btn btn-ghost">Preview saved participant view</Link>
            ) : (
              <button type="button" className="btn btn-ghost" disabled title="Save a draft before previewing">Save draft to preview</button>
            )}
          </div>
        </aside>

        {promptEditorOpen && (
          <div
            className="builder-publish-backdrop"
            role="presentation"
            onMouseDown={() => setPromptEditorOpen(false)}
          >
            <div
              className="builder-publish-dialog builder-prompt-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="prompt-editor-title"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <h2 id="prompt-editor-title">Modify synthetic participant prompts</h2>
              <p className="muted" style={{ marginTop: 6 }}>
                All stages use the same Task, Input, Instructions, and Output structure. Runtime variables are inserted safely when each LLM request is created; the exact JSON output contract remains controlled by the application.
              </p>
              <div className="builder-prompt-fields">
                <div className="builder-prompt-field field">
                  <div className="builder-prompt-meta">
                    <label htmlFor="synthetic-system-prompt">Persona system prompt</label>
                    <span className="builder-prompt-state">{customizedPrompts.system ? 'Customized' : 'Generated from configuration'}</span>
                  </div>
                  <textarea
                    id="synthetic-system-prompt"
                    className="input"
                    style={{ minHeight: 280 }}
                    value={syntheticSystemPrompt}
                    onChange={(event) => updateSyntheticPrompt('system', event.currentTarget.value)}
                  />
                  <PromptVariableButtons
                    kind="system"
                    textareaId="synthetic-system-prompt"
                    value={syntheticSystemPrompt}
                    onChange={(value) => updateSyntheticPrompt('system', value)}
                  />
                </div>
                {experimentPurpose === 'recommender' && (
                  <div className="builder-prompt-field field">
                    <div className="builder-prompt-meta">
                      <label htmlFor="synthetic-choice-prompt">Recommendation choice prompt</label>
                      <span className="builder-prompt-state">{customizedPrompts.choice ? 'Customized' : 'Generated from configuration'}</span>
                    </div>
                    <textarea
                      id="synthetic-choice-prompt"
                      className="input"
                      style={{ minHeight: 330 }}
                      value={syntheticChoicePrompt}
                      onChange={(event) => updateSyntheticPrompt('choice', event.currentTarget.value)}
                    />
                    <PromptVariableButtons
                      kind="choice"
                      textareaId="synthetic-choice-prompt"
                      value={syntheticChoicePrompt}
                      onChange={(value) => updateSyntheticPrompt('choice', value)}
                    />
                  </div>
                )}
                <div className="builder-prompt-field field">
                  <div className="builder-prompt-meta">
                    <label htmlFor="synthetic-decision-prompt">Per-video feedback prompt</label>
                    <span className="builder-prompt-state">{customizedPrompts.feedback ? 'Customized' : 'Generated from configuration'}</span>
                  </div>
                  <textarea
                    id="synthetic-decision-prompt"
                    className="input"
                    style={{ minHeight: 320 }}
                    value={syntheticDecisionPrompt}
                    onChange={(event) => updateSyntheticPrompt('feedback', event.currentTarget.value)}
                  />
                  <PromptVariableButtons
                    kind="feedback"
                    textareaId="synthetic-decision-prompt"
                    value={syntheticDecisionPrompt}
                    onChange={(value) => updateSyntheticPrompt('feedback', value)}
                  />
                </div>
                {endFormEnabled && questions.some((question) => question.text.trim()) && (
                  <div className="builder-prompt-field field">
                    <div className="builder-prompt-meta">
                      <label htmlFor="synthetic-questionnaire-prompt">Final questionnaire prompt</label>
                      <span className="builder-prompt-state">{customizedPrompts.questionnaire ? 'Customized' : 'Generated from configuration'}</span>
                    </div>
                    <textarea
                      id="synthetic-questionnaire-prompt"
                      className="input"
                      style={{ minHeight: 300 }}
                      value={syntheticQuestionnairePrompt}
                      onChange={(event) => updateSyntheticPrompt('questionnaire', event.currentTarget.value)}
                    />
                    <PromptVariableButtons
                      kind="questionnaire"
                      textareaId="synthetic-questionnaire-prompt"
                      value={syntheticQuestionnairePrompt}
                      onChange={(value) => updateSyntheticPrompt('questionnaire', value)}
                    />
                  </div>
                )}
              </div>
              <div className="builder-publish-dialog__actions">
                <button
                  type="button"
                  className="btn"
                  onClick={resetSyntheticPrompts}
                >
                  Regenerate all defaults
                </button>
                <button
                  ref={promptEditorButtonRef}
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setPromptEditorOpen(false)}
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        )}

        {publishConfirmationOpen && (
          <div
            className="builder-publish-backdrop"
            role="presentation"
            onMouseDown={() => setPublishConfirmationOpen(false)}
          >
            <div
              className="builder-publish-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="publish-study-title"
              aria-describedby="publish-study-description"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <h2 id="publish-study-title">{participantMode === 'synthetic' ? 'Run this experiment?' : 'Publish this study?'}</h2>
              <p id="publish-study-description">
                {participantMode === 'emailInvites'
                  ? `Are you sure you want to publish this study and send ${participantEmails.length} unique email invitation${participantEmails.length === 1 ? '' : 's'}?`
                  : participantMode === 'synthetic'
                    ? `Are you sure you want to save this study and start ${syntheticRunCount} LLM-driven experiment run${syntheticRunCount === 1 ? '' : 's'}? Existing synthetic results for this setup will be replaced. OpenRouter usage charges may apply.`
                    : 'Are you sure you want to publish this study? Participants will be able to access it using the study code.'}
              </p>
              <div className="builder-publish-dialog__actions">
                <button type="button" className="btn" onClick={() => setPublishConfirmationOpen(false)}>
                  Cancel
                </button>
                <button
                  ref={publishConfirmButtonRef}
                  type="submit"
                  className="btn btn-primary"
                  value="publish"
                  disabled={saving}
                >
                  {saving
                    ? (participantMode === 'synthetic' ? 'Starting...' : 'Publishing...')
                    : (participantMode === 'synthetic' ? 'Run experiment' : 'Publish study')}
                </button>
              </div>
            </div>
          </div>
        )}
      </form>
    </div>
  )
}
