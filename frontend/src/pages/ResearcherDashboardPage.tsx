import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  getResearchSyntheticActivity,
  getSharedResearchDatasetDatabase,
  getSharedResearchDatasets,
  startResearchSyntheticRuns,
  type ResearchSyntheticActivity,
  type ResearchSyntheticActivityCall,
} from '../api/endpoints.ts'
import type { SharedResearchDatasetSummary } from '../api/types.ts'
import DatabasePagination from '../components/DatabasePagination.tsx'
import { useAuth } from '../context/AuthContext.tsx'
import { DATABASE_PAGE_SIZE, paginateDatabaseRows } from '../lib/databasePagination.ts'
import { downloadText } from '../lib/download.ts'
import {
  FEEDBACK_OPTIONS,
  enrichExperimentVideosFromBackend,
  isExperimentDatabase,
  type ExperimentDraft,
  type ExperimentDatabase,
  type ExperimentTableName,
  type VideoEnrichmentSummary,
  deleteExperiment,
  effectiveAlgorithmAssignmentMode,
  experimentDatabaseJson,
  experimentAlgorithmIds,
  experimentTableRows,
  loadExperimentDatabase,
  loadExperimentDatabaseFromBackend,
  loadExperiments,
  loadExperimentsFromBackend,
  recordsToCsv,
  updateExperiment,
} from '../lib/experiments.ts'

const PAGE_CSS = `
.dash-page { max-width: 1240px; margin: 0 auto; }
.dash-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.dash-head h1 { font-size: 26px; font-weight: 650; }
.dash-head p { color: var(--text-2); margin-top: 6px; }
.dash-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 20px; }
.dash-stat { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 16px; min-width: 0; }
.dash-stat span { color: var(--text-2); font-size: 12px; }
.dash-stat strong { display: block; font-size: 24px; margin-top: 4px; }
.dash-table { width: 100%; border-collapse: collapse; background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.dash-table th, .dash-table td { padding: 14px 16px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
.dash-table th { color: var(--text-2); font-size: 12px; font-weight: 500; background: var(--bg-input); }
.dash-table tr:last-child td { border-bottom: none; }
.dash-name { font-weight: 600; margin-bottom: 4px; }
.dash-code { color: var(--text-2); font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.dash-status { display: inline-flex; align-items: center; gap: 7px; height: 26px; padding: 0 10px; border-radius: 999px; background: var(--chip); font-size: 12px; }
.dash-status__dot { width: 7px; height: 7px; border-radius: 50%; }
.dash-feedback { display: flex; flex-wrap: wrap; gap: 6px; max-width: 320px; }
.dash-feedback span { padding: 3px 7px; border-radius: 6px; background: var(--chip); color: var(--text-2); font-size: 12px; }
.dash-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.dash-share-note { display: inline-flex; align-items: center; min-height: 24px; margin-top: 6px; padding: 0 8px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 12px; }
.dash-run-progress { display: grid; gap: 5px; min-width: 150px; }
.dash-run-progress__label { color: var(--text-2); font-size: 12px; }
.dash-run-progress__track { position: relative; height: 8px; overflow: hidden; border-radius: 999px; background: var(--chip); }
.dash-run-progress__fill { height: 100%; border-radius: inherit; background: #3ea6ff; transition: width .35s ease; }
.dash-run-progress__fill.active { background-image: linear-gradient(110deg, transparent 0 35%, rgba(255,255,255,.5) 45% 55%, transparent 65% 100%); background-size: 220% 100%; animation: dash-progress-stripes 1.4s linear infinite; }
.dash-run-progress__fill.indeterminate { width: 30% !important; animation: dash-progress-slide 1.4s ease-in-out infinite; }
.dash-run-progress__fill.failed { background: var(--danger); }
@keyframes dash-progress-stripes { to { background-position: -220% 0; } }
@keyframes dash-progress-slide { from { transform: translateX(-110%); } to { transform: translateX(440%); } }
.dash-db { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 16px; align-items: center; background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin-bottom: 20px; }
.dash-db h2 { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
.dash-db p { color: var(--text-2); line-height: 1.45; }
.dash-db__actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.dash-db-view { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin: -8px 0 20px; }
.dash-db-view h2 { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
.dash-db-view p { color: var(--text-2); line-height: 1.45; margin-bottom: 14px; }
.dash-db-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.dash-db-selector { display: grid; grid-template-columns: auto minmax(220px, 440px); align-items: center; gap: 8px; margin-bottom: 12px; }
.dash-db-selector label { color: var(--text-2); font-size: 13px; font-weight: 600; }
.dash-db-selector select { min-height: 40px; padding: 0 36px 0 11px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text); }
.dash-db-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; }
.dash-db-tab { display: inline-flex; align-items: center; gap: 7px; }
.dash-db-tab.active { background: var(--text); color: var(--bg); }
.dash-db-tab-count { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; height: 20px; padding: 0 6px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 11px; }
.dash-db-tab.active .dash-db-tab-count { background: color-mix(in srgb, var(--bg) 18%, transparent); color: inherit; }
.dash-db-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 14px; }
.dash-db-card { padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); min-width: 0; }
.dash-db-card span { display: block; color: var(--text-2); font-size: 12px; }
.dash-db-card strong { display: block; margin-top: 3px; font-size: 18px; }
.dash-db-table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; }
.dash-db-table { width: max-content; min-width: 1500px; border-collapse: collapse; background: var(--bg-input); }
.dash-db-table th, .dash-db-table td { min-width: 180px; max-width: 360px; padding: 10px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
.dash-db-table th { color: var(--text-2); font-size: 12px; font-weight: 500; background: var(--chip); }
.dash-db-table tr:last-child td { border-bottom: none; }
.dash-db-table code { display: block; color: var(--text-2); overflow-wrap: anywhere; white-space: pre-wrap; }
.dash-db-table-section > .database-pagination:first-child { margin: 0 0 12px; }
.dash-db-empty { padding: 18px; color: var(--text-2); background: var(--bg-input); border: 1px solid var(--border); border-radius: 8px; }
.dash-db-empty code { color: var(--text); }
.dash-json { max-height: 260px; overflow: auto; margin-top: 14px; padding: 12px; border-radius: 8px; background: var(--bg-input); border: 1px solid var(--border); font-size: 12px; line-height: 1.45; }
.dash-empty { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 34px; text-align: center; }
.dash-shared-list { display: grid; gap: 10px; margin-top: 14px; }
.dash-shared-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.dash-shared-row strong { display: block; overflow-wrap: anywhere; }
.dash-shared-row span { color: var(--text-2); font-size: 12px; }
.dash-modal-backdrop { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(15, 15, 15, 0.52); }
.dash-modal { width: min(520px, 100%); padding: 18px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28); }
.dash-modal h2 { font-size: 20px; font-weight: 650; margin-bottom: 6px; overflow-wrap: anywhere; }
.dash-modal p { color: var(--text-2); line-height: 1.45; margin-bottom: 14px; }
.dash-field { display: grid; gap: 7px; margin-bottom: 16px; }
.dash-field label { font-size: 13px; font-weight: 600; }
.dash-field input { width: 100%; min-height: 42px; padding: 0 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text); }
.dash-modal-actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.dash-live-modal { width: min(960px, 100%); max-height: calc(100vh - 36px); overflow: hidden; display: flex; flex-direction: column; }
.dash-live-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.dash-live-head p { margin-bottom: 0; }
.dash-live-summary .dash-live-indicator { display: inline-flex; align-items: center; gap: 7px; min-height: 28px; padding: 0 10px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 12px; white-space: nowrap; }
.dash-live-indicator::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--text-2); }
.dash-live-indicator.active::before { background: #3fb950; box-shadow: 0 0 0 4px rgba(63, 185, 80, .14); animation: dash-live-pulse 1.4s ease-in-out infinite; }
.dash-live-summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 9px; margin-bottom: 12px; }
.dash-live-summary div { padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.dash-live-summary span { display: block; color: var(--text-2); font-size: 11px; }
.dash-live-summary strong { display: block; margin-top: 3px; font-size: 15px; overflow-wrap: anywhere; }
.dash-live-list { display: grid; gap: 9px; overflow-y: auto; padding-right: 4px; }
.dash-live-call { padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.dash-live-call.running { border-color: #3ea6ff; box-shadow: inset 3px 0 #3ea6ff; }
.dash-live-call.failed, .dash-live-call.invalid { border-color: color-mix(in srgb, var(--danger) 55%, var(--border)); }
.dash-live-call__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.dash-live-call__title { font-weight: 650; }
.dash-live-call__meta { margin-top: 4px; color: var(--text-2); font-size: 12px; overflow-wrap: anywhere; }
.dash-live-call__status { flex: none; padding: 3px 8px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 11px; text-transform: capitalize; }
.dash-live-call.running .dash-live-call__status { background: rgba(62, 166, 255, .14); color: #3ea6ff; }
.dash-live-call__message { margin: 9px 0 0 !important; padding: 8px 10px; border-radius: 7px; background: var(--bg-raised); color: var(--text) !important; font-size: 12px; }
.dash-live-call details { margin-top: 9px; }
.dash-live-call summary { cursor: pointer; color: var(--text-2); font-size: 12px; }
.dash-live-call h4 { margin: 10px 0 5px; font-size: 12px; }
.dash-live-call pre { max-height: 220px; overflow: auto; padding: 10px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-raised); color: var(--text-2); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
.dash-live-empty { padding: 28px; border: 1px dashed var(--border); border-radius: 8px; color: var(--text-2); text-align: center; }
@keyframes dash-live-pulse { 50% { opacity: .45; } }
@media (max-width: 900px) {
  .dash-head { align-items: flex-start; flex-direction: column; }
  .dash-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dash-table, .dash-table tbody, .dash-table tr, .dash-table td { display: block; }
  .dash-table thead { display: none; }
  .dash-table tr { border-bottom: 1px solid var(--border); padding: 10px 0; }
  .dash-table td { border-bottom: none; padding: 8px 14px; }
  .dash-actions { justify-content: flex-start; }
  .dash-db { grid-template-columns: 1fr; }
  .dash-db__actions { justify-content: flex-start; }
  .dash-db-selector { grid-template-columns: 1fr; }
  .dash-db-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dash-live-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
`

