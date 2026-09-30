import {
  deleteResearchExperiment,
  enrichResearchExperimentVideos,
  getResearchExperimentByCode,
  getResearchExperimentDatabase,
  getResearchExperimentTable,
  getSharedResearchDatasetDatabase,
  getMyResearchExperiments,
  getSharedResearchDatasetTable,
  listAllMyResearchExperiments,
  patchResearchExperiment,
  saveResearchExperimentDatabase,
  type ResearchExperimentSyncPayload,
  type ResearchUnavailableVideo,
  type ResearchVideoEnrichmentSummary,
} from '../../api/endpoints.ts'
import { ApiError } from '../../api/client.ts'
import type { RequestOptions } from '../../api/client.ts'
import type { TablePage } from '../../api/types.ts'
import {
  DATABASE_LIMITS,
  ENRICHMENT_LIMITS,
  EXPERIMENT_SAVE_FIELDS,
  MY_EXPERIMENTS_PAGE_LIMIT,
  RESEARCH_ERROR_CODES,
  SYNC_LIMITS,
  TABLE_PAGE_LIMIT,
  isExperimentStatus,
} from '../experimentContract.ts'
import { parseUserRows } from './algorithms.ts'
import { buildExperimentDatabase, buildExperimentDatabaseFromExistingDataset, isExperimentDefinitionTables } from './database.ts'
import { isExperimentDraft, normalizeExperimentDraft, normalizeSyncVersion } from './drafts.ts'
import { clearDraftShareIntent, loadExperiments, readDraftShareIntent, saveExperiments } from './storage.ts'
import type {
  ExistingDatasetSource,
  ExperimentDefinitionTables,
  ExperimentDraft,
  ExperimentImportTables,
  ExperimentInteractionRow,
  ExperimentRawImportField,
  ExperimentSaveDraft,
  ExperimentSyncDatabase,
  ExperimentSyncInteractionRow,
  ExperimentSyncUserRow,
  ExperimentSyncVideoRow,
  ExperimentTableCounts,
  ExperimentUserRow,
  ExperimentVideoRow,
  SharedDatasetTableCounts,
  VideoEnrichmentProgress,
  VideoEnrichmentSummary,
} from './types.ts'

/**
 * The researcher's experiments from the server (draft summaries, contract C2):
 * the server list is authoritative and replaces the local list cache, which
 * only renders the dashboard before the network answers.
 */
export async function loadExperimentsFromBackend(researcherId: string, options?: RequestOptions): Promise<ExperimentDraft[]> {
  const items = await listAllMyResearchExperiments(options)
  const experiments = items
    .filter(isExperimentDraft)
    .map((experiment) => normalizeExperimentDraft({ ...experiment, researcherId }))
  saveExperiments(experiments, researcherId)
  return experiments
}

export interface ResearchSaveWarning {
  code: string
  message: string
}

/**
 * The most recently updated experiments (the first `mine` page, updatedAt
 * desc): what a status poll needs — a synthetic run bumps its experiment's
 * `updatedAt`, so live runs are on this page. Merged into the list by the caller.
 */
export async function loadRecentExperimentsFromBackend(researcherId: string, options?: RequestOptions): Promise<ExperimentDraft[]> {
  const page = await getMyResearchExperiments({ limit: MY_EXPERIMENTS_PAGE_LIMIT.max }, options)
  return (Array.isArray(page.items) ? page.items : [])
    .filter(isExperimentDraft)
    .map((experiment) => normalizeExperimentDraft({ ...experiment, researcherId }))
}

/**
 * `current` with the rows of `recent` replaced (and new ones first); the list
 * cache is refreshed. `recent` is the first page (updatedAt desc): a known
 * experiment missing from it although it would be on it — the page is the
 * whole list, or the experiment is not older than the page's oldest row — was
 * deleted elsewhere and is dropped.
 */
