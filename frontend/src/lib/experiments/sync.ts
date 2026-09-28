import {
  deleteResearchExperiment,
  enrichResearchExperimentVideos,
  getResearchExperimentByCode,
  getResearchExperimentDatabase,
  listAllMyResearchExperiments,
  patchResearchExperiment,
  saveResearchExperimentDatabase,
  type ResearchVideoEnrichmentSummary,
} from '../../api/endpoints.ts'
import { ApiError } from '../../api/client.ts'
import { ENRICHMENT_LIMITS, RESEARCH_ERROR_CODES } from '../experimentContract.ts'
import {
  buildExperimentDatabase,
  buildExperimentDatabaseFromExistingDataset,
  isExperimentDatabase,
  loadExperimentDatabase,
  mergeExperimentDatabases,
  saveExperimentDatabase,
} from './database.ts'
import { isExperimentDraft, normalizeExperimentDraft, normalizeSyncVersion } from './drafts.ts'
import { databaseStorageKey, loadExperiments, removeStorage, saveExperiments } from './storage.ts'
import type { ExperimentDatabase, ExperimentDraft, VideoEnrichmentProgress, VideoEnrichmentSummary } from './types.ts'

export interface ExperimentReconciliation {
  /** What the dashboard should show, server copy first. */
  experiments: ExperimentDraft[]
  /** Local drafts that were never saved to the server (syncVersion 0) and are unknown there. */
  neverSynced: ExperimentDraft[]
  /** Local copies that had been synced (syncVersion > 0) but no longer exist on the server: deleted elsewhere. */
  deletedRemotely: ExperimentDraft[]
}

/**
 * Pure merge rule (contract C2): the server is authoritative.
 * - An id the server lists wins over the local copy unless the local copy carries
 *   a strictly higher syncVersion (only possible after a server restore); clocks
 *   are never compared.
 * - A local copy with syncVersion > 0 that the server no longer lists was deleted
 *   elsewhere and is dropped.
 * - Only never-synced local drafts (syncVersion 0) survive without a server copy;
 *   the caller uploads them.
 */
export function reconcileExperiments(local: ExperimentDraft[], server: ExperimentDraft[]): ExperimentReconciliation {
  const serverById = new Map(server.map((experiment) => [experiment.id, experiment]))
  const merged = new Map<string, ExperimentDraft>()
  const neverSynced: ExperimentDraft[] = []
  const deletedRemotely: ExperimentDraft[] = []

  for (const experiment of server) merged.set(experiment.id, experiment)
  for (const experiment of local) {
    const remote = serverById.get(experiment.id)
    if (remote) {
      if (experiment.syncVersion > remote.syncVersion) merged.set(experiment.id, experiment)
      continue
    }
    if (experiment.syncVersion > 0) {
      deletedRemotely.push(experiment)
      continue
    }
    neverSynced.push(experiment)
    merged.set(experiment.id, experiment)
  }

  const experiments = Array.from(merged.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  )
  return { experiments, neverSynced, deletedRemotely }
}

export async function loadExperimentsFromBackend(researcherId: string): Promise<ExperimentDraft[]> {
  const items = await listAllMyResearchExperiments()
  const backendExperiments = items.filter(isExperimentDraft).map((experiment) =>
    normalizeExperimentDraft({ ...experiment, researcherId }),
  )
  const reconciliation = reconcileExperiments(loadExperiments(researcherId), backendExperiments)

  for (const experiment of reconciliation.deletedRemotely) removeStorage(databaseStorageKey(experiment.id))

  // Never-synced local drafts are uploaded once; a failure keeps them local so
  // nothing is lost, and the next dashboard load retries.
  const uploaded = new Map<string, ExperimentDraft>()
  await Promise.all(reconciliation.neverSynced.map(async (experiment) => {
    try {
      const database = loadExperimentDatabase(experiment)
      const result = await saveResearchExperimentDatabase(experiment.id, { experiment, database })
      uploaded.set(experiment.id, { ...experiment, syncVersion: normalizeSyncVersion(result?.syncVersion) })
      saveExperimentDatabase(database)
    } catch {
      /* Keep the local draft; surfaced again on the next load. */
    }
  }))

  const experiments = reconciliation.experiments.map((experiment) => uploaded.get(experiment.id) ?? experiment)
  saveExperiments(experiments, researcherId)
  return experiments
}

/** Thrown when the server rejected a save because its copy moved on (409 CONFLICT, contract C2). */
export class ExperimentSyncConflictError extends Error {
  readonly experimentId: string
  readonly kind: 'version' | 'code' | 'locked'

