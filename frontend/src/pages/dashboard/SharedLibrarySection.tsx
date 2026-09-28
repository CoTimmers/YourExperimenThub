import { useMemo, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { getSharedResearchDatasetDatabase } from '../../api/endpoints.ts'
import type { SharedResearchDatasetSummary } from '../../api/types.ts'
import DatabaseViewer from '../../components/DatabaseViewer.tsx'
import { DATABASE_PAGE_SIZE, paginateDatabaseRows } from '../../lib/databasePagination.ts'
import { DATABASE_TABLES, databaseTableCounts, scrollDatabaseTableIntoView } from '../../lib/databaseTables.ts'
import {
  experimentTableRows,
  isExperimentDatabase,
  normalizeExperimentDatabase,
  type ExperimentDatabase,
  type ExperimentTableName,
} from '../../lib/experiments.ts'

interface SharedLibrarySectionProps {
  sharedDatasets: SharedResearchDatasetSummary[]
  sharedLoading: boolean
  sharedError: string | null
  setSharedError: Dispatch<SetStateAction<string | null>>
}

/** Anonymized datasets other researchers shared, with a read-only database preview. */
export default function SharedLibrarySection({
  sharedDatasets,
  sharedLoading,
  sharedError,
  setSharedError,
}: SharedLibrarySectionProps) {
  const [sharedDatabase, setSharedDatabase] = useState<ExperimentDatabase | null>(null)
  const [sharedTable, setSharedTable] = useState<ExperimentTableName>('videos')
  const [sharedPage, setSharedPage] = useState(1)
  const [sharedPageSize, setSharedPageSize] = useState(DATABASE_PAGE_SIZE)
  const [sharedDatabaseLoading, setSharedDatabaseLoading] = useState(false)
  const sharedTableRef = useRef<HTMLDivElement | null>(null)

  const sharedRows = useMemo(
    () => (sharedDatabase ? experimentTableRows(sharedDatabase, sharedTable) : []),
    [sharedDatabase, sharedTable],
  )
  const sharedTableCounts = useMemo(
    () => databaseTableCounts(sharedDatabase),
    [sharedDatabase],
  )
  const sharedPagination = useMemo(
    () => paginateDatabaseRows(sharedRows, sharedPage, sharedPageSize),
    [sharedPage, sharedPageSize, sharedRows],
  )

  function moveToSharedPage(page: number) {
    setSharedPage(page)
    scrollDatabaseTableIntoView(sharedTableRef.current)
  }

  function changeSharedPageSize(pageSize: number) {
    setSharedPageSize(pageSize)
    moveToSharedPage(1)
  }

  function viewSharedDataset(dataset: SharedResearchDatasetSummary) {
    setSharedTable('videos')
    setSharedPage(1)
    setSharedDatabase(null)
    setSharedError(null)
    setSharedDatabaseLoading(true)
    getSharedResearchDatasetDatabase(dataset.id)
      .then((payload) => {
        if (isExperimentDatabase(payload.database)) setSharedDatabase(normalizeExperimentDatabase(payload.database))
      })
      .catch((err: unknown) => {
        setSharedError(err instanceof Error ? err.message : 'Could not load the shared database.')
      })
      .finally(() => setSharedDatabaseLoading(false))
  }

  return (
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
          <DatabaseViewer
            tables={DATABASE_TABLES}
            counts={sharedTableCounts}
            selectedTable={sharedTable}
            onSelectTable={(table) => {
              setSharedTable(table)
              setSharedPage(1)
            }}
            tabsLabel="Shared database tables"
            rows={sharedRows}
            pagination={sharedPagination}
            onPageChange={moveToSharedPage}
            onPageSizeChange={changeSharedPageSize}
            paginationLabel={`${sharedTable} shared table`}
            emptyState={<div className="dash-db-empty">No rows in <code>{sharedTable}</code> for this shared dataset.</div>}
            sectionRef={sharedTableRef}
          />
        </div>
      )}
    </section>
  )
}