export function mergeRecentExperiments(current: readonly ExperimentDraft[], recent: readonly ExperimentDraft[], researcherId: string): ExperimentDraft[] {
  const byId = new Map(recent.map((experiment) => [experiment.id, experiment]))
  const known = new Set(current.map((experiment) => experiment.id))
  const wholeList = recent.length < MY_EXPERIMENTS_PAGE_LIMIT.max
  const time = (value: string) => {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY
  }
  const oldestOnPage = recent.reduce((oldest, experiment) => Math.min(oldest, time(experiment.updatedAt)), Number.POSITIVE_INFINITY)
  const deletedElsewhere = (experiment: ExperimentDraft) => !byId.has(experiment.id)
    && (wholeList || time(experiment.updatedAt) > oldestOnPage)
  const merged = [
    ...recent.filter((experiment) => !known.has(experiment.id)),
    ...current.filter((experiment) => !deletedElsewhere(experiment)).map((experiment) => byId.get(experiment.id) ?? experiment),
  ]
  saveExperiments(merged, researcherId)
  return merged
}

/** Thrown when the server rejected a save because its copy moved on or the structure is locked (409, contracts C2/C11/C14). */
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

/** Maps the distinct 409 codes of `PUT …/database` to a conflict kind (by code, never by message text). */
export function syncConflictKind(code: string): ExperimentSyncConflictError['kind'] {
  if (code === RESEARCH_ERROR_CODES.codeTaken) return 'code'
  if (code === RESEARCH_ERROR_CODES.experimentLocked) return 'locked'
  return 'version'
}

function classifySyncConflict(experimentId: string, error: unknown): ExperimentSyncConflictError | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null
  return new ExperimentSyncConflictError(experimentId, syncConflictKind(error.code), error.message)
}

/**
 * `experiment` of a save: the writable draft fields — the server's schema is
 * strict, so server-owned fields (`researcherId`, run state,
 * `participantCount`, timestamps, the sharing flags) are never sent. `status`
 * is sent only when the save creates the experiment (status changes of an
 * existing one are PATCH only, and the server refuses it there); the raw
 * imports only when `includeRaw` says they changed (left out, the stored
 * value is kept).
 */
export function toSaveDraft(
  experiment: ExperimentDraft,
  options: { isNew: boolean; includeRaw?: Partial<Record<ExperimentRawImportField, boolean>> } = { isNew: true },
): ExperimentSaveDraft {
  const draft: Record<string, unknown> = {}
  for (const field of EXPERIMENT_SAVE_FIELDS) {
    if (field === 'status' && !options.isNew) continue
    if (isRawImportField(field) && !options.isNew && !options.includeRaw?.[field]) continue
    draft[field] = experiment[field]
  }
  return draft as ExperimentSaveDraft
}

const RAW_IMPORT_FIELDS: readonly ExperimentRawImportField[] = ['videoIds', 'interactions', 'metadata', 'userIds']

function isRawImportField(field: string): field is ExperimentRawImportField {
  return (RAW_IMPORT_FIELDS as readonly string[]).includes(field)
}

/** The identity of a video row (what every save of a video carries). */
export function identityVideoRow(video: ExperimentVideoRow | ExperimentSyncVideoRow): ExperimentSyncVideoRow {
  return {
    videoId: video.videoId,
    source: video.source,
    sourceId: video.sourceId,
    title: video.title,
    url: video.url,
    providerUrl: video.providerUrl,
    thumbnailUrl: video.thumbnailUrl,
    datasetName: video.datasetName,
    position: video.position,
    playable: video.playable,
    // An unsupported or platform-feed row is never enriched.
    ...(video.enrichmentStatus === 'skipped' ? { enrichmentStatus: 'skipped' } : {}),
  }
}

function syncUsers(users: ExperimentImportTables['users']): ExperimentSyncUserRow[] {
  return users.map((user) => ({
    userId: user.userId,
    profile: user.profile,
    algorithmId: user.algorithmId,
    assignmentSource: user.assignmentSource === 'manual' ? 'manual' : 'unassigned',
    joinedAt: user.joinedAt,
  }))
}