  constructor(experimentId: string, kind: ExperimentSyncConflictError['kind'], message: string) {
    super(message)
    this.name = 'ExperimentSyncConflictError'
    this.experimentId = experimentId
    this.kind = kind
  }
}

/** Maps the distinct 409 codes of `PUT …/database` (contract C11) to a conflict kind. */
export function syncConflictKind(code: string): ExperimentSyncConflictError['kind'] {
  if (code === RESEARCH_ERROR_CODES.codeTaken) return 'code'
  if (code === RESEARCH_ERROR_CODES.experimentLocked) return 'locked'
  return 'version'
}

function classifySyncConflict(experimentId: string, error: unknown): ExperimentSyncConflictError | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null
  return new ExperimentSyncConflictError(experimentId, syncConflictKind(error.code), error.message)
}

async function syncExperimentDatabase(experiment: ExperimentDraft, database: ExperimentDatabase): Promise<number> {
  if (!experiment.researcherId) return experiment.syncVersion
  try {
    const result = await saveResearchExperimentDatabase(experiment.id, { experiment, database })
    return normalizeSyncVersion(result?.syncVersion)
  } catch (error) {
    throw classifySyncConflict(experiment.id, error) ?? error
  }
}

/**
 * Saves an experiment to the server first (PUT …/database, echoing the current
 * syncVersion) and only then refreshes the local cache. Resolves to the saved
 * experiment carrying the server's new syncVersion. Throws
 * ExperimentSyncConflictError on 409 so the caller can offer to reload.
 */
export async function upsertExperiment(
  experiment: ExperimentDraft,
  researcherId: string,
  sourceDatabase?: ExperimentDatabase,
): Promise<ExperimentDraft> {
  const ownedExperiment = normalizeExperimentDraft({ ...experiment, researcherId })
  const database = sourceDatabase
    ? buildExperimentDatabaseFromExistingDataset(ownedExperiment, sourceDatabase)
    : loadExperimentDatabase(ownedExperiment)
  const syncVersion = await syncExperimentDatabase(ownedExperiment, database)
  const saved: ExperimentDraft = { ...ownedExperiment, syncVersion }
  const experiments = loadExperiments(researcherId)
  saveExperiments([saved, ...experiments.filter((item) => item.id !== saved.id)], researcherId)
  saveExperimentDatabase(database)
  return saved
}

/**
 * Safe field-level update (status / sharing flags). The server answers with the
 * updated draft (new syncVersion), which replaces the local copy. A 404 for a
 * never-synced local draft creates it; a 404 for a synced one means it was
 * deleted elsewhere, so the local copy is removed and the error propagates.
 */
export async function updateExperiment(
  researcherId: string,
  id: string,
  patch: Pick<Partial<ExperimentDraft>, 'status' | 'shareData' | 'shareAlgorithm'>,
): Promise<ExperimentDraft | null> {
  const experiments = loadExperiments(researcherId)
  const existing = experiments.find((item) => item.id === id)
  if (!existing) return null

  let updated: ExperimentDraft
  try {
    const response = await patchResearchExperiment(id, {
      status: patch.status,
      shareData: patch.shareData,
      shareAlgorithm: patch.shareAlgorithm,
    })
    updated = isExperimentDraft(response?.experiment)
      ? normalizeExperimentDraft({ ...response.experiment, researcherId })
      : normalizeExperimentDraft({ ...existing, ...patch, researcherId, updatedAt: new Date().toISOString() })
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error
    if (existing.syncVersion > 0) {
      saveExperiments(experiments.filter((item) => item.id !== id), researcherId)
      removeStorage(databaseStorageKey(id))
      throw new Error('This experiment no longer exists on the server. It was removed from this browser.')
    }
    const candidate = normalizeExperimentDraft({ ...existing, ...patch, researcherId, updatedAt: new Date().toISOString() })
    updated = await upsertExperiment(candidate, researcherId)
  }

  saveExperiments(loadExperiments(researcherId).map((item) => (item.id === id ? updated : item)), researcherId)
  return updated
}

/**
 * Deletes on the server first (404 counts as already gone) and only then
 * forgets the local copy. Any other failure propagates and leaves the local
 * copy in place so the dashboard can report it.
 */
export async function deleteExperiment(researcherId: string, id: string): Promise<void> {
  try {
    await deleteResearchExperiment(id)
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error
  }
  saveExperiments(loadExperiments(researcherId).filter((item) => item.id !== id), researcherId)
  removeStorage(databaseStorageKey(id))
}

export async function loadExperimentDatabaseFromBackend(experiment: ExperimentDraft): Promise<ExperimentDatabase | null> {
  const response = await getResearchExperimentDatabase(experiment.id)
  if (!isExperimentDraft(response.experiment) || !isExperimentDatabase(response.database)) return null
  const database = mergeExperimentDatabases(buildExperimentDatabase(experiment), response.database)
  saveExperimentDatabase(database)
  return database
}

