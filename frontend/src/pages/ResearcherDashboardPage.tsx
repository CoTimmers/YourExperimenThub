import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import {
  getResearchSyntheticActivity,
  getSharedResearchDatasets,
  startResearchSyntheticRuns,
  type ResearchSyntheticActivity,
} from '../api/endpoints.ts'
import type { SharedResearchDatasetSummary } from '../api/types.ts'
import { useAuth } from '../context/useAuth.ts'
import { DATABASE_PAGE_SIZE, paginateDatabaseRows } from '../lib/databasePagination.ts'
import { DATABASE_TABLE_COLUMNS, databaseTableCounts, scrollDatabaseTableIntoView } from '../lib/databaseTables.ts'
import { downloadText } from '../lib/download.ts'
import { RESEARCH_ERROR_CODES } from '../lib/experimentContract.ts'
import {
  enrichExperimentVideosFromBackend,
  type ExperimentDraft,
  type ExperimentDatabase,
  type ExperimentTableName,
  type VideoEnrichmentProgress,
  deleteExperiment,
  experimentDatabaseJson,
  experimentTableRows,
  loadExperimentDatabase,
  loadExperimentDatabaseFromBackend,
  loadExperiments,
  loadExperimentsFromBackend,
  recordsToCsv,
  updateExperiment,
} from '../lib/experiments.ts'
import { useModalFocus } from '../lib/modalFocus.ts'
import {
  OPENROUTER_KEY_REQUIRED_MESSAGE,
  isMissingOpenRouterKey,
  OPENROUTER_KEY_REQUIREMENT,
} from '../lib/researchCapabilities.ts'
import { useResearchCapabilities } from '../lib/useResearchCapabilities.ts'
import { PAGE_CSS } from './dashboard/DashboardStyles.ts'
import EnrichmentDialog from './dashboard/EnrichmentDialog.tsx'
import EnvironmentsSection from './dashboard/EnvironmentsSection.tsx'
import ExperimentDatabaseSection from './dashboard/ExperimentDatabaseSection.tsx'
import ExperimentTable from './dashboard/ExperimentTable.tsx'
import InvitationStatusPanel from './dashboard/InvitationStatusPanel.tsx'
import SharedLibrarySection from './dashboard/SharedLibrarySection.tsx'
import SyntheticLivePanel from './dashboard/SyntheticLivePanel.tsx'
import SyntheticRunDialog from './dashboard/SyntheticRunDialog.tsx'