function syncInteractions(interactions: ExperimentImportTables['interactions']): ExperimentSyncInteractionRow[] {
  return interactions.map(({ experimentId: _experimentId, source: _source, ...interaction }) => interaction)
}

/**
 * `database` of a save: the imported tables in the save's row shapes (no
 * experimentId or source). `fullVideoRows` keeps the enrichment of the video
 * rows (only useful for video ids the study does not have yet: a study
 * created from a shared dataset); otherwise only their identity is sent.
 */
export function toSyncDatabase(tables: ExperimentImportTables, options: { fullVideoRows?: boolean } = {}): ExperimentSyncDatabase {
  return {
    videos: tables.videos.map(({ experimentId: _experimentId, ...video }) => (options.fullVideoRows ? video : identityVideoRow(video))),
    users: syncUsers(tables.users),
    interactions: syncInteractions(tables.interactions),
  }
}

/** UTF-8 size of a request body. */
export function jsonByteLength(value: unknown): number {
  const json = JSON.stringify(value)
  return typeof TextEncoder === 'undefined' ? json.length * 3 : new TextEncoder().encode(json).length
}

/** The save would exceed the server's body limit (`SYNC_LIMITS.maxBodyBytes`): nothing was sent. */
export class SaveTooLargeError extends Error {
  readonly bytes: number

  constructor(bytes: number) {
    const mib = (value: number) => (value / 1024 / 1024).toFixed(1)
    super(
      `This study is too large to save: the save would send ${mib(bytes)} MiB and the server accepts at most ${mib(SYNC_LIMITS.maxBodyBytes)} MiB. `
      + 'Import fewer interactions or participants (or a smaller dataset), then save again.',
    )
    this.name = 'SaveTooLargeError'
    this.bytes = bytes
  }
}

export interface SaveOptions {
  /** The draft as last saved; null when the save creates the experiment. Only the imports that changed since are sent. */
  saved: ExperimentDraft | null
  /** An "existing dataset" study built on a shared dataset (picked now, on creation or while editing a draft): the rows it copies. */
  source?: ExistingDatasetSource
  /** Editing an "existing dataset" study whose warm-up/training list changed: reads the stored video rows. */
  readStoredVideos?: () => Promise<ExperimentVideoRow[]>
  /** The server is busy with other large saves (503 SAVE_BUSY): the save is retried after `seconds`. */
  onBusyRetry?: (seconds: number, attempt: number) => void
}

export interface SaveResult {
  experiment: ExperimentDraft
  /** Non-blocking notes of the server (`RESEARCH_SAVE_WARNING_CODES`), shown after the save. */
  warnings: ResearchSaveWarning[]
}

/** The configured video lists a save derives video rows from (warm-up, training, the video list, the interaction CSV). */
function videoListInputs(experiment: ExperimentDraft): string {
  return [experiment.warmupVideoIds, experiment.experimentPurpose === 'training' ? experiment.trainingVideoIds : '', experiment.videoIds, experiment.interactions, experiment.datasetName].join('\u0000')
}

/**
 * The imported participant rows as the server would store them. They depend on
 * the participant CSV and on the assignment mode and the arms (only manual
 * assignment reads the arm column; an unknown arm becomes ''), so a mode or arm
 * change with the same CSV must re-send them (REVIEW-3B N2).
 */
function derivedUserRows(experiment: ExperimentDraft): string {
  return JSON.stringify(syncUsers(parseUserRows(experiment.userIds, experiment)))
}

/** Video ids the warm-up/training lists add to an "existing dataset" study. */
function configuredVideoIds(experiment: ExperimentDraft): Set<string> {
  return new Set(buildExperimentDatabase(experiment).videos.map((video) => video.videoId).filter((id) => id !== 'platform-feed'))
}