const STATUS_META: Record<ExperimentDraft['status'], { label: string; color: string }> = {
  draft: { label: 'Draft', color: '#aaaaaa' },
  published: { label: 'Published', color: '#3fb950' },
  paused: { label: 'Paused', color: '#f59e0b' },
  completed: { label: 'Completed', color: '#3ea6ff' },
}

function StatusBadge({ status }: { status: ExperimentDraft['status'] }) {
  const meta = STATUS_META[status]
  return (
    <span className="dash-status">
      <span className="dash-status__dot" style={{ background: meta.color }} />
      {meta.label}
    </span>
  )
}

function SyntheticRunProgress({ experiment }: { experiment: ExperimentDraft }) {
  const status = experiment.syntheticRunStatus ?? 'idle'
  const configuredTotal = experiment.syntheticPersonas.reduce((sum, persona) => sum + persona.runCount, 0)
  const total = Math.max(1, (experiment.syntheticRunTotal ?? 0) > 0 ? experiment.syntheticRunTotal! : configuredTotal)
  const completed = Math.min(total, Math.max(0, experiment.syntheticRunCompleted ?? 0))
  const percent = status === 'completed' ? 100 : Math.round((completed / total) * 100)
  const active = status === 'queued' || status === 'running'
  const label = status === 'idle'
    ? `Ready · 0/${total} persona runs`
    : status === 'queued'
      ? `Queued · 0/${total} persona runs`
      : status === 'running'
        ? `Running · ${completed}/${total} persona runs`
        : status === 'completed'
          ? `Completed · ${completed}/${total} persona runs`
          : `Failed · ${completed}/${total} persona runs`

  return (
    <div className="dash-run-progress">
      <div className="dash-run-progress__label">{label}</div>
      <div
        className="dash-run-progress__track"
        role="progressbar"
        aria-label={`Synthetic experiment ${status}`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={completed}
      >
        <div
          className={`dash-run-progress__fill${active ? ' active' : ''}${active && completed === 0 ? ' indeterminate' : ''}${status === 'failed' ? ' failed' : ''}`}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  )
}

const SYNTHETIC_CALL_LABELS: Record<ResearchSyntheticActivityCall['callType'], string> = {
  recommendation_choice: 'Choosing the next video',
  video_feedback: 'Giving feedback on a video',
  questionnaire: 'Answering the final questionnaire',
}

function liveDuration(milliseconds: number): string {
  if (milliseconds < 1_000) return `${milliseconds} ms`
  return `${(milliseconds / 1_000).toFixed(milliseconds < 10_000 ? 1 : 0)} s`
}

function SyntheticLivePanel({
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
  const status = activity?.status ?? target.syntheticRunStatus ?? 'idle'
  const active = status === 'queued' || status === 'running'
  const calls = activity?.calls ?? []
  const currentCall = calls.find((call) => call.status === 'running') ?? null
  const latestCall = currentCall ?? calls[0] ?? null
  const statusLabel = status === 'idle' ? 'Not started' : status

  return (
    <section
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
        <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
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

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function feedbackLabel(id: string): string {
  return FEEDBACK_OPTIONS.find((item) => item.id === id)?.label ?? id
}

const TABLE_META: Array<{ id: ExperimentTableName; label: string }> = [
  { id: 'videos', label: 'Videos' },
  { id: 'users', label: 'Users' },
  { id: 'interactions', label: 'Interactions' },
  { id: 'algorithms', label: 'Algorithms' },
  { id: 'feedbackQuestions', label: 'Feedback questions' },
  { id: 'questionnaireResponses', label: 'Questionnaire responses' },
  { id: 'syntheticLlmCalls', label: 'Synthetic LLM calls' },
]

const TABLE_COLUMNS: Record<ExperimentTableName, string[]> = {
  videos: [
    'experimentId',
    'videoId',
    'source',
    'sourceId',
    'title',
    'providerUrl',
    'url',
    'thumbnailUrl',
    'description',
    'channelTitle',
    'publishedAt',
    'durationSeconds',
    'viewCount',
    'likeCount',
    'commentCount',
    'tags',
    'enrichmentStatus',
    'enrichedAt',
    'enrichmentError',
    'datasetName',
    'position',
    'playable',
  ],
  users: ['experimentId', 'userId', 'source', 'profile', 'contactAgain', 'algorithmId', 'assignmentSource', 'joinedAt'],
  interactions: [
    'experimentId',
    'interactionId',
    'userId',
    'videoId',
    'eventType',
    'rating',
    'liked',
    'watchTimeMs',
    'algorithmId',
    'rank',
    'recommendationSetId',
    'recommendedVideoIds',
    'recommendationLatencyMs',
    'textFeedback',
    'createdAt',
    'source',
    'metadata',
  ],
  algorithms: ['experimentId', 'algorithmId', 'label', 'source', 'shared', 'trainBeforeStart', 'warmupInteractions'],
  feedbackQuestions: ['experimentId', 'questionId', 'text', 'type', 'position'],
  questionnaireResponses: [
    'experimentId',
    'participantId',
    'questionId',
    'questionText',
    'questionType',
    'answerText',
    'answerValue',
    'submissionId',
    'submittedAt',
  ],
  syntheticLlmCalls: [
    'experimentId',
    'callId',
    'participantId',
    'personaId',
    'personaName',
    'personaRun',
    'callType',
    'phase',
    'sequence',
    'attempt',
    'videoId',
    'recommendationSetId',
    'model',
    'systemPrompt',
    'userPrompt',
    'rawAnswer',
    'parsedAnswer',
    'status',
    'error',
    'latencyMs',
    'createdAt',
  ],
}

function valueLabel(value: unknown, column?: string): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const text = String(value)
  const limit = column === 'description'
    ? 180
    : ['metadataJson', 'metadata', 'systemPrompt', 'userPrompt', 'rawAnswer', 'parsedAnswer', 'error'].includes(column ?? '')
      ? 240
      : 0
  if (limit > 0 && text.length > limit) return `${text.slice(0, limit).trimEnd()}...`
  return text
}

function enrichmentLabel(summary: VideoEnrichmentSummary | null): string {
  if (!summary) return 'Video enrichment completed.'
  return `Scanned ${summary.scanned} videos: ${summary.enriched} complete, ${summary.partial} partial, ${summary.skipped} skipped, ${summary.failed} failed.`
}

export default function ResearcherDashboardPage() {
  const { user } = useAuth()
  const [experiments, setExperiments] = useState<ExperimentDraft[]>([])
  const [databaseOpen, setDatabaseOpen] = useState(false)
  const [showRawDatabase, setShowRawDatabase] = useState(false)
  const [selectedExperimentId, setSelectedExperimentId] = useState<string | null>(null)
  const [selectedTable, setSelectedTable] = useState<ExperimentTableName>('videos')
  const [selectedPage, setSelectedPage] = useState(1)
  const [selectedPageSize, setSelectedPageSize] = useState(DATABASE_PAGE_SIZE)
  const [databaseRevision, setDatabaseRevision] = useState(0)
  const [databaseLoading, setDatabaseLoading] = useState(false)
  const [databaseError, setDatabaseError] = useState<string | null>(null)
  const [sharedDatasets, setSharedDatasets] = useState<SharedResearchDatasetSummary[]>([])
  const [sharedLoading, setSharedLoading] = useState(false)
  const [sharedError, setSharedError] = useState<string | null>(null)
  const [sharedDatabase, setSharedDatabase] = useState<ExperimentDatabase | null>(null)
  const [sharedTable, setSharedTable] = useState<ExperimentTableName>('videos')
  const [sharedPage, setSharedPage] = useState(1)
  const [sharedPageSize, setSharedPageSize] = useState(DATABASE_PAGE_SIZE)
  const [sharedDatabaseLoading, setSharedDatabaseLoading] = useState(false)
  const [sharingExperimentId, setSharingExperimentId] = useState<string | null>(null)
  const [sharingError, setSharingError] = useState<string | null>(null)
  const [enrichingExperimentId, setEnrichingExperimentId] = useState<string | null>(null)
  const [enrichmentTarget, setEnrichmentTarget] = useState<ExperimentDraft | null>(null)
  const [enrichmentApiKey, setEnrichmentApiKey] = useState('')
  const [enrichmentMessage, setEnrichmentMessage] = useState<string | null>(null)
  const [syntheticRunTarget, setSyntheticRunTarget] = useState<ExperimentDraft | null>(null)
  const [syntheticRunApiKey, setSyntheticRunApiKey] = useState('')
  const [startingSyntheticExperimentId, setStartingSyntheticExperimentId] = useState<string | null>(null)
  const [syntheticRunDialogError, setSyntheticRunDialogError] = useState<string | null>(null)
  const [syntheticLiveTarget, setSyntheticLiveTarget] = useState<ExperimentDraft | null>(null)
  const [syntheticLiveActivity, setSyntheticLiveActivity] = useState<ResearchSyntheticActivity | null>(null)
  const [syntheticLiveLoading, setSyntheticLiveLoading] = useState(false)
  const [syntheticLiveError, setSyntheticLiveError] = useState<string | null>(null)
  const databasePreviewRef = useRef<HTMLElement | null>(null)
  const selectedTableRef = useRef<HTMLDivElement | null>(null)
  const sharedTableRef = useRef<HTMLDivElement | null>(null)
  const researcherId = user?.id ?? ''

  useEffect(() => {
    if (!user) return
    const currentUserId = user.id
    let cancelled = false
    setExperiments(loadExperiments(currentUserId))
    setSharedLoading(true)
    setSharedError(null)

    async function loadDashboard() {
      try {
        const items = await loadExperimentsFromBackend(currentUserId)
        if (!cancelled) setExperiments(items)
      } catch (error) {
        if (!cancelled) {
          setSharingError(error instanceof Error ? error.message : 'Could not sync shared experiments.')
        }
      }

      try {
        const page = await getSharedResearchDatasets()
        if (!cancelled) setSharedDatasets(page.items)
      } catch (error) {
        if (!cancelled) setSharedError(error instanceof Error ? error.message : 'Could not load shared datasets.')
      } finally {
        if (!cancelled) setSharedLoading(false)
      }
    }

    void loadDashboard()
    return () => {
      cancelled = true
    }
  }, [user])

  const syntheticRunsActive = experiments.some(
    (experiment) => experiment.syntheticRunStatus === 'queued' || experiment.syntheticRunStatus === 'running',
  )

  useEffect(() => {
    if (!user || !syntheticRunsActive) return
    let cancelled = false
    const timer = window.setInterval(() => {
      loadExperimentsFromBackend(user.id)
        .then((items) => {
          if (!cancelled) setExperiments(items)
        })
        .catch(() => {
          /* The next poll retries transient status failures. */
        })
    }, 3_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [syntheticRunsActive, user])

  useEffect(() => {
    if (!syntheticLiveTarget) return
    const experimentId = syntheticLiveTarget.id
    let cancelled = false
    let timer: number | undefined
    setSyntheticLiveLoading(true)
    setSyntheticLiveError(null)

    async function refreshActivity() {
      try {
        const activity = await getResearchSyntheticActivity(experimentId)
        if (!cancelled) {
          setSyntheticLiveActivity(activity)
          setSyntheticLiveError(null)
        }
      } catch (error) {
        if (!cancelled) {
          setSyntheticLiveError(error instanceof Error ? error.message : 'Could not load live bot activity.')
        }
      } finally {
        if (!cancelled) {
          setSyntheticLiveLoading(false)
          timer = window.setTimeout(refreshActivity, 2_000)
        }
      }
    }

    void refreshActivity()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [syntheticLiveTarget])

  useEffect(() => {
    if (experiments.length === 0) {
      setSelectedExperimentId(null)
      setDatabaseOpen(false)
      return
    }
    if (selectedExperimentId && !experiments.some((experiment) => experiment.id === selectedExperimentId)) {
      setSelectedExperimentId(null)
      setDatabaseOpen(false)
    }
  }, [experiments, selectedExperimentId])

  useEffect(() => {
    if (!databaseOpen || !selectedExperimentId) return
    window.requestAnimationFrame(() => {
      databasePreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }, [databaseOpen, selectedExperimentId])

  const stats = useMemo(() => {
    const active = experiments.filter((item) => item.status === 'published').length
    const participants = experiments.reduce((sum, item) => sum + item.participantCount, 0)
    const sharedData = experiments.filter((item) => item.shareData).length
    const sharedAlgorithms = experiments.filter((item) => item.shareAlgorithm).length
    return { active, participants, sharedData, sharedAlgorithms }
  }, [experiments])

  const selectedExperiment = experiments.find((experiment) => experiment.id === selectedExperimentId) ?? null
  const selectedDatabase = databaseOpen && selectedExperiment ? loadExperimentDatabase(selectedExperiment) : null
  const selectedRows = selectedDatabase ? experimentTableRows(selectedDatabase, selectedTable) : []
  const sharedRows = sharedDatabase ? experimentTableRows(sharedDatabase, sharedTable) : []
  const selectedPagination = paginateDatabaseRows(selectedRows, selectedPage, selectedPageSize)
  const sharedPagination = paginateDatabaseRows(sharedRows, sharedPage, sharedPageSize)

  function moveToDatabasePage(page: number, setPage: (nextPage: number) => void, target: HTMLDivElement | null) {
    setPage(page)
    window.requestAnimationFrame(() => target?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  function changeSelectedPageSize(pageSize: number) {
    setSelectedPageSize(pageSize)
    moveToDatabasePage(1, setSelectedPage, selectedTableRef.current)
  }

  function changeSharedPageSize(pageSize: number) {
    setSharedPageSize(pageSize)
    moveToDatabasePage(1, setSharedPage, sharedTableRef.current)
  }

  async function toggleShare(id: string, key: 'shareData' | 'shareAlgorithm', value: boolean) {
    if (!researcherId) return
    setSharingExperimentId(id)
    setSharingError(null)
    try {
      const updated = await updateExperiment(researcherId, id, { [key]: value })
      if (!updated) throw new Error('Experiment not found in this browser.')
      setExperiments((items) => items.map((item) => (item.id === id ? updated : item)))
      if (key === 'shareData') {
        const page = await getSharedResearchDatasets()
        setSharedDatasets(page.items)
      }
    } catch (error) {
      setSharingError(error instanceof Error ? error.message : 'Could not update dataset sharing.')
    } finally {
      setSharingExperimentId(null)
    }
  }

  function toggleDataSharing(experiment: ExperimentDraft) {
    void toggleShare(experiment.id, 'shareData', !experiment.shareData)
  }

  function removeExperiment(experiment: ExperimentDraft) {
    const ok = window.confirm(`Delete "${experiment.name}"? This removes the local experiment definition from this browser.`)
    if (!ok) return
    if (!researcherId) return
    deleteExperiment(researcherId, experiment.id)
    if (selectedExperimentId === experiment.id) {
      setSelectedExperimentId(null)
      setDatabaseOpen(false)
      setShowRawDatabase(false)
    }
    setExperiments((items) => items.filter((item) => item.id !== experiment.id))
  }

  function exportDatabaseJson() {
    if (!selectedDatabase) return
    downloadText(`${selectedDatabase.experiment.code.toLowerCase()}-database.json`, experimentDatabaseJson(selectedDatabase), 'application/json')
  }

  function exportTableCsv() {
    if (!selectedDatabase) return
    downloadText(
      `${selectedDatabase.experiment.code.toLowerCase()}-${selectedTable}.csv`,
      recordsToCsv(selectedRows, TABLE_COLUMNS[selectedTable]),
      'text/csv',
    )
  }

  function viewDatabase(experiment: ExperimentDraft) {
    setSelectedExperimentId(experiment.id)
    setSelectedTable('videos')
    setSelectedPage(1)
    setShowRawDatabase(false)
    setDatabaseError(null)
    setEnrichmentMessage(null)
    setDatabaseOpen(true)
    setDatabaseRevision((value) => value + 1)
    setDatabaseLoading(true)
    loadExperimentDatabaseFromBackend(experiment)
      .then(() => setDatabaseRevision((value) => value + 1))
      .catch((err: unknown) => {
        setDatabaseError(err instanceof Error ? err.message : 'Could not load the central experiment database.')
      })
      .finally(() => setDatabaseLoading(false))
  }

  function openEnrichmentDialog(experiment: ExperimentDraft) {
    setSelectedExperimentId(experiment.id)
    setSelectedTable('videos')
    setSelectedPage(1)
    setShowRawDatabase(false)
    setDatabaseError(null)
    setEnrichmentMessage(null)
    setDatabaseOpen(true)
    setEnrichmentApiKey('')
    setEnrichmentTarget(experiment)
  }

  function closeEnrichmentDialog() {
    if (enrichingExperimentId) return
    setEnrichmentTarget(null)
    setEnrichmentApiKey('')
  }

  function enrichVideos(experiment: ExperimentDraft, youtubeApiKey: string) {
    if (enrichingExperimentId) return
    setSelectedExperimentId(experiment.id)
    setSelectedTable('videos')
    setSelectedPage(1)
    setShowRawDatabase(false)
    setDatabaseError(null)
    setEnrichmentMessage(null)
    setDatabaseOpen(true)
    setEnrichingExperimentId(experiment.id)
    enrichExperimentVideosFromBackend(experiment, youtubeApiKey)
      .then((summary) => {
        setDatabaseRevision((value) => value + 1)
        setEnrichmentMessage(enrichmentLabel(summary))
      })
      .catch((err: unknown) => {
        setDatabaseError(err instanceof Error ? err.message : 'Could not enrich the video table.')
      })
      .finally(() => {
        setEnrichingExperimentId(null)
        setEnrichmentTarget(null)
        setEnrichmentApiKey('')
      })
  }

  function openSyntheticRunDialog(experiment: ExperimentDraft) {
    setSyntheticRunTarget(experiment)
    setSyntheticRunApiKey('')
    setSyntheticRunDialogError(null)
  }

  function openSyntheticLiveActivity(experiment: ExperimentDraft) {
    setSyntheticLiveTarget(experiment)
    setSyntheticLiveActivity(null)
    setSyntheticLiveError(null)
    setSyntheticLiveLoading(true)
  }

  function closeSyntheticLiveActivity() {
    setSyntheticLiveTarget(null)
    setSyntheticLiveActivity(null)
    setSyntheticLiveError(null)
    setSyntheticLiveLoading(false)
  }

  function closeSyntheticRunDialog() {
    if (startingSyntheticExperimentId) return
    setSyntheticRunTarget(null)
    setSyntheticRunApiKey('')
    setSyntheticRunDialogError(null)
  }

  async function runSyntheticExperiment(experiment: ExperimentDraft) {
    if (startingSyntheticExperimentId) return
    setStartingSyntheticExperimentId(experiment.id)
    setSyntheticRunDialogError(null)
    try {
      await startResearchSyntheticRuns(experiment.id, syntheticRunApiKey.trim())
      setExperiments((items) => items.map((item) => item.id === experiment.id
        ? {
            ...item,
            syntheticRunStatus: 'queued',
            syntheticRunCompleted: 0,
            syntheticRunError: '',
          }
        : item))
      openSyntheticLiveActivity({
        ...experiment,
        syntheticRunStatus: 'queued',
        syntheticRunCompleted: 0,
        syntheticRunError: '',
      })
      setSyntheticRunTarget(null)
      setSyntheticRunApiKey('')
    } catch (error) {
      setSyntheticRunDialogError(error instanceof Error ? error.message : 'Could not start the synthetic experiment.')
    } finally {
      setStartingSyntheticExperimentId(null)
    }
  }

  function viewSharedDataset(dataset: SharedResearchDatasetSummary) {
    setSharedTable('videos')
    setSharedPage(1)
    setSharedDatabase(null)
    setSharedError(null)
    setSharedDatabaseLoading(true)
    getSharedResearchDatasetDatabase(dataset.id)
      .then((payload) => {
        if (isExperimentDatabase(payload.database)) setSharedDatabase(payload.database)
      })
      .catch((err: unknown) => {
        setSharedError(err instanceof Error ? err.message : 'Could not load the shared database.')
      })
      .finally(() => setSharedDatabaseLoading(false))
  }

  return (
    <div className="dash-page">
      <style>{PAGE_CSS}</style>
      <div className="dash-head">
        <div>
          <h1>Researcher dashboard</h1>
          <p>{user ? `${user.displayName}'s private experiment workspace` : 'Private experiment workspace'}</p>
        </div>
        <Link to="/researcher/experiments/new" className="btn btn-primary">
          Create new experiment
        </Link>
      </div>

      <div className="dash-stats" aria-label="Experiment summary">
        <div className="dash-stat">
          <span>Experiments</span>
          <strong>{experiments.length}</strong>
        </div>
        <div className="dash-stat">
          <span>Published</span>
          <strong>{stats.active}</strong>
        </div>
        <div className="dash-stat">
          <span>Participants</span>
          <strong>{stats.participants}</strong>
        </div>
        <div className="dash-stat">
          <span>Shared assets</span>
          <strong>{stats.sharedData + stats.sharedAlgorithms}</strong>
        </div>
      </div>

      <section className="dash-db" aria-label="Research database access">
        <div>
          <h2>Experiment databases</h2>
          <p>
            Each experiment owned by {user?.displayName ?? 'the signed-in researcher'} has its own private database with
            separate videos, users, interactions, algorithms, and feedback-question tables.
          </p>
        </div>
      </section>

      {selectedDatabase && (
        <section key={databaseRevision} ref={databasePreviewRef} className="dash-db-view" aria-label="Research database viewer">
          <div className="dash-db-toolbar">
            <div>
              <h2>{selectedDatabase.experiment.name} database</h2>
              <p>
                Code {selectedDatabase.experiment.code}. Participants can only access published experiments by code;
                these table views remain in the researcher dashboard.
              </p>
            </div>
            <div className="dash-db__actions">
              {selectedExperiment && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => openEnrichmentDialog(selectedExperiment)}
                  disabled={Boolean(enrichingExperimentId)}
                >
                  {enrichingExperimentId === selectedExperiment.id ? 'Enriching...' : 'Enrich videos'}
                </button>
              )}
              <button type="button" className="btn" onClick={exportDatabaseJson}>
                Export database JSON
              </button>
              <button type="button" className="btn" onClick={exportTableCsv}>
                Export table CSV
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setShowRawDatabase((open) => !open)}>
                {showRawDatabase ? 'Hide raw JSON' : 'Show raw JSON'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setDatabaseOpen(false)
                  setShowRawDatabase(false)
                }}
              >
                Close
              </button>
            </div>
          </div>
          <div className="dash-db-selector" aria-label="Select experiment database">
            <label htmlFor="research-database-select">Study database</label>
            <select
              id="research-database-select"
              value={selectedDatabase.experiment.id}
              onChange={(event) => {
                  setSelectedExperimentId(event.target.value)
                  setSelectedPage(1)
                  setShowRawDatabase(false)
              }}
            >
              {experiments.map((experiment) => (
                <option key={experiment.id} value={experiment.id}>
                  {experiment.name} — {experiment.code}
                </option>
              ))}
            </select>
          </div>
          <p>
            Select a study database, inspect its tables, and export either the complete database or the active table.
            Impression rows in <code>interactions</code> include the recommendation videos shown at that moment.
          </p>
          {databaseLoading && <p>Loading central database...</p>}
          {databaseError && <div className="form-error" role="alert">{databaseError}</div>}
          {enrichmentMessage && <div className="dash-db-empty" style={{ marginBottom: 14 }}>{enrichmentMessage}</div>}
          <div className="dash-db-grid" aria-label="Database counts">
            <div className="dash-db-card"><span>videos</span><strong>{selectedDatabase.videos.length}</strong></div>
            <div className="dash-db-card"><span>users</span><strong>{selectedDatabase.users.length}</strong></div>
            <div className="dash-db-card"><span>interactions</span><strong>{selectedDatabase.interactions.length}</strong></div>
            <div className="dash-db-card"><span>algorithms</span><strong>{selectedDatabase.algorithms.length}</strong></div>
            <div className="dash-db-card"><span>feedback questions</span><strong>{selectedDatabase.feedbackQuestions.length}</strong></div>
            <div className="dash-db-card"><span>questionnaire responses</span><strong>{selectedDatabase.questionnaireResponses.length}</strong></div>
            <div className="dash-db-card"><span>synthetic LLM calls</span><strong>{selectedDatabase.syntheticLlmCalls.length}</strong></div>
          </div>
          <div className="dash-db-tabs" role="tablist" aria-label="Experiment database tables">
            {TABLE_META.map((table) => (
              <button
                key={table.id}
                type="button"
                role="tab"
                aria-selected={selectedTable === table.id}
                className={selectedTable === table.id ? 'btn dash-db-tab active' : 'btn dash-db-tab'}
                onClick={() => {
                  setSelectedTable(table.id)
                  setSelectedPage(1)
                }}
              >
                {table.label}
                <span className="dash-db-tab-count">
                  {experimentTableRows(selectedDatabase, table.id).length}
                </span>
              </button>
            ))}
          </div>
          {selectedRows.length === 0 ? (
            <div className="dash-db-empty">No rows yet in <code>{selectedTable}</code> for this experiment.</div>
          ) : (
            <div ref={selectedTableRef} className="dash-db-table-section">
              <DatabasePagination
                pagination={selectedPagination}
                onPageChange={(page) => moveToDatabasePage(page, setSelectedPage, selectedTableRef.current)}
                onPageSizeChange={changeSelectedPageSize}
                label={`${selectedTable} table top pagination`}
              />
              <div className="dash-db-table-wrap">
                <table className="dash-db-table">
                  <thead>
                    <tr>
                      {TABLE_COLUMNS[selectedTable].map((column) => <th key={column}>{column}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedPagination.rows.map((row, index) => (
                      <tr key={selectedPagination.start + index}>
                        {TABLE_COLUMNS[selectedTable].map((column) => (
                          <td key={column}><code>{valueLabel(row[column], column)}</code></td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <DatabasePagination
                pagination={selectedPagination}
                onPageChange={(page) => moveToDatabasePage(page, setSelectedPage, selectedTableRef.current)}
                onPageSizeChange={changeSelectedPageSize}
                label={`${selectedTable} table bottom pagination`}
              />
            </div>
          )}
          {showRawDatabase && <pre className="dash-json">{experimentDatabaseJson(selectedDatabase)}</pre>}
        </section>
      )}

      <section className="dash-db-view" aria-label="Shared research library">
        <div className="dash-db-toolbar">
          <div>
            <h2>Shared research library</h2>
            <p>
              Experiments marked as shared are available here as anonymized datasets for signed-in researchers.
              Participant IDs are replaced and private profile/contact fields are removed.
            </p>
          </div>
        </div>
        {sharedLoading ? (
          <div className="dash-db-empty">Loading shared datasets...</div>
        ) : sharedError ? (
          <div className="form-error" role="alert">{sharedError}</div>
        ) : sharedDatasets.length === 0 ? (
          <div className="dash-db-empty">No shared research datasets yet.</div>
        ) : (
          <div className="dash-shared-list">
            {sharedDatasets.map((dataset) => (
              <div key={dataset.id} className="dash-shared-row">
                <div>
                  <strong>{dataset.name}</strong>
                  <span>
                    {dataset.ownerDisplayName} | {dataset.videoCount} videos | {dataset.userCount} users | {dataset.interactionCount} interactions
                  </span>
                </div>
                <button type="button" className="btn" onClick={() => viewSharedDataset(dataset)}>
                  View shared data
                </button>
              </div>
            ))}
          </div>
        )}

        {sharedDatabaseLoading && <div className="dash-db-empty" style={{ marginTop: 14 }}>Loading shared database...</div>}
        {sharedDatabase && (
          <div style={{ marginTop: 16 }}>
            <div className="dash-db-toolbar">
              <div>
                <h2>{sharedDatabase.experiment.name} shared database</h2>
                <p>This preview is anonymized and read-only.</p>
              </div>
              <button type="button" className="btn btn-ghost" onClick={() => setSharedDatabase(null)}>Close</button>
            </div>
            <div className="dash-db-grid" aria-label="Shared database counts">
              <div className="dash-db-card"><span>videos</span><strong>{sharedDatabase.videos.length}</strong></div>
              <div className="dash-db-card"><span>users</span><strong>{sharedDatabase.users.length}</strong></div>
              <div className="dash-db-card"><span>interactions</span><strong>{sharedDatabase.interactions.length}</strong></div>
              <div className="dash-db-card"><span>algorithms</span><strong>{sharedDatabase.algorithms.length}</strong></div>
              <div className="dash-db-card"><span>feedback questions</span><strong>{sharedDatabase.feedbackQuestions.length}</strong></div>
              <div className="dash-db-card"><span>questionnaire responses</span><strong>{sharedDatabase.questionnaireResponses.length}</strong></div>
            </div>
            <div className="dash-db-tabs" role="tablist" aria-label="Shared database tables">
              {TABLE_META.map((table) => (
                <button
                  key={table.id}
                  type="button"
                  role="tab"
                  aria-selected={sharedTable === table.id}
                  className={sharedTable === table.id ? 'btn dash-db-tab active' : 'btn dash-db-tab'}
                  onClick={() => {
                    setSharedTable(table.id)
                    setSharedPage(1)
                  }}
                >
                  {table.label}
                  <span className="dash-db-tab-count">
                    {experimentTableRows(sharedDatabase, table.id).length}
                  </span>
                </button>
              ))}
            </div>
            {sharedRows.length === 0 ? (
              <div className="dash-db-empty">No rows in <code>{sharedTable}</code> for this shared dataset.</div>
            ) : (
              <div ref={sharedTableRef} className="dash-db-table-section">
                <DatabasePagination
                  pagination={sharedPagination}
                  onPageChange={(page) => moveToDatabasePage(page, setSharedPage, sharedTableRef.current)}
                  onPageSizeChange={changeSharedPageSize}
                  label={`${sharedTable} shared table top pagination`}
                />
                <div className="dash-db-table-wrap">
                  <table className="dash-db-table">
                    <thead>
                      <tr>
                        {TABLE_COLUMNS[sharedTable].map((column) => <th key={column}>{column}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {sharedPagination.rows.map((row, index) => (
                        <tr key={sharedPagination.start + index}>
                          {TABLE_COLUMNS[sharedTable].map((column) => (
                            <td key={column}><code>{valueLabel(row[column], column)}</code></td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <DatabasePagination
                  pagination={sharedPagination}
                  onPageChange={(page) => moveToDatabasePage(page, setSharedPage, sharedTableRef.current)}
                  onPageSizeChange={changeSharedPageSize}
                  label={`${sharedTable} shared table bottom pagination`}
                />
              </div>
            )}
          </div>
        )}
      </section>

      {experiments.length === 0 ? (
        <div className="dash-empty">
          <h2 style={{ fontSize: 20, fontWeight: 600, marginBottom: 8 }}>No experiments yet</h2>
          <p className="muted" style={{ marginBottom: 18 }}>Create a study to configure datasets, algorithms, participant feedback, and preview mode.</p>
          <Link to="/researcher/experiments/new" className="btn btn-primary">Create new experiment</Link>
        </div>
      ) : (
        <>
          {sharingError && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{sharingError}</div>}
          <table className="dash-table">
          <thead>
            <tr>
              <th>Experiment</th>
              <th>Status</th>
              <th>Participants</th>
              <th>Study setup</th>
              <th>Feedback</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {experiments.map((experiment) => (
              <tr key={experiment.id}>
                <td>
                  <div className="dash-name">{experiment.name}</div>
                  <div className="dash-code">Code {experiment.code}</div>
                  <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                    {experiment.experimentPurpose === 'training'
                      ? 'Algorithm training data'
                      : 'Recommender-system evaluation'}
                  </div>
                </td>
                <td><StatusBadge status={experiment.status} /></td>
                <td>
                  {experiment.participantMode === 'synthetic' ? (
                    <SyntheticRunProgress experiment={experiment} />
                  ) : (
                    <>
                      <div>{experiment.participantCount}</div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {experiment.participantMode === 'emailInvites' ? 'Verified email invites' : 'Study-code access'}
                      </div>
                    </>
                  )}
                  {experiment.participantMode === 'synthetic' && experiment.syntheticRunStatus === 'failed' && (
                    <div className="form-error" style={{ marginTop: 6 }}>
                      {experiment.syntheticRunError || 'Synthetic run failed.'}
                    </div>
                  )}
                </td>
                <td>
                  {experiment.experimentPurpose === 'training' ? (
                    <div>
                      {experiment.trainingVideoSelection === 'predefined'
                        ? 'Predefined video sequence'
                        : 'Randomized video sample'}
                    </div>
                  ) : (
                    <div>
                      {experimentAlgorithmIds(experiment).length} algorithm{experimentAlgorithmIds(experiment).length === 1 ? '' : 's'}
                    </div>
                  )}
                  <div className="muted" style={{ fontSize: 12 }}>{experiment.videoFormat === 'short' ? 'Shorts interface' : 'Long-video interface'}</div>
                  {experiment.experimentPurpose === 'recommender' && (
                    <div className="muted" style={{ fontSize: 12 }}>
                      {effectiveAlgorithmAssignmentMode(experiment) === 'manual' ? 'Manual assignment' : 'Round-robin assignment'}
                    </div>
                  )}
                </td>
                <td>
                  <div className="dash-feedback">
                    {experiment.feedbackTypes.map((type) => <span key={type}>{feedbackLabel(type)}</span>)}
                  </div>
                  {experiment.shareData && <div className="dash-share-note">Shared in library</div>}
                </td>
                <td>
                  <div>{formatDate(experiment.updatedAt)}</div>
                  <div className="dash-actions" style={{ marginTop: 8 }}>
                    {experiment.participantMode === 'synthetic' && (
                      <>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => openSyntheticRunDialog(experiment)}
                          disabled={experiment.syntheticRunStatus === 'queued' || experiment.syntheticRunStatus === 'running' || Boolean(startingSyntheticExperimentId)}
                        >
                          {experiment.syntheticRunStatus === 'queued' || experiment.syntheticRunStatus === 'running'
                            ? 'Running...'
                            : experiment.syntheticRunStatus === 'idle'
                              ? 'Run experiment'
                              : 'Re-run experiment'}
                        </button>
                        <button type="button" className="btn" onClick={() => openSyntheticLiveActivity(experiment)}>
                          View live activity
                        </button>
                      </>
                    )}
                    <Link to={`/experiment/${experiment.code}?preview=1`} className="btn">Preview</Link>
                    <Link to={`/researcher/experiments/${experiment.id}/edit`} className="btn btn-primary">
                      {experiment.status === 'draft' ? 'Continue setup' : 'Edit'}
                    </Link>
                    <button type="button" className="btn" onClick={() => viewDatabase(experiment)}>View database</button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => openEnrichmentDialog(experiment)}
                      disabled={Boolean(enrichingExperimentId)}
                    >
                      {enrichingExperimentId === experiment.id ? 'Enriching...' : 'Enrich videos'}
                    </button>
                    <button
                      type="button"
                      className={experiment.shareData ? 'btn btn-ghost' : 'btn'}
                      onClick={() => toggleDataSharing(experiment)}
                      disabled={sharingExperimentId === experiment.id}
                    >
                      {sharingExperimentId === experiment.id
                        ? (experiment.shareData ? 'Unsharing...' : 'Sharing...')
                        : (experiment.shareData ? 'Unshare data' : 'Share data')}
                    </button>
                    <Link to="/researcher/experiments/new" className="btn btn-ghost">New setup</Link>
                    <button type="button" className="btn btn-danger" onClick={() => removeExperiment(experiment)}>Delete</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          </table>
        </>
      )}
      {syntheticLiveTarget && (
        <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeSyntheticLiveActivity}>
          <SyntheticLivePanel
            target={syntheticLiveTarget}
            activity={syntheticLiveActivity}
            loading={syntheticLiveLoading}
            error={syntheticLiveError}
            onClose={closeSyntheticLiveActivity}
          />
        </div>
      )}
      {enrichmentTarget && (
        <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeEnrichmentDialog}>
          <form
            className="dash-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="enrichment-title"
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault()
              enrichVideos(enrichmentTarget, enrichmentApiKey)
            }}
          >
            <h2 id="enrichment-title">Enrich {enrichmentTarget.name}</h2>
            <p>Use a YouTube Data API key for this enrichment run. The key is sent once and is not saved in the experiment database.</p>
            <div className="dash-field">
              <label htmlFor="youtube-api-key">YouTube API key</label>
              <input
                id="youtube-api-key"
                type="password"
                value={enrichmentApiKey}
                onChange={(event) => setEnrichmentApiKey(event.target.value)}
                autoComplete="off"
                placeholder="Optional when the backend has YOUTUBE_API_KEY"
                disabled={Boolean(enrichingExperimentId)}
              />
            </div>
            <div className="dash-modal-actions">
              <button type="button" className="btn btn-ghost" onClick={closeEnrichmentDialog} disabled={Boolean(enrichingExperimentId)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={Boolean(enrichingExperimentId)}>
                {enrichingExperimentId === enrichmentTarget.id ? 'Enriching...' : 'Enrich videos'}
              </button>
            </div>
          </form>
        </div>
      )}
      {syntheticRunTarget && (
        <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeSyntheticRunDialog}>
          <form
            className="dash-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="synthetic-run-title"
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault()
              void runSyntheticExperiment(syntheticRunTarget)
            }}
          >
            <h2 id="synthetic-run-title">
              {syntheticRunTarget.syntheticRunStatus === 'idle' ? 'Run' : 'Re-run'} {syntheticRunTarget.name}
            </h2>
            <p>
              This starts {syntheticRunTarget.syntheticRunTotal || syntheticRunTarget.syntheticPersonas.reduce((sum, persona) => sum + persona.runCount, 0)} LLM-driven run(s).
              Re-running replaces the previous synthetic interactions, questionnaire answers, and LLM-call audit for this experiment. OpenRouter usage charges may apply.
            </p>
            <div className="dash-field">
              <label htmlFor="openrouter-run-api-key">OpenRouter API key</label>
              <input
                id="openrouter-run-api-key"
                type="password"
                value={syntheticRunApiKey}
                onChange={(event) => setSyntheticRunApiKey(event.target.value)}
                autoComplete="off"
                placeholder="Optional when the backend has OPENROUTER_API_KEY"
                disabled={Boolean(startingSyntheticExperimentId)}
              />
            </div>
            {syntheticRunDialogError && <div className="form-error" role="alert">{syntheticRunDialogError}</div>}
            <div className="dash-modal-actions">
              <button type="button" className="btn btn-ghost" onClick={closeSyntheticRunDialog} disabled={Boolean(startingSyntheticExperimentId)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={Boolean(startingSyntheticExperimentId)}>
                {startingSyntheticExperimentId === syntheticRunTarget.id
                  ? 'Starting...'
                  : syntheticRunTarget.syntheticRunStatus === 'idle' ? 'Run experiment' : 'Re-run experiment'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