function enrichmentLabel(progress: VideoEnrichmentProgress | null): string {
  if (!progress) return 'Video enrichment completed.'
  const totals = `${progress.enriched} complete, ${progress.partial} partial, ${progress.skipped} skipped, ${progress.failed} failed`
  if (!progress.done) {
    return `Enriching… batch ${progress.batches} processed ${progress.scanned} videos so far (${totals}); ${progress.remaining} remaining.`
  }
  return `Enrichment finished after ${progress.batches} batch${progress.batches === 1 ? '' : 'es'}: scanned ${progress.scanned} videos (${totals})${progress.remaining > 0 ? `; ${progress.remaining} could not be processed yet` : ''}.`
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
  const [selectedDatabase, setSelectedDatabase] = useState<ExperimentDatabase | null>(null)
  const [databaseLoading, setDatabaseLoading] = useState(false)
  const [databaseError, setDatabaseError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deletingExperimentId, setDeletingExperimentId] = useState<string | null>(null)
  const [invitationTarget, setInvitationTarget] = useState<ExperimentDraft | null>(null)
  const [syntheticReplaceRequired, setSyntheticReplaceRequired] = useState(false)
  const [sharedDatasets, setSharedDatasets] = useState<SharedResearchDatasetSummary[]>([])
  const [sharedLoading, setSharedLoading] = useState(false)
  const [sharedError, setSharedError] = useState<string | null>(null)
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
  const enrichmentDialogRef = useRef<HTMLFormElement | null>(null)
  const syntheticRunDialogRef = useRef<HTMLFormElement | null>(null)
  const experimentsRef = useRef<ExperimentDraft[]>([])
  const researcherId = user?.id ?? ''
  const { capabilities } = useResearchCapabilities(Boolean(user))

  useEffect(() => {
    experimentsRef.current = experiments
  }, [experiments])

  const openRouterKeyRule = OPENROUTER_KEY_REQUIREMENT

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
    const controller = new AbortController()
    setSyntheticLiveLoading(true)
    setSyntheticLiveError(null)

    async function refreshActivity() {
      if (cancelled) return
      try {
        const activity = await getResearchSyntheticActivity(experimentId, undefined, { signal: controller.signal })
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
      controller.abort()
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

  // The database view is loaded into state once per (experiment, revision):
  // the cached copy renders immediately, then the server copy replaces it.
  // Rebuilding it during render made every poll tick and keystroke re-parse
  // the whole CSV/JSON payload.
  useEffect(() => {
    if (!databaseOpen || !selectedExperimentId) {
      setSelectedDatabase(null)
      return
    }
    const experiment = experimentsRef.current.find((item) => item.id === selectedExperimentId)
    if (!experiment) {
      setSelectedDatabase(null)
      return
    }
    let cancelled = false
    setSelectedDatabase(loadExperimentDatabase(experiment))
    setDatabaseLoading(true)
    setDatabaseError(null)
    loadExperimentDatabaseFromBackend(experiment)
      .then((database) => {
        if (!cancelled && database) setSelectedDatabase(database)
      })
      .catch((err: unknown) => {
        if (!cancelled) setDatabaseError(err instanceof Error ? err.message : 'Could not load the central experiment database.')
      })
      .finally(() => {
        if (!cancelled) setDatabaseLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [databaseOpen, databaseRevision, selectedExperimentId])

  const stats = useMemo(() => {
    const active = experiments.filter((item) => item.status === 'published').length
    const participants = experiments.reduce((sum, item) => sum + item.participantCount, 0)
    const sharedData = experiments.filter((item) => item.shareData).length
    const sharedAlgorithms = experiments.filter((item) => item.shareAlgorithm).length
    return { active, participants, sharedData, sharedAlgorithms }
  }, [experiments])

  const selectedExperiment = experiments.find((experiment) => experiment.id === selectedExperimentId) ?? null
  const selectedRows = useMemo(
    () => (selectedDatabase ? experimentTableRows(selectedDatabase, selectedTable) : []),
    [selectedDatabase, selectedTable],
  )
  const selectedTableCounts = useMemo(
    () => databaseTableCounts(selectedDatabase),
    [selectedDatabase],
  )
  const rawDatabaseJson = useMemo(
    () => (showRawDatabase && selectedDatabase ? experimentDatabaseJson(selectedDatabase) : ''),
    [selectedDatabase, showRawDatabase],
  )
  const selectedPagination = useMemo(
    () => paginateDatabaseRows(selectedRows, selectedPage, selectedPageSize),
    [selectedPage, selectedPageSize, selectedRows],
  )

  function moveToSelectedPage(page: number) {
    setSelectedPage(page)
    scrollDatabaseTableIntoView(selectedTableRef.current)
  }

  function changeSelectedPageSize(pageSize: number) {
    setSelectedPageSize(pageSize)
    moveToSelectedPage(1)
  }

  function selectDatabaseTable(table: ExperimentTableName) {
    setSelectedTable(table)
    setSelectedPage(1)
  }

  function selectDatabaseExperiment(experimentId: string) {
    setSelectedExperimentId(experimentId)
    setSelectedPage(1)
    setShowRawDatabase(false)
  }

  function closeDatabase() {
    setDatabaseOpen(false)
    setShowRawDatabase(false)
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

  async function removeExperiment(experiment: ExperimentDraft) {
    const ok = window.confirm(
      `Delete "${experiment.name}"? This permanently deletes the experiment, its participants, interactions and questionnaire answers on the server, and removes it from this browser. This cannot be undone.`,
    )
    if (!ok || !researcherId || deletingExperimentId) return
    setDeletingExperimentId(experiment.id)
    setDeleteError(null)
    try {
      await deleteExperiment(researcherId, experiment.id)
      if (selectedExperimentId === experiment.id) {
        setSelectedExperimentId(null)
        setDatabaseOpen(false)
        setShowRawDatabase(false)
      }
      setExperiments((items) => items.filter((item) => item.id !== experiment.id))
    } catch (error) {
      setDeleteError(
        `"${experiment.name}" was not deleted: ${error instanceof Error ? error.message : 'the server request failed'}. Nothing was removed.`,
      )
    } finally {
      setDeletingExperimentId(null)
    }
  }

  function exportDatabaseJson() {
    if (!selectedDatabase) return
    downloadText(`${selectedDatabase.experiment.code.toLowerCase()}-database.json`, experimentDatabaseJson(selectedDatabase), 'application/json')
  }

  function exportTableCsv() {
    if (!selectedDatabase) return
    downloadText(
      `${selectedDatabase.experiment.code.toLowerCase()}-${selectedTable}.csv`,
      recordsToCsv(selectedRows, DATABASE_TABLE_COLUMNS[selectedTable]),
      'text/csv',
    )
  }

  function showDatabase(experiment: ExperimentDraft) {
    setSelectedExperimentId(experiment.id)
    setSelectedTable('videos')
    setSelectedPage(1)
    setShowRawDatabase(false)
    setDatabaseError(null)
    setEnrichmentMessage(null)
    setDatabaseOpen(true)
  }

  function viewDatabase(experiment: ExperimentDraft) {
    showDatabase(experiment)
    setDatabaseRevision((value) => value + 1)
  }

  function openEnrichmentDialog(experiment: ExperimentDraft) {
    showDatabase(experiment)
    setEnrichmentApiKey('')
    setEnrichmentTarget(experiment)
  }

  const closeEnrichmentDialog = useCallback(() => {
    if (enrichingExperimentId) return
    setEnrichmentTarget(null)
    setEnrichmentApiKey('')
  }, [enrichingExperimentId])

  function enrichVideos(experiment: ExperimentDraft, youtubeApiKey: string) {
    if (enrichingExperimentId) return
    showDatabase(experiment)
    setEnrichingExperimentId(experiment.id)
    setEnrichmentTarget(null)
    setEnrichmentApiKey('')
    enrichExperimentVideosFromBackend(experiment, youtubeApiKey, (progress) => {
      setEnrichmentMessage(enrichmentLabel(progress))
      // The lib refreshed the local cache after this batch; show it right away.
      setSelectedDatabase(loadExperimentDatabase(experiment))
    })
      .then((summary) => {
        setEnrichmentMessage(enrichmentLabel({ ...summary, done: true }))
        setDatabaseRevision((value) => value + 1)
      })
      .catch((err: unknown) => {
        setDatabaseError(err instanceof Error ? err.message : 'Could not enrich the video table.')
      })
      .finally(() => {
        setEnrichingExperimentId(null)
      })
  }

  function openSyntheticRunDialog(experiment: ExperimentDraft) {
    setSyntheticRunTarget(experiment)
    setSyntheticRunApiKey('')
    setSyntheticRunDialogError(null)
    setSyntheticReplaceRequired(false)
  }

  const closeInvitations = useCallback(() => setInvitationTarget(null), [])

  function openSyntheticLiveActivity(experiment: ExperimentDraft) {
    setSyntheticLiveTarget(experiment)
    setSyntheticLiveActivity(null)
    setSyntheticLiveError(null)
    setSyntheticLiveLoading(true)
  }

  const closeSyntheticLiveActivity = useCallback(() => {
    setSyntheticLiveTarget(null)
    setSyntheticLiveActivity(null)
    setSyntheticLiveError(null)
    setSyntheticLiveLoading(false)
  }, [])

  const closeSyntheticRunDialog = useCallback(() => {
    if (startingSyntheticExperimentId) return
    setSyntheticRunTarget(null)
    setSyntheticRunApiKey('')
    setSyntheticRunDialogError(null)
    setSyntheticReplaceRequired(false)
  }, [startingSyntheticExperimentId])

  useModalFocus(enrichmentDialogRef, { open: Boolean(enrichmentTarget), onClose: closeEnrichmentDialog })
  useModalFocus(syntheticRunDialogRef, { open: Boolean(syntheticRunTarget), onClose: closeSyntheticRunDialog })

  /**
   * Contract C3: the first attempt never replaces results. A 409
   * SYNTHETIC_RESULTS_EXIST turns the dialog into an explicit destructive
   * confirmation; only then is `replaceExistingResults: true` sent. 400
   * precondition failures are shown verbatim.
   */
  async function runSyntheticExperiment(experiment: ExperimentDraft, replaceExistingResults: boolean) {
    if (startingSyntheticExperimentId) return
    if (isMissingOpenRouterKey(syntheticRunApiKey)) {
      setSyntheticRunDialogError(OPENROUTER_KEY_REQUIRED_MESSAGE)
      return
    }
    setStartingSyntheticExperimentId(experiment.id)
    setSyntheticRunDialogError(null)
    try {
      await startResearchSyntheticRuns(experiment.id, {
        openRouterApiKey: syntheticRunApiKey.trim(),
        replaceExistingResults,
      })
      setSyntheticReplaceRequired(false)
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
      if (error instanceof ApiError && error.code === RESEARCH_ERROR_CODES.syntheticResultsExist) {
        setSyntheticReplaceRequired(true)
        setSyntheticRunDialogError(null)
      } else {
        setSyntheticRunDialogError(error instanceof Error ? error.message : 'Could not start the synthetic experiment.')
      }
    } finally {
      setStartingSyntheticExperimentId(null)
    }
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
        <ExperimentDatabaseSection
          databasePreviewRef={databasePreviewRef}
          selectedDatabase={selectedDatabase}
          selectedExperiment={selectedExperiment}
          experiments={experiments}
          enrichingExperimentId={enrichingExperimentId}
          openEnrichmentDialog={openEnrichmentDialog}
          exportDatabaseJson={exportDatabaseJson}
          exportTableCsv={exportTableCsv}
          showRawDatabase={showRawDatabase}
          setShowRawDatabase={setShowRawDatabase}
          closeDatabase={closeDatabase}
          selectDatabaseExperiment={selectDatabaseExperiment}
          databaseLoading={databaseLoading}
          databaseError={databaseError}
          enrichmentMessage={enrichmentMessage}
          selectedTableCounts={selectedTableCounts}
          selectedTable={selectedTable}
          selectTable={selectDatabaseTable}
          selectedRows={selectedRows}
          selectedTableRef={selectedTableRef}
          selectedPagination={selectedPagination}
          onPageChange={moveToSelectedPage}
          changeSelectedPageSize={changeSelectedPageSize}
          rawDatabaseJson={rawDatabaseJson}
        />
      )}

      <SharedLibrarySection
        sharedDatasets={sharedDatasets}
        sharedLoading={sharedLoading}
        sharedError={sharedError}
        setSharedError={setSharedError}
      />

      {experiments.length === 0 ? (
        <div className="dash-empty">
          <h2 style={{ fontSize: 20, fontWeight: 600, marginBottom: 8 }}>No experiments yet</h2>
          <p className="muted" style={{ marginBottom: 18 }}>Create a study to configure datasets, algorithms, participant feedback, and preview mode.</p>
          <Link to="/researcher/experiments/new" className="btn btn-primary">Create new experiment</Link>
        </div>
      ) : (
        <>
          {sharingError && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{sharingError}</div>}
          {deleteError && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{deleteError}</div>}
          <ExperimentTable
            experiments={experiments}
            startingSyntheticExperimentId={startingSyntheticExperimentId}
            enrichingExperimentId={enrichingExperimentId}
            sharingExperimentId={sharingExperimentId}
            deletingExperimentId={deletingExperimentId}
            openSyntheticRunDialog={openSyntheticRunDialog}
            openSyntheticLiveActivity={openSyntheticLiveActivity}
            setInvitationTarget={setInvitationTarget}
            viewDatabase={viewDatabase}
            openEnrichmentDialog={openEnrichmentDialog}
            toggleDataSharing={toggleDataSharing}
            removeExperiment={removeExperiment}
          />
        </>
      )}
      <EnvironmentsSection capabilities={capabilities} experiments={experiments} />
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
      {invitationTarget && (
        <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeInvitations}>
          <InvitationStatusPanel target={invitationTarget} onClose={closeInvitations} />
        </div>
      )}
      {enrichmentTarget && (
        <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeEnrichmentDialog}>
          <EnrichmentDialog
            enrichmentDialogRef={enrichmentDialogRef}
            enrichmentTarget={enrichmentTarget}
            enrichmentApiKey={enrichmentApiKey}
            setEnrichmentApiKey={setEnrichmentApiKey}
            enrichingExperimentId={enrichingExperimentId}
            closeEnrichmentDialog={closeEnrichmentDialog}
            enrichVideos={enrichVideos}
          />
        </div>
      )}
      {syntheticRunTarget && (
        <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeSyntheticRunDialog}>
          <SyntheticRunDialog
            syntheticRunDialogRef={syntheticRunDialogRef}
            syntheticRunTarget={syntheticRunTarget}
            syntheticReplaceRequired={syntheticReplaceRequired}
            syntheticRunApiKey={syntheticRunApiKey}
            setSyntheticRunApiKey={setSyntheticRunApiKey}
            openRouterKeyRule={openRouterKeyRule}
            startingSyntheticExperimentId={startingSyntheticExperimentId}
            syntheticRunDialogError={syntheticRunDialogError}
            closeSyntheticRunDialog={closeSyntheticRunDialog}
            runSyntheticExperiment={runSyntheticExperiment}
          />
        </div>
      )}
    </div>
  )
}