/**
 * The body of a save (API-CONTRACT.md "Saving a study"): a new experiment
 * sends every import; an existing one only the tables whose inputs changed
 * (a table left out keeps its stored rows), video rows as identities. A new
 * study built on a shared dataset first tries the full rows (their
 * enrichment is copied), then identities only (the new study re-enriches)
 * when the full rows would exceed the body limit.
 */
export async function buildSaveBody(experiment: ExperimentDraft, options: SaveOptions): Promise<ResearchExperimentSyncPayload> {
  const { saved, source } = options
  // Creating, or (re)building an existing-dataset study on a shared dataset just picked: every import is sent.
  if (!saved || (source && experiment.datasetMode === 'existing')) {
    const tables = source ? buildExperimentDatabaseFromExistingDataset(experiment, source) : buildExperimentDatabase(experiment)
    const draft = saved
      ? toSaveDraft(experiment, { isNew: false, includeRaw: { videoIds: true, interactions: true, metadata: true, userIds: true } })
      : toSaveDraft(experiment, { isNew: true })
    if (source) {
      const full = { experiment: draft, database: toSyncDatabase(tables, { fullVideoRows: true }) }
      if (jsonByteLength(full) <= SYNC_LIMITS.maxBodyBytes) return full
    }
    return { experiment: draft, database: toSyncDatabase(tables) }
  }

  const database: ExperimentSyncDatabase = {}
  const videoListsChanged = videoListInputs(experiment) !== videoListInputs(saved)
  if (experiment.datasetMode === 'existing') {
    // The dataset's rows stay as stored; only a changed warm-up/training list
    // adds video rows — then every video goes as an identity (a sent table replaces the stored one).
    if (videoListsChanged && options.readStoredVideos) {
      // A warm-up/training video removed from the lists leaves the study (it
      // must not stay a ranking candidate, REVIEW-3B R5): the stored rows are
      // the dataset's plus the lists' of the last save.
      const now = configuredVideoIds(experiment)
      const removed = new Set(Array.from(configuredVideoIds(saved)).filter((id) => !now.has(id)))
      const stored = (await options.readStoredVideos()).filter((video) => !removed.has(video.videoId))
      const tables = buildExperimentDatabaseFromExistingDataset(experiment, { videos: stored, users: [], interactions: [] })
      database.videos = tables.videos.map(identityVideoRow)
    }
    return { experiment: toSaveDraft(experiment, { isNew: false }), database }
  }

  const includeRaw: Partial<Record<ExperimentRawImportField, boolean>> = {
    videoIds: experiment.videoIds !== saved.videoIds,
    interactions: experiment.interactions !== saved.interactions,
    metadata: experiment.metadata !== saved.metadata,
    userIds: experiment.userIds !== saved.userIds || derivedUserRows(experiment) !== derivedUserRows(saved),
  }
  if (videoListsChanged || includeRaw.interactions || includeRaw.userIds || experiment.datasetMode !== saved.datasetMode) {
    const tables = buildExperimentDatabase(experiment)
    if (videoListsChanged || experiment.datasetMode !== saved.datasetMode) database.videos = tables.videos.map(identityVideoRow)
    if (includeRaw.interactions || experiment.datasetMode !== saved.datasetMode) {
      includeRaw.interactions = true
      database.interactions = syncInteractions(tables.interactions)
    }
    if (includeRaw.userIds || experiment.datasetMode !== saved.datasetMode) {
      includeRaw.userIds = true
      database.users = syncUsers(tables.users)
    }
  }
  return { experiment: toSaveDraft(experiment, { isNew: false, includeRaw }), database }
}

/** How often a save is retried while the server answers 503 SAVE_BUSY. */
export const SAVE_BUSY_MAX_RETRIES = 4

/**
 * Bodies from this size go through the server's save gate (8 slots up to
 * 4 MiB, 2 above): they may get 503 SAVE_BUSY, and once admitted the body must
 * arrive within 60 s or the server closes the connection (nothing is saved).
 */
