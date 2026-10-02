import { useCallback } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { getResearchExperimentTable } from '../../api/endpoints.ts'
import DatabaseViewer, { type TablePageLoader } from '../../components/DatabaseViewer.tsx'
import { DATABASE_TABLES } from '../../lib/databaseTables.ts'
import type { ResearchTableName } from '../../lib/experimentContract.ts'
import type { ExperimentDraft, ExperimentVideoRow, OwnedStudy } from '../../lib/experiments.ts'
import { structureLockReason } from '../../lib/structureLock.ts'
import RankingOutcomePanel from './RankingOutcomePanel.tsx'

interface ExperimentDatabaseSectionProps {
  databasePreviewRef: RefObject<HTMLElement>
  study: OwnedStudy
  experiments: ExperimentDraft[]
  enrichingExperimentId: string | null
  openEnrichmentDialog: (experiment: ExperimentDraft) => void
  exportStudyJson: () => void
  exportTable: (format: 'csv' | 'json') => void
  exporting: boolean
  showRawJson: boolean
  setShowRawJson: Dispatch<SetStateAction<boolean>>
  closeDatabase: () => void
  selectDatabaseExperiment: (experimentId: string) => void
  databaseLoading: boolean
  databaseError: string | null
  enrichmentMessage: string | null
  selectedTable: ResearchTableName
  selectTable: (table: ResearchTableName) => void
  reloadKey: number
  updatedVideos: readonly ExperimentVideoRow[]
  /** Synthetic studies: removes the run's results (with confirmation), so the structure is editable again. */
  clearSyntheticResults: (experiment: ExperimentDraft) => void
  clearingSynthetic: boolean
  syntheticMessage: string | null
}

/**
 * The selected experiment's private database (contract C15): the summary
 * counts, ranking outcomes, one server-paged table at a time and server-side
 * exports (streamed CSV/JSON).
 */