/**
 * Owner view of one experiment (definition + database) from the server,
 * validated and normalised; the local cache is refreshed as a side effect.
 */
export async function loadOwnedExperimentFromBackend(
  experimentId: string,
  researcherId?: string,
): Promise<{ experiment: ExperimentDraft; database: ExperimentDatabase } | null> {
  const response = await getResearchExperimentDatabase(experimentId)
  if (!isExperimentDraft(response.experiment) || !isExperimentDatabase(response.database)) return null
  const experiment = normalizeExperimentDraft({
    ...response.experiment,
    researcherId: response.experiment.researcherId ?? researcherId,
  })
  const database = mergeExperimentDatabases(buildExperimentDatabase(experiment), response.database)
  saveExperimentDatabase(database)
  if (researcherId) {
    const experiments = loadExperiments(researcherId)
    saveExperiments([experiment, ...experiments.filter((item) => item.id !== experiment.id)], researcherId)
  }
  return { experiment, database }
}

/** Researcher preview of an own draft by code: lists own experiments, then loads the match. */
export async function loadOwnedExperimentByCodeFromBackend(
  code: string,
  researcherId: string,
): Promise<{ experiment: ExperimentDraft; database: ExperimentDatabase } | null> {
  const normalized = code.trim().toUpperCase()
  const match = (await listAllMyResearchExperiments())
    .filter(isExperimentDraft)
    .find((experiment) => experiment.code.toUpperCase() === normalized)
  if (!match) return null
  return loadOwnedExperimentFromBackend(match.id, researcherId)
}

export async function loadPublishedExperimentByCodeFromBackend(
  code: string,
): Promise<{ experiment: ExperimentDraft; database: ExperimentDatabase } | null> {
  const response = await getResearchExperimentByCode(code)
  if (!isExperimentDraft(response.experiment) || !isExperimentDatabase(response.database)) return null
  const experiment = normalizeExperimentDraft(response.experiment)
  const database = mergeExperimentDatabases(buildExperimentDatabase(experiment), response.database)
  saveExperimentDatabase(database)
  return { experiment, database }
}

function isVideoEnrichmentSummary(value: unknown): value is ResearchVideoEnrichmentSummary {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<ResearchVideoEnrichmentSummary>
  return typeof candidate.scanned === 'number' &&
    typeof candidate.enriched === 'number' &&
    typeof candidate.partial === 'number' &&
    typeof candidate.skipped === 'number' &&
    typeof candidate.failed === 'number'
}

const MAX_ENRICHMENT_BATCHES = 400

/**
 * Runs video enrichment to completion (contract C5): the first request carries
 * `force` so every video is re-queued, then bounded batches follow with
 * `force: false` until `summary.remaining === 0` or a batch makes no progress.
 * `onProgress` receives cumulative totals after each batch; the local database
 * cache is refreshed from every response.
 */
export async function enrichExperimentVideosFromBackend(
  experiment: ExperimentDraft,
  youtubeApiKey = '',
  onProgress?: (progress: VideoEnrichmentProgress) => void,
): Promise<VideoEnrichmentSummary> {
  const totals: VideoEnrichmentSummary = { scanned: 0, enriched: 0, partial: 0, skipped: 0, failed: 0, remaining: 0, batches: 0 }
  let previousRemaining = Number.POSITIVE_INFINITY
  for (let batch = 0; batch < MAX_ENRICHMENT_BATCHES; batch += 1) {
    const response = await enrichResearchExperimentVideos(experiment.id, {
      force: batch === 0,
      limit: ENRICHMENT_LIMITS.batchLimit.default,
      youtubeApiKey: youtubeApiKey.trim(),
    })
    if (isExperimentDatabase(response.database)) {
      saveExperimentDatabase(mergeExperimentDatabases(buildExperimentDatabase(experiment), response.database))
    }
    if (!isVideoEnrichmentSummary(response.summary)) break
    const summary = response.summary
    totals.batches += 1
    totals.scanned += summary.scanned
    totals.enriched += summary.enriched
    totals.partial += summary.partial
    totals.skipped += summary.skipped
    totals.failed += summary.failed
    totals.remaining = Math.max(0, Number(summary.remaining) || 0)
    const done = totals.remaining === 0
    onProgress?.({ ...totals, done })
    if (done) break
    const progressed = summary.scanned > 0 || totals.remaining < previousRemaining
    previousRemaining = totals.remaining
    if (!progressed) break
  }
  onProgress?.({ ...totals, done: true })
  return totals
}