export const SAVE_GATE_MIN_BYTES = 256 * 1024
/** How often a gated save is re-sent after the connection dropped (the 60 s body deadline, a flaky upload). */
export const SAVE_NETWORK_MAX_RETRIES = 2

/** fetch rejects with a TypeError when the connection fails or is closed by the server. */
function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof ApiError && error.status === 0 && error.code !== 'ABORTED')
}

/**
 * PUT with the busy-server rule: 503 SAVE_BUSY → wait `Retry-After` (growing),
 * same body again. A gated (large) save whose connection dropped is re-sent
 * too: the server closed it before the body arrived (60 s deadline), so
 * nothing was saved; a save that did commit answers the retry with a version
 * conflict, never a double write.
 */
export async function putWithBusyRetry(
  experimentId: string,
  body: ResearchExperimentSyncPayload,
  onBusyRetry?: SaveOptions['onBusyRetry'],
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  const gated = jsonByteLength(body) >= SAVE_GATE_MIN_BYTES
  let networkRetries = 0
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await saveResearchExperimentDatabase(experimentId, body)
    } catch (error) {
      if (gated && isNetworkFailure(error) && networkRetries < SAVE_NETWORK_MAX_RETRIES) {
        networkRetries += 1
        onBusyRetry?.(5, attempt + 1)
        await wait(5_000)
        continue
      }
      const busy = error instanceof ApiError && error.status === 503 && error.code === RESEARCH_ERROR_CODES.saveBusy
      if (!busy || attempt >= SAVE_BUSY_MAX_RETRIES) {
        if (busy) throw new Error('The server is busy saving other large studies. Nothing was lost: try again in a minute.')
        throw error
      }
      const seconds = Math.min(60, Math.max(1, error.retryAfterSeconds ?? 5) * 2 ** attempt)
      onBusyRetry?.(seconds, attempt + 1)
      await wait(seconds * 1000)
    }
  }
}

/**
 * Saves a draft (contract C2): `PUT …/database` with the current
 * syncVersion, then refreshes the local list cache. The body is built by
 * `buildSaveBody` (only what changed for an existing experiment) and checked
 * against the body limit before anything is sent (SaveTooLargeError). A save
 * never changes the status of an existing experiment (status changes are
 * PATCHes), so the returned draft carries the server's status. Throws
 * ExperimentSyncConflictError on 409.
 */
export async function upsertExperiment(
  experiment: ExperimentDraft,
  researcherId: string,
  options: SaveOptions,
): Promise<SaveResult> {
  const ownedExperiment = normalizeExperimentDraft({ ...experiment, researcherId })
  const body = await buildSaveBody(ownedExperiment, options)
  const bytes = jsonByteLength(body)
  if (bytes > SYNC_LIMITS.maxBodyBytes) throw new SaveTooLargeError(bytes)
  let syncVersion: number
  let status: ExperimentDraft['status']
  let warnings: ResearchSaveWarning[]
  try {
    const result = await putWithBusyRetry(ownedExperiment.id, body, options.onBusyRetry)
    syncVersion = normalizeSyncVersion(result?.syncVersion)
    status = isExperimentStatus(result?.status) ? result.status : ownedExperiment.status
    warnings = Array.isArray(result?.warnings)
      ? result.warnings.filter((warning): warning is ResearchSaveWarning => Boolean(warning) && typeof warning.code === 'string' && typeof warning.message === 'string')
      : []
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) throw new SaveTooLargeError(bytes)
    throw classifySyncConflict(ownedExperiment.id, error) ?? error
  }
  const saved: ExperimentDraft = { ...ownedExperiment, syncVersion, status }
  saveExperiments([saved, ...loadExperiments(researcherId).filter((item) => item.id !== saved.id)], researcherId)
  return { experiment: saved, warnings }
}

/** Every video row of a study (owner tables, page by page): the identities an "existing dataset" edit re-sends. */
export function readStudyVideoRows(experimentId: string): Promise<ExperimentVideoRow[]> {
  return readAllTableRows<ExperimentVideoRow>(
    'videos',
    (cursor) => getResearchExperimentTable<ExperimentVideoRow>(experimentId, 'videos', { cursor, limit: TABLE_PAGE_LIMIT.max }),
  )
}

