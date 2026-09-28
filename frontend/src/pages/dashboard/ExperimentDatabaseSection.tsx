import type { Dispatch, RefObject, SetStateAction } from 'react'
import DatabaseViewer from '../../components/DatabaseViewer.tsx'
import type { DatabasePage } from '../../lib/databasePagination.ts'
import { DATABASE_TABLES } from '../../lib/databaseTables.ts'
import type { ExperimentDatabase, ExperimentDraft, ExperimentTableName } from '../../lib/experiments.ts'
import RankingOutcomePanel from './RankingOutcomePanel.tsx'

interface ExperimentDatabaseSectionProps {
  databasePreviewRef: RefObject<HTMLElement>
  selectedDatabase: ExperimentDatabase
  selectedExperiment: ExperimentDraft | null
  experiments: ExperimentDraft[]
  enrichingExperimentId: string | null
  openEnrichmentDialog: (experiment: ExperimentDraft) => void
  exportDatabaseJson: () => void
  exportTableCsv: () => void
  showRawDatabase: boolean
  setShowRawDatabase: Dispatch<SetStateAction<boolean>>
  closeDatabase: () => void
  selectDatabaseExperiment: (experimentId: string) => void
  databaseLoading: boolean
  databaseError: string | null
  enrichmentMessage: string | null
  selectedTableCounts: Record<ExperimentTableName, number>
  selectedTable: ExperimentTableName
  selectTable: (table: ExperimentTableName) => void
  selectedRows: Array<Record<string, unknown>>
  selectedTableRef: RefObject<HTMLDivElement>
  selectedPagination: DatabasePage<Record<string, unknown>>
  onPageChange: (page: number) => void
  changeSelectedPageSize: (pageSize: number) => void
  rawDatabaseJson: string
}

/** The selected experiment's private database: counts, ranking outcomes, tables and exports. */
export default function ExperimentDatabaseSection({
  databasePreviewRef,
  selectedDatabase,
  selectedExperiment,
  experiments,
  enrichingExperimentId,
  openEnrichmentDialog,
  exportDatabaseJson,
  exportTableCsv,
  showRawDatabase,
  setShowRawDatabase,
  closeDatabase,
  selectDatabaseExperiment,
  databaseLoading,
  databaseError,
  enrichmentMessage,
  selectedTableCounts,
  selectedTable,
  selectTable,
  selectedRows,
  selectedTableRef,
  selectedPagination,
  onPageChange,
  changeSelectedPageSize,
  rawDatabaseJson,
}: ExperimentDatabaseSectionProps) {
  return (
    <section ref={databasePreviewRef} className="dash-db-view" aria-label="Research database viewer">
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
          <button type="button" className="btn btn-ghost" onClick={closeDatabase}>
            Close
          </button>
        </div>
      </div>
      <div className="dash-db-selector" aria-label="Select experiment database">
        <label htmlFor="research-database-select">Study database</label>
        <select
          id="research-database-select"
          value={selectedDatabase.experiment.id}
          onChange={(event) => selectDatabaseExperiment(event.target.value)}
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
        <div className="dash-db-card"><span>ranking events</span><strong>{(selectedDatabase.rankingEvents ?? []).length}</strong></div>
      </div>
      <RankingOutcomePanel database={selectedDatabase} />
      <DatabaseViewer
        tables={DATABASE_TABLES}
        counts={selectedTableCounts}
        selectedTable={selectedTable}
        onSelectTable={selectTable}
        tabsLabel="Experiment database tables"
        rows={selectedRows}
        pagination={selectedPagination}
        onPageChange={onPageChange}
        onPageSizeChange={changeSelectedPageSize}
        paginationLabel={`${selectedTable} table`}
        emptyState={<div className="dash-db-empty">No rows yet in <code>{selectedTable}</code> for this experiment.</div>}
        sectionRef={selectedTableRef}
      />
      {showRawDatabase && <pre className="dash-json">{rawDatabaseJson}</pre>}
    </section>
  )
}
