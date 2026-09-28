import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { getSharedResearchDatasetDatabase, getSharedResearchDatasets } from '../api/endpoints.ts'
import type { SharedResearchDatasetSummary } from '../api/types.ts'
import DatabaseViewer from '../components/DatabaseViewer.tsx'
import { DATABASE_PAGE_SIZE, paginateDatabaseRows } from '../lib/databasePagination.ts'
import { DATABASE_TABLES, DATABASE_TABLE_COLUMNS, databaseTableCounts, scrollDatabaseTableIntoView } from '../lib/databaseTables.ts'
import { downloadText } from '../lib/download.ts'
import {
  experimentDatabaseJson,
  experimentTableRows,
  isExperimentDatabase,
  normalizeExperimentDatabase,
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
.datasets-empty { padding: 28px; color: var(--text-2); border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); text-align: center; }
@media (max-width: 720px) {
  .datasets-head, .datasets-row { grid-template-columns: 1fr; align-items: start; }
}
`

// Synthetic LLM audit rows and ranking events are intentionally owner-only
// and therefore do not appear in the public table selector.
const PUBLIC_TABLES = DATABASE_TABLES.filter((table) => table.id !== 'syntheticLlmCalls' && table.id !== 'rankingEvents')

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

async function loadPublicDatabase(id: string): Promise<ExperimentDatabase> {
  const payload = await getSharedResearchDatasetDatabase(id)
  if (!isExperimentDatabase(payload.database)) throw new Error('The public dataset response is invalid.')
  return normalizeExperimentDatabase(payload.database)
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
      recordsToCsv(rows, DATABASE_TABLE_COLUMNS[selectedTable]),
      'text/csv;charset=utf-8',
    )
  }

  const rows = selectedDatabase ? experimentTableRows(selectedDatabase, selectedTable) : []
  const pagination = paginateDatabaseRows(rows, selectedPage, selectedPageSize)
  const tableCounts = useMemo(() => databaseTableCounts(selectedDatabase), [selectedDatabase])

  function moveToPage(page: number) {
    setSelectedPage(page)
    scrollDatabaseTableIntoView(tableRef.current)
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
          <DatabaseViewer
            tables={PUBLIC_TABLES}
            counts={tableCounts}
            selectedTable={selectedTable}
            onSelectTable={(table) => {
              setSelectedTable(table)
              setSelectedPage(1)
            }}
            tabsLabel="Dataset tables"
            rows={rows}
            pagination={pagination}
            onPageChange={moveToPage}
            onPageSizeChange={changePageSize}
            paginationLabel={`${selectedTable} public dataset`}
            emptyState={<div className="datasets-empty">No rows in <code>{selectedTable}</code> for this dataset.</div>}
            sectionRef={tableRef}
          />
        </section>
      )}
    </div>
  )
}