/**
 * Safe field-level update (status / sharing flags, strict PATCH). The server
 * answers with the updated draft summary (new syncVersion), which replaces the
 * local copy. A 404 means the experiment was deleted elsewhere: the local copy
 * is dropped and the error propagates.
 */
export async function updateExperiment(
  researcherId: string,
  id: string,
  patch: Pick<Partial<ExperimentDraft>, 'status' | 'shareData' | 'shareAlgorithm'>,
): Promise<ExperimentDraft> {
  let updated: ExperimentDraft
  // Publishing a draft applies the sharing choice saved with it (the builder's "Share data").
  const shareIntent = patch.status === 'published' && patch.shareData === undefined ? readDraftShareIntent(researcherId, id) : null
  try {
    const response = await patchResearchExperiment(id, {
      status: patch.status,
      shareData: patch.shareData ?? shareIntent ?? undefined,
      shareAlgorithm: patch.shareAlgorithm,
    })
    if (!isExperimentDraft(response?.experiment)) throw new Error('The server returned an invalid experiment.')
    updated = normalizeExperimentDraft({ ...response.experiment, researcherId })
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      saveExperiments(loadExperiments(researcherId).filter((item) => item.id !== id), researcherId)
      throw new Error('This experiment no longer exists on the server. It was removed from this browser.')
    }
    throw error
  }
  if (updated.status !== 'draft') clearDraftShareIntent(researcherId, id)
  const cached = loadExperiments(researcherId)
  saveExperiments(
    cached.some((item) => item.id === id) ? cached.map((item) => (item.id === id ? updated : item)) : [updated, ...cached],
    researcherId,
  )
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
}

/* ---------- study payloads (contract C15) ---------- */

export interface LoadedStudy {
  experiment: ExperimentDraft
  database: ExperimentDefinitionTables
}

export interface OwnedStudy extends LoadedStudy {
  counts: ExperimentTableCounts
  /** Videos participants reported they could not play (most reported first). */
  unavailableVideos: ResearchUnavailableVideo[]
}

function isUnavailableVideo(value: unknown): value is ResearchUnavailableVideo {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<ResearchUnavailableVideo>
  return typeof row.videoId === 'string' && typeof row.participants === 'number' && typeof row.lastReportedAt === 'string'
}

function normalizeCounts<T extends string>(value: unknown, keys: readonly T[]): Record<T, number> {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const counts = {} as Record<T, number>
  for (const key of keys) {
    const parsed = Number(source[key])
    counts[key] = Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0
  }
  return counts
}

const OWNER_COUNT_KEYS = ['videos', 'users', 'interactions', 'questionnaireResponses', 'syntheticLlmCalls', 'rankingEvents'] as const
const SHARED_COUNT_KEYS = ['videos', 'users', 'interactions', 'questionnaireResponses'] as const

/**
 * Owner view of one experiment: the complete draft (raw imports included),
 * the definition tables and the row counts. The local list cache is refreshed
 * with the draft.
 */
export async function loadOwnedStudy(experimentId: string, researcherId?: string, options?: RequestOptions): Promise<OwnedStudy | null> {
  const response = await getResearchExperimentDatabase(experimentId, options)
  if (!isExperimentDraft(response.experiment) || !isExperimentDefinitionTables(response.database)) return null
  const experiment = normalizeExperimentDraft({
    ...response.experiment,
    researcherId: response.experiment.researcherId ?? researcherId,
  })
  if (researcherId) {
    const experiments = loadExperiments(researcherId)
    saveExperiments([experiment, ...experiments.filter((item) => item.id !== experiment.id)], researcherId)
  }
  if (!Array.isArray(response.unavailableVideos) || !response.unavailableVideos.every(isUnavailableVideo)) return null
  return {
    experiment,
    database: response.database,
    counts: normalizeCounts(response.counts, OWNER_COUNT_KEYS),
    unavailableVideos: response.unavailableVideos,
  }
}

