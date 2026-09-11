import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { getSharedResearchDatasetDatabase, getSharedResearchDatasets } from '../api/endpoints.ts'
import type { SharedResearchDatasetSummary } from '../api/types.ts'
import DatabasePagination from '../components/DatabasePagination.tsx'
import { DATABASE_PAGE_SIZE, paginateDatabaseRows } from '../lib/databasePagination.ts'
import { downloadText } from '../lib/download.ts'
import {
  experimentDatabaseJson,
  experimentTableRows,
  isExperimentDatabase,
  recordsToCsv,
  type ExperimentDatabase,
  type ExperimentTableName,
} from '../lib/experiments.ts'

const PAGE_CSS = `
.datasets-page { max-width: 1180px; margin: 0 auto; padding: 28px 0 56px; }
.datasets-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.datasets-head h1 { font-size: 30px; line-height: 1.1; font-weight: 650; }
.datasets-head p { color: var(--text-2); margin-top: 8px; line-height: 1.5; max-width: 700px; }
.datasets-list { display: grid; gap: 10px; }
.datasets-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 14px; align-items: center; padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.datasets-row h2 { font-size: 17px; font-weight: 650; overflow-wrap: anywhere; }
.datasets-row p { color: var(--text-2); margin-top: 5px; font-size: 13px; }
.datasets-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.datasets-meta { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.datasets-meta span { display: inline-flex; align-items: center; min-height: 26px; padding: 0 8px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 12px; }
.datasets-preview { margin-top: 20px; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.datasets-toolbar { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.datasets-toolbar h2 { font-size: 20px; font-weight: 650; }
.datasets-toolbar p { color: var(--text-2); margin-top: 5px; }
.datasets-toolbar__actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.datasets-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 14px; }
.datasets-count { padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.datasets-count span { display: block; color: var(--text-2); font-size: 12px; }
.datasets-count strong { display: block; margin-top: 3px; font-size: 18px; }
.datasets-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; }
.datasets-tab { display: inline-flex; align-items: center; gap: 7px; }
.datasets-tab.active { background: var(--text); color: var(--bg); }
.datasets-tab-count { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; height: 20px; padding: 0 6px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 11px; }
.datasets-tab.active .datasets-tab-count { background: color-mix(in srgb, var(--bg) 18%, transparent); color: inherit; }
.datasets-table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; }
.datasets-table { width: max-content; min-width: 1500px; border-collapse: collapse; background: var(--bg-input); }
.datasets-table th, .datasets-table td { min-width: 180px; max-width: 360px; padding: 10px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
.datasets-table th { color: var(--text-2); font-size: 12px; font-weight: 500; background: var(--chip); }
.datasets-table tr:last-child td { border-bottom: none; }
.datasets-table code { display: block; color: var(--text-2); overflow-wrap: anywhere; white-space: pre-wrap; }
.datasets-table-section > .database-pagination:first-child { margin: 0 0 12px; }
.datasets-empty { padding: 28px; color: var(--text-2); border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); text-align: center; }
@media (max-width: 720px) {
  .datasets-head, .datasets-row { grid-template-columns: 1fr; align-items: start; }
}
`

const TABLE_META: Array<{ id: ExperimentTableName; label: string }> = [
  { id: 'videos', label: 'Videos' },
  { id: 'users', label: 'Users' },
  { id: 'interactions', label: 'Interactions' },
  { id: 'algorithms', label: 'Algorithms' },
  { id: 'feedbackQuestions', label: 'Feedback questions' },
  { id: 'questionnaireResponses', label: 'Questionnaire responses' },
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
  // Synthetic LLM audit rows are intentionally owner-only and therefore do
  // not appear in the public table selector.
  syntheticLlmCalls: [],
}

function valueLabel(value: unknown, column?: string): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const text = String(value)
  const limit = column === 'description' ? 180 : column === 'metadataJson' || column === 'metadata' ? 240 : 0
  if (limit > 0 && text.length > limit) return `${text.slice(0, limit).trimEnd()}...`
  return text
}

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