export default function ExperimentDatabaseSection({
  databasePreviewRef,
  study,
  experiments,
  enrichingExperimentId,
  openEnrichmentDialog,
  exportStudyJson,
  exportTable,
  exporting,
  showRawJson,
  setShowRawJson,
  closeDatabase,
  selectDatabaseExperiment,
  databaseLoading,
  databaseError,
  enrichmentMessage,
  selectedTable,
  selectTable,
  reloadKey,
  updatedVideos,
  clearSyntheticResults,
  clearingSynthetic,
  syntheticMessage,
}: ExperimentDatabaseSectionProps) {
  const { experiment, database, counts, unavailableVideos } = study
  const syntheticRunActive = experiment.syntheticRunStatus === 'queued' || experiment.syntheticRunStatus === 'running'
  const hasSyntheticResults = counts.syntheticLlmCalls > 0 || experiment.syntheticRunStatus !== 'idle'
  const experimentId = experiment.id
  const loadPage = useCallback<TablePageLoader>(
    (table, params, signal) => getResearchExperimentTable(experimentId, table, params, { signal }),
    [experimentId],
  )
  const tableCounts: Partial<Record<ResearchTableName, number>> = {
    ...counts,
    algorithms: database.algorithms.length,
    feedbackQuestions: database.feedbackQuestions.length,
  }
  const lockReason = structureLockReason(experiment, counts)
  return (
    <section ref={databasePreviewRef} className="dash-db-view" aria-label="Research database viewer">
      <div className="dash-db-toolbar">
        <div>
          <h2>{experiment.name} database</h2>
          <p>
            Code {experiment.code}. Participants can only access published experiments by code;
            these table views remain in the researcher dashboard.
          </p>
        </div>
        <div className="dash-db__actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => openEnrichmentDialog(experiment)}
            disabled={Boolean(enrichingExperimentId)}
          >
            {enrichingExperimentId === experiment.id ? 'Enriching...' : 'Enrich videos'}
          </button>
          <button type="button" className="btn" onClick={exportStudyJson} disabled={exporting}>
            Export study JSON
          </button>
          <button type="button" className="btn" onClick={() => exportTable('csv')} disabled={exporting}>
            Export table CSV
          </button>
          <button type="button" className="btn" onClick={() => exportTable('json')} disabled={exporting}>
            Export table JSON
          </button>
          {experiment.participantMode === 'synthetic' && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => clearSyntheticResults(experiment)}
              disabled={clearingSynthetic || syntheticRunActive || !hasSyntheticResults}
              title={syntheticRunActive
                ? 'A synthetic run is queued or running: its results can be cleared once it has finished.'
                : !hasSyntheticResults ? 'This study has no synthetic results.' : undefined}
            >
              {clearingSynthetic ? 'Clearing…' : 'Clear synthetic results'}
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => setShowRawJson((open) => !open)}>
            {showRawJson ? 'Hide page JSON' : 'Show page JSON'}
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
          value={experiment.id}
          onChange={(event) => selectDatabaseExperiment(event.target.value)}
        >
          {experiments.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} — {item.code}
            </option>
          ))}
        </select>
      </div>
      <p>
        Tables are read page by page from the server and exported by the server (CSV with a UTF-8 BOM and a spreadsheet
        formula guard, or JSON), so large studies never have to fit in this page. Impression rows in
        <code> interactions</code> carry the recommendation slate shown at that moment; their <code>recommendationSetId</code>{' '}
        is the <code>slateId</code> of the matching ranking event. On a watch page, <code>metadata.role</code> tells the two
        sets apart: <code>watched</code> (the video, its <code>rank</code> in the slate it was picked from) and{' '}
        <code>related_list</code> (the related list shown next to it). Watch-time rows are cumulative reports of one viewing
        (<code>metadata.watchViewId</code>): its watch time is the largest. Every column, its values and where it comes
        from are described in the <Link to="/guide/codebook" style={{ color: 'var(--link)' }}>export codebook</Link>.
      </p>
      {lockReason && <div className="dash-db-empty" role="status" style={{ marginBottom: 14 }}>{lockReason}</div>}
      {databaseLoading && <p role="status">Loading the study summary…</p>}
      {databaseError && <div className="form-error" role="alert">{databaseError}</div>}
      {enrichmentMessage && <div className="dash-db-empty" style={{ marginBottom: 14 }}>{enrichmentMessage}</div>}
      {syntheticMessage && <div className="dash-db-empty" role="status" style={{ marginBottom: 14 }}>{syntheticMessage}</div>}
      {unavailableVideos.length > 0 && (
        <div className="dash-db-empty" style={{ marginBottom: 14 }}>
          <strong>Videos participants could not play</strong>
          <p>
            These videos were reported unavailable (removed, private or blocked where the participant is). Each is skipped
            for the participants who reported it and no longer counts towards their videos per participant.
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr><th style={{ textAlign: 'left' }}>Video</th><th style={{ textAlign: 'right' }}>Participants</th><th style={{ textAlign: 'right' }}>Last report</th></tr>
            </thead>
            <tbody>
              {unavailableVideos.map((video) => (
                <tr key={video.videoId}>
                  <td><code>{video.videoId}</code></td>
                  <td style={{ textAlign: 'right' }}>{video.participants}</td>
                  <td style={{ textAlign: 'right' }}>{new Date(video.lastReportedAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="dash-db-grid" aria-label="Database counts">
        <div className="dash-db-card"><span>videos</span><strong>{counts.videos}</strong></div>
        <div className="dash-db-card"><span>users</span><strong>{counts.users}</strong></div>
        <div className="dash-db-card"><span>interactions</span><strong>{counts.interactions}</strong></div>
        <div className="dash-db-card"><span>algorithms</span><strong>{database.algorithms.length}</strong></div>
        <div className="dash-db-card"><span>feedback questions</span><strong>{database.feedbackQuestions.length}</strong></div>
        <div className="dash-db-card"><span>questionnaire responses</span><strong>{counts.questionnaireResponses}</strong></div>
        <div className="dash-db-card"><span>synthetic LLM calls</span><strong>{counts.syntheticLlmCalls}</strong></div>
        <div className="dash-db-card"><span>ranking events</span><strong>{counts.rankingEvents}</strong></div>
      </div>
      <RankingOutcomePanel experimentId={experiment.id} total={counts.rankingEvents} reloadKey={reloadKey} />
      <DatabaseViewer
        tables={DATABASE_TABLES}
        counts={tableCounts}
        selectedTable={selectedTable}
        onSelectTable={selectTable}
        loadPage={loadPage}
        reloadKey={reloadKey}
        tabsLabel="Experiment database tables"
        paginationLabel={`${selectedTable} table`}
        emptyState={<div className="dash-db-empty">No rows yet in <code>{selectedTable}</code> for this experiment.</div>}
        updatedVideos={updatedVideos}
        showRawJson={showRawJson}
      />
    </section>
  )
}