/** The owner's experiment with this code (any status), or null when the caller does not own one. */
export async function loadOwnedStudyByCode(code: string, researcherId: string): Promise<OwnedStudy | null> {
  const normalized = code.trim().toUpperCase()
  const match = (await listAllMyResearchExperiments())
    .filter(isExperimentDraft)
    .find((experiment) => experiment.code.toUpperCase() === normalized)
  if (!match) return null
  return loadOwnedStudy(match.id, researcherId)
}

/** A published study as participants see it (404 for invite-only studies without access, drafts and synthetic studies). */
export async function loadPublishedStudyByCode(code: string, options?: RequestOptions): Promise<LoadedStudy | null> {
  const response = await getResearchExperimentByCode(code, options)
  if (!isExperimentDraft(response.experiment) || !isExperimentDefinitionTables(response.database)) return null
  return { experiment: normalizeExperimentDraft(response.experiment), database: response.database }
}

export interface SharedDatasetSummary extends LoadedStudy {
  counts: SharedDatasetTableCounts
}

export async function loadSharedDatasetSummary(datasetId: string, options?: RequestOptions): Promise<SharedDatasetSummary> {
  const response = await getSharedResearchDatasetDatabase(datasetId, options)
  if (!isExperimentDraft(response.experiment) || !isExperimentDefinitionTables(response.database)) {
    throw new Error('The shared dataset response is invalid.')
  }
  return {
    experiment: normalizeExperimentDraft(response.experiment),
    database: response.database,
    counts: normalizeCounts(response.counts, SHARED_COUNT_KEYS),
  }
}

/* ---------- reading whole tables page by page ---------- */

export class TableTooLargeError extends Error {
  constructor(table: string, limit: number) {
    super(`The ${table} table has more than ${limit.toLocaleString()} rows, more than one study can import.`)
    this.name = 'TableTooLargeError'
  }
}

/**
 * Follows `nextCursor` of a tables endpoint until the end. `keep` selects the
 * rows to return; at most `maxRows` kept rows are allowed (TableTooLargeError
 * beyond). Bounded against a cursor that never ends.
 */