async function loadPublicDatabase(id: string): Promise<ExperimentDatabase> {
  const payload = await getSharedResearchDatasetDatabase(id)
  if (!isExperimentDatabase(payload.database)) throw new Error('The public dataset response is invalid.')
  return payload.database
}

export default function PublicDatasetsPage() {
  const [datasets, setDatasets] = useState<SharedResearchDatasetSummary[]>([])
  const [selectedDatabase, setSelectedDatabase] = useState<ExperimentDatabase | null>(null)
  const [selectedTable, setSelectedTable] = useState<ExperimentTableName>('videos')
  const [selectedPage, setSelectedPage] = useState(1)
  const [selectedPageSize, setSelectedPageSize] = useState(DATABASE_PAGE_SIZE)
  const [loading, setLoading] = useState(true)
  const [databaseLoading, setDatabaseLoading] = useState(false)
  const [downloadingDatasetId, setDownloadingDatasetId] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const tableRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    getSharedResearchDatasets()
      .then((page) => {
        if (!cancelled) setDatasets(page.items)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load public datasets.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  function openDataset(dataset: SharedResearchDatasetSummary) {
    setSelectedTable('videos')
    setSelectedPage(1)
    setSelectedDatabase(null)
    setDatabaseLoading(true)
    setError(null)
    loadPublicDatabase(dataset.id)
      .then(setSelectedDatabase)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Could not load this public dataset.')
      })
      .finally(() => setDatabaseLoading(false))
  }

  async function downloadDataset(dataset: SharedResearchDatasetSummary) {
    setDownloadingDatasetId(dataset.id)
    setDownloadError(null)
    try {
      const database = selectedDatabase?.experiment.id === dataset.id
        ? selectedDatabase
        : await loadPublicDatabase(dataset.id)
      downloadText(
        `${dataset.code.toLowerCase()}-dataset.json`,
        experimentDatabaseJson(database),
        'application/json;charset=utf-8',
      )
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Could not download this public dataset.')
    } finally {
      setDownloadingDatasetId(null)
    }
  }

  function downloadSelectedDatabase() {
    if (!selectedDatabase) return
    downloadText(
      `${selectedDatabase.experiment.code.toLowerCase()}-dataset.json`,
      experimentDatabaseJson(selectedDatabase),
      'application/json;charset=utf-8',
    )
  }

  function downloadSelectedTable() {
    if (!selectedDatabase) return
    downloadText(
      `${selectedDatabase.experiment.code.toLowerCase()}-${selectedTable}.csv`,
      recordsToCsv(rows, TABLE_COLUMNS[selectedTable]),
      'text/csv;charset=utf-8',
    )
  }

  const rows = selectedDatabase ? experimentTableRows(selectedDatabase, selectedTable) : []
  const pagination = paginateDatabaseRows(rows, selectedPage, selectedPageSize)

  function moveToPage(page: number) {
    setSelectedPage(page)
    window.requestAnimationFrame(() => tableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  function changePageSize(pageSize: number) {
    setSelectedPageSize(pageSize)
    moveToPage(1)
  }

  return (
    <div className="datasets-page">
      <style>{PAGE_CSS}</style>
      <div className="datasets-head">
        <div>
          <h1>Public available datasets</h1>
          <p>Browse anonymized experiment datasets shared by researchers for reuse and comparison.</p>
        </div>
        <Link to="/" className="btn">Home</Link>
      </div>

      {loading ? (
        <div className="datasets-empty">Loading public datasets...</div>
      ) : error ? (
        <div className="form-error" role="alert">{error}</div>
      ) : datasets.length === 0 ? (
        <div className="datasets-empty">No public datasets are available yet.</div>
      ) : (
        <>
          {downloadError && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{downloadError}</div>}
          <div className="datasets-list">
            {datasets.map((dataset) => (
              <div key={dataset.id} className="datasets-row">
                <div>
                  <h2>{dataset.name}</h2>
                  <p>{dataset.datasetName || 'Shared experiment dataset'} | {dataset.ownerDisplayName} | Updated {formatDate(dataset.updatedAt)}</p>
                  <div className="datasets-meta">
                    <span>{dataset.videoCount} videos</span>
                    <span>{dataset.userCount} users</span>
                    <span>{dataset.interactionCount} interactions</span>
                    <span>{dataset.algorithmCount} algorithms</span>
                    <span>{dataset.videoFormat}</span>
                  </div>
                </div>
                <div className="datasets-actions">
                  <button type="button" className="btn btn-primary" onClick={() => openDataset(dataset)}>
                    View dataset
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={downloadingDatasetId === dataset.id}
                    onClick={() => void downloadDataset(dataset)}
                  >
                    {downloadingDatasetId === dataset.id ? 'Downloading...' : 'Download JSON'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {databaseLoading && <div className="datasets-empty" style={{ marginTop: 16 }}>Loading dataset preview...</div>}
      {selectedDatabase && (
        <section className="datasets-preview" aria-label="Public dataset preview">
          <div className="datasets-toolbar">
            <div>
              <h2>{selectedDatabase.experiment.name}</h2>
              <p>Anonymized read-only database preview.</p>
            </div>
            <div className="datasets-toolbar__actions">
              <button type="button" className="btn btn-primary" onClick={downloadSelectedDatabase}>Download JSON</button>
              <button type="button" className="btn" onClick={downloadSelectedTable}>Download table CSV</button>
              <button type="button" className="btn btn-ghost" onClick={() => setSelectedDatabase(null)}>Close</button>
            </div>
          </div>
          <div className="datasets-grid">
            <div className="datasets-count"><span>videos</span><strong>{selectedDatabase.videos.length}</strong></div>
            <div className="datasets-count"><span>users</span><strong>{selectedDatabase.users.length}</strong></div>
            <div className="datasets-count"><span>interactions</span><strong>{selectedDatabase.interactions.length}</strong></div>
            <div className="datasets-count"><span>algorithms</span><strong>{selectedDatabase.algorithms.length}</strong></div>
            <div className="datasets-count"><span>feedback questions</span><strong>{selectedDatabase.feedbackQuestions.length}</strong></div>
            <div className="datasets-count"><span>questionnaire responses</span><strong>{selectedDatabase.questionnaireResponses.length}</strong></div>
          </div>
          <div className="datasets-tabs" role="tablist" aria-label="Dataset tables">
            {TABLE_META.map((table) => (
              <button
                key={table.id}
                type="button"
                role="tab"
                aria-selected={selectedTable === table.id}
                className={selectedTable === table.id ? 'btn datasets-tab active' : 'btn datasets-tab'}
                onClick={() => {
                  setSelectedTable(table.id)
                  setSelectedPage(1)
                }}
              >
                {table.label}
                <span className="datasets-tab-count">
                  {experimentTableRows(selectedDatabase, table.id).length}
                </span>
              </button>
            ))}
          </div>
          {rows.length === 0 ? (
            <div className="datasets-empty">No rows in <code>{selectedTable}</code> for this dataset.</div>
          ) : (
            <div ref={tableRef} className="datasets-table-section">
              <DatabasePagination
                pagination={pagination}
                onPageChange={moveToPage}
                onPageSizeChange={changePageSize}
                label={`${selectedTable} public dataset top pagination`}
              />
              <div className="datasets-table-wrap">
                <table className="datasets-table">
                  <thead>
                    <tr>
                      {TABLE_COLUMNS[selectedTable].map((column) => <th key={column}>{column}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {pagination.rows.map((row, index) => (
                      <tr key={pagination.start + index}>
                        {TABLE_COLUMNS[selectedTable].map((column) => (
                          <td key={column}><code>{valueLabel(row[column], column)}</code></td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <DatabasePagination
                pagination={pagination}
                onPageChange={moveToPage}
                onPageSizeChange={changePageSize}
                label={`${selectedTable} public dataset bottom pagination`}
              />
            </div>
          )}
        </section>
      )}
    </div>
  )
}
