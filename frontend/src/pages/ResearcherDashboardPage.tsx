import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import {
  downloadResearchExperimentExport,
  clearResearchSyntheticResults,
  getResearchSyntheticActivity,
  listAllSharedResearchDatasets,
  startResearchSyntheticRuns,
  type ResearchSyntheticActivity,
} from '../api/endpoints.ts'
import type { SharedResearchDatasetSummary } from '../api/types.ts'
import { useAuth } from '../context/useAuth.ts'
import { downloadBlob } from '../lib/download.ts'
import { RESEARCH_ERROR_CODES, type ExperimentStatus, type ResearchTableName } from '../lib/experimentContract.ts'
import {
  enrichExperimentVideosFromBackend,
  type ExperimentDraft,
  type ExperimentVideoRow,
  type OwnedStudy,
  type VideoEnrichmentProgress,
  deleteExperiment,
  loadExperiments,
  loadExperimentsFromBackend,
  loadRecentExperimentsFromBackend,
  mergeRecentExperiments,
  loadOwnedStudy,
  updateExperiment,
} from '../lib/experiments.ts'
import { useModalFocus } from '../lib/modalFocus.ts'
import { usePolling } from '../lib/polling.ts'
import { scrollIntoViewRespectingMotion } from '../lib/motion.ts'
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
  const [showRawJson, setShowRawJson] = useState(false)
  const [selectedExperimentId, setSelectedExperimentId] = useState<string | null>(null)
  const [selectedTable, setSelectedTable] = useState<ResearchTableName>('videos')
  const [databaseRevision, setDatabaseRevision] = useState(0)
  const [clearingSyntheticId, setClearingSyntheticId] = useState<string | null>(null)
  const [syntheticMessage, setSyntheticMessage] = useState<string | null>(null)
  const [selectedStudy, setSelectedStudy] = useState<OwnedStudy | null>(null)
  const [updatedVideos, setUpdatedVideos] = useState<ExperimentVideoRow[]>([])
  const [exporting, setExporting] = useState(false)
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
  const [statusChangingExperimentId, setStatusChangingExperimentId] = useState<string | null>(null)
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
  const enrichmentDialogRef = useRef<HTMLFormElement | null>(null)
  const syntheticRunDialogRef = useRef<HTMLFormElement | null>(null)
  const researcherId = user?.id ?? ''
  const { capabilities } = useResearchCapabilities(Boolean(user))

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
        const items = await listAllSharedResearchDatasets()
        if (!cancelled) setSharedDatasets(items)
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

  // Run status while a synthetic run is queued or running: one request at a
  // time, paused in a hidden tab, backing off after failures.
  // Only the most recently updated page is read (a run bumps its experiment's
  // updatedAt); the whole list again only when a live run is not on it.
  usePolling(Boolean(user) && syntheticRunsActive, researcherId, {
    intervalMs: 3_000,
    delayFirst: true,
    run: async (signal) => {
      const recent = await loadRecentExperimentsFromBackend(researcherId, { signal })
      const recentIds = new Set(recent.map((experiment) => experiment.id))
      const liveRunMissing = experiments.some((experiment) => (
        (experiment.syntheticRunStatus === 'queued' || experiment.syntheticRunStatus === 'running') && !recentIds.has(experiment.id)
      ))
      return liveRunMissing
        ? { full: await loadExperimentsFromBackend(researcherId, { signal }), recent }
        : { full: null, recent }
    },
    onResult: ({ full, recent }) => {
      setExperiments((current) => full ?? mergeRecentExperiments(current, recent, researcherId))
    },
  })

  // Live bot activity while its panel is open.
  usePolling(Boolean(syntheticLiveTarget), syntheticLiveTarget?.id ?? null, {
    intervalMs: 2_000,
    run: (signal) => getResearchSyntheticActivity(syntheticLiveTarget?.id ?? '', undefined, { signal }),
    onResult: (activity) => {
      setSyntheticLiveActivity(activity)
      setSyntheticLiveError(null)
      setSyntheticLiveLoading(false)
    },
    onError: (error) => {
      setSyntheticLiveError(error instanceof Error ? error.message : 'Could not load live bot activity.')
      setSyntheticLiveLoading(false)
    },
  })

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
    window.requestAnimationFrame(() => scrollIntoViewRespectingMotion(databasePreviewRef.current))
  }, [databaseOpen, selectedExperimentId])

  // The study summary (contract C15: draft, definition tables, row counts) is
  // loaded once per (experiment, revision); result tables are paged by the
  // viewer and exported by the server, never loaded whole.
  useEffect(() => {
    if (!databaseOpen || !selectedExperimentId) {
      setSelectedStudy(null)
      return
    }
    const controller = new AbortController()
    setDatabaseLoading(true)
    setDatabaseError(null)
    loadOwnedStudy(selectedExperimentId, researcherId || undefined, { signal: controller.signal })
      .then((study) => {
        if (controller.signal.aborted) return
        if (!study) throw new Error('The server returned an invalid study summary.')
        setSelectedStudy(study)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || (err instanceof ApiError && err.code === 'ABORTED')) return
        setDatabaseError(err instanceof Error ? err.message : 'Could not load the experiment database.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setDatabaseLoading(false)
      })
    return () => controller.abort()
  }, [databaseOpen, databaseRevision, researcherId, selectedExperimentId])

  const stats = useMemo(() => {
    const active = experiments.filter((item) => item.status === 'published').length
    const participants = experiments.reduce((sum, item) => sum + item.participantCount, 0)
    const sharedData = experiments.filter((item) => item.shareData).length
    const sharedAlgorithms = experiments.filter((item) => item.shareAlgorithm).length
    return { active, participants, sharedData, sharedAlgorithms }
  }, [experiments])

  function selectDatabaseTable(table: ResearchTableName) {
    setSelectedTable(table)
  }

  function selectDatabaseExperiment(experimentId: string) {
    setSelectedExperimentId(experimentId)
    setShowRawJson(false)
    setUpdatedVideos([])
  }

  function closeDatabase() {
    setDatabaseOpen(false)
    setShowRawJson(false)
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
        setSharedDatasets(await listAllSharedResearchDatasets())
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

  /**
   * Explicit lifecycle change (PATCH): unpublish (back to draft), archive,
   * restore. Only a published study can share its dataset, so leaving
   * "published" also withdraws a shared dataset from the library.
   */
  async function changeStatus(experiment: ExperimentDraft, status: ExperimentStatus) {
    if (!researcherId || statusChangingExperimentId || experiment.status === status) return
    const withdrawsDataset = experiment.shareData && status !== 'published'
    const consequence = status === 'archived'
      ? 'Participants can no longer open it; its data is kept.'
      : experiment.status === 'published'
        ? 'Participants can no longer open it until you publish it again; its data is kept.'
        : 'It becomes an editable draft again; participants cannot open it until you publish it.'
    const verb = status === 'archived' ? 'Archive' : experiment.status === 'published' ? 'Unpublish' : 'Restore'
    const ok = window.confirm(
      `${verb} "${experiment.name}"? ${consequence}${withdrawsDataset ? ' Its shared dataset is removed from the library.' : ''}`,
    )
    if (!ok) return
    setStatusChangingExperimentId(experiment.id)
    setSharingError(null)
    try {
      const updated = await updateExperiment(researcherId, experiment.id, {
        status,
        ...(withdrawsDataset ? { shareData: false } : {}),
      })
      setExperiments((items) => items.map((item) => (item.id === experiment.id ? updated : item)))
      if (withdrawsDataset) {
        setSharedDatasets(await listAllSharedResearchDatasets())
      }
    } catch (error) {
      setSharingError(`"${experiment.name}" was not updated: ${error instanceof Error ? error.message : 'the server request failed'}.`)
    } finally {
      setStatusChangingExperimentId(null)
    }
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
        setShowRawJson(false)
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

  /** Server export (contract C15): streamed by the API, read through the authenticated client, saved as a file. */
  async function runExport(input: { format: 'csv' | 'json'; table?: ResearchTableName }) {
    if (!selectedStudy || exporting) return
    setExporting(true)
    setDatabaseError(null)
    try {
      const file = await downloadResearchExperimentExport(selectedStudy.experiment.id, input)
      downloadBlob(file.filename, file.blob)
    } catch (error) {
      setDatabaseError(error instanceof Error ? `Export failed: ${error.message}` : 'The export failed.')
    } finally {
      setExporting(false)
    }
  }

  function showDatabase(experiment: ExperimentDraft) {
    setSelectedExperimentId(experiment.id)
    setSelectedTable('videos')
    setShowRawJson(false)
    setDatabaseError(null)
    setEnrichmentMessage(null)
    setUpdatedVideos([])
    setDatabaseOpen(true)
  }

  async function clearSyntheticResults(experiment: ExperimentDraft) {
    const confirmed = window.confirm(
      `Delete every synthetic result of “${experiment.name}” (synthetic participants, their interactions and answers, LLM calls and ranking events)? This cannot be undone. The study can then be edited and run again.`,
    )
    if (!confirmed) return
    setClearingSyntheticId(experiment.id)
    setSyntheticMessage(null)
    try {
      const result = await clearResearchSyntheticResults(experiment.id)
      const removed = result.deleted.users + result.deleted.interactions + result.deleted.questionnaireResponses
        + result.deleted.syntheticLlmCalls + result.deleted.rankingEvents
      setSyntheticMessage(`${removed.toLocaleString()} synthetic rows were deleted.${result.locked
        ? ' The structure stays locked because the study has other data.'
        : ' The study structure can be edited again.'}`)
      setExperiments(await loadExperimentsFromBackend(researcherId))
      setDatabaseRevision((value) => value + 1)
    } catch (error) {
      setSyntheticMessage(error instanceof ApiError && error.code === RESEARCH_ERROR_CODES.syntheticRunActive
        ? 'A synthetic run is queued or running: wait until it has finished, then clear its results.'
        : `The synthetic results were not deleted: ${error instanceof Error ? error.message : 'the server request failed'}.`)
    } finally {
      setClearingSyntheticId(null)
    }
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
    enrichExperimentVideosFromBackend(experiment, youtubeApiKey, (progress, videos) => {
      setEnrichmentMessage(enrichmentLabel(progress))
      // Each batch answers with the rows it enriched: show them in place right away.
      if (videos.length > 0) {
        setUpdatedVideos((current) => {
          const byId = new Map(current.map((video) => [video.videoId, video]))
          for (const video of videos) byId.set(video.videoId, video)
          return Array.from(byId.values())
        })
      }
    })
      .then((summary) => {
        setEnrichmentMessage(enrichmentLabel({ ...summary, done: true }))
        setUpdatedVideos([])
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
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Link to="/guide" className="btn">
            Researcher guide
          </Link>
          <Link to="/researcher/experiments/new" className="btn btn-primary">
            Create new experiment
          </Link>
        </div>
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

      {databaseOpen && databaseLoading && !selectedStudy && (
        <div className="dash-db-empty" role="status" style={{ marginBottom: 16 }}>Loading the experiment database…</div>
      )}
      {databaseOpen && databaseError && !selectedStudy && (
        <div className="form-error" role="alert" style={{ marginBottom: 16 }}>{databaseError}</div>
      )}
      {selectedStudy && (
        <ExperimentDatabaseSection
          databasePreviewRef={databasePreviewRef}
          study={selectedStudy}
          experiments={experiments}
          enrichingExperimentId={enrichingExperimentId}
          openEnrichmentDialog={openEnrichmentDialog}
          exportStudyJson={() => void runExport({ format: 'json' })}
          exportTable={(format) => void runExport({ format, table: selectedTable })}
          exporting={exporting}
          showRawJson={showRawJson}
          setShowRawJson={setShowRawJson}
          closeDatabase={closeDatabase}
          selectDatabaseExperiment={selectDatabaseExperiment}
          databaseLoading={databaseLoading}
          databaseError={databaseError}
          enrichmentMessage={enrichmentMessage}
          selectedTable={selectedTable}
          selectTable={selectDatabaseTable}
          reloadKey={databaseRevision}
          updatedVideos={updatedVideos}
          clearSyntheticResults={(experiment) => void clearSyntheticResults(experiment)}
          clearingSynthetic={clearingSyntheticId !== null}
          syntheticMessage={syntheticMessage}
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
            changeStatus={(experiment, status) => void changeStatus(experiment, status)}
            statusChangingExperimentId={statusChangingExperimentId}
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