export async function readAllTableRows<T>(
  table: string,
  readPage: (cursor: string | null) => Promise<TablePage<T>>,
  options: { keep?: (row: T) => boolean; maxRows?: number; onProgress?: (read: number, total: number) => void } = {},
): Promise<T[]> {
  const maxRows = options.maxRows ?? DATABASE_LIMITS.maxRowsPerTable
  const rows: T[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  let read = 0
  for (let page = 0; page < 10_000; page += 1) {
    const result: TablePage<T> = await readPage(cursor)
    const items = Array.isArray(result.items) ? result.items : []
    read += items.length
    for (const item of items) {
      if (options.keep && !options.keep(item)) continue
      rows.push(item)
      if (rows.length > maxRows) throw new TableTooLargeError(table, maxRows)
    }
    options.onProgress?.(read, Number(result.total) || read)
    cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : null
    if (!cursor || seen.has(cursor)) break
    seen.add(cursor)
  }
  return rows
}

/**
 * A shared dataset's (anonymized) videos, participants and interactions, to
 * build a new study on. Synthetic results are never copied: synthetic
 * participants (`source: 'synthetic'`) are dropped, and so are their
 * interactions — only the `imported` and `runtime` interactions are read (the
 * server filters by source), and any row of a dropped participant is skipped.
 */
export async function loadSharedDatasetRows(
  datasetId: string,
  onProgress?: (message: string) => void,
): Promise<ExistingDatasetSource> {
  const limit = TABLE_PAGE_LIMIT.max
  const videos = await readAllTableRows<ExperimentVideoRow>(
    'videos',
    (cursor) => getSharedResearchDatasetTable<ExperimentVideoRow>(datasetId, 'videos', { cursor, limit }),
  )
  onProgress?.('Loading participants…')
  const syntheticUserIds = new Set<string>()
  const users = await readAllTableRows<ExperimentUserRow>(
    'users',
    (cursor) => getSharedResearchDatasetTable<ExperimentUserRow>(datasetId, 'users', { cursor, limit }),
    {
      keep: (row) => {
        if (row.source !== 'synthetic') return true
        syntheticUserIds.add(row.userId)
        return false
      },
    },
  )
  const maxRows = DATABASE_LIMITS.maxRowsPerTable
  const interactions: ExperimentInteractionRow[] = []
  for (const source of SHARED_INTERACTION_SOURCES) {
    const rows = await readAllTableRows<ExperimentInteractionRow>(
      'interactions',
      (cursor) => getSharedResearchDatasetTable<ExperimentInteractionRow>(datasetId, 'interactions', { cursor, limit, source }),
      {
        keep: (row) => row.source !== 'synthetic' && !syntheticUserIds.has(row.userId),
        maxRows: maxRows - interactions.length,
        onProgress: (read, total) => onProgress?.(`Loading ${source} interactions… ${read.toLocaleString()} of ${total.toLocaleString()} rows read`),
      },
    )
    interactions.push(...rows)
  }
  return { videos, users, interactions }
}

/** The interaction sources a study built on a shared dataset copies (never `synthetic`). */
const SHARED_INTERACTION_SOURCES = ['imported', 'runtime'] as const

/* ---------- enrichment (contract C5) ---------- */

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
 * `onProgress` receives cumulative totals and the full video rows each batch
 * updated (merge them into whatever the caller displays).
 */
export async function enrichExperimentVideosFromBackend(
  experiment: Pick<ExperimentDraft, 'id'>,
  youtubeApiKey = '',
  onProgress?: (progress: VideoEnrichmentProgress, updatedVideos: ExperimentVideoRow[]) => void,
): Promise<VideoEnrichmentSummary> {
  const totals: VideoEnrichmentSummary = { scanned: 0, enriched: 0, partial: 0, skipped: 0, failed: 0, remaining: 0, batches: 0 }
  let previousRemaining = Number.POSITIVE_INFINITY
  for (let batch = 0; batch < MAX_ENRICHMENT_BATCHES; batch += 1) {
    const response = await enrichResearchExperimentVideos(experiment.id, {
      force: batch === 0,
      limit: ENRICHMENT_LIMITS.batchLimit.default,
      youtubeApiKey: youtubeApiKey.trim(),
    })
    if (!isVideoEnrichmentSummary(response.summary)) break
    const updatedVideos = Array.isArray(response.videos) ? response.videos : []
    const summary = response.summary
    totals.batches += 1
    totals.scanned += summary.scanned
    totals.enriched += summary.enriched
    totals.partial += summary.partial
    totals.skipped += summary.skipped
    totals.failed += summary.failed
    totals.remaining = Math.max(0, Number(summary.remaining) || 0)
    const done = totals.remaining === 0
    onProgress?.({ ...totals, done }, updatedVideos)
    if (done) break
    const progressed = summary.scanned > 0 || totals.remaining < previousRemaining
    previousRemaining = totals.remaining
    if (!progressed) break
  }
  onProgress?.({ ...totals, done: true }, [])
  return totals
}

/** Rows of `current` replaced by the enriched rows with the same video id (order kept). */
export function mergeEnrichedVideos<T extends { videoId: string }>(current: T[], updated: readonly ExperimentVideoRow[]): T[] {
  if (updated.length === 0) return current
  const byId = new Map(updated.map((video) => [video.videoId, video]))
  return current.map((row) => {
    const fresh = byId.get(row.videoId)
    if (!fresh) return row
    const next = { ...row } as Record<string, unknown>
    for (const key of Object.keys(row)) if (key in fresh) next[key] = (fresh as unknown as Record<string, unknown>)[key]
    return next as T
  })
}
