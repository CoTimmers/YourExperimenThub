import { parseExperiments, withResearcherId } from './drafts.ts'
import type { ExperimentDatabase, ExperimentDraft } from './types.ts'

/*
 * Browser storage is an editing cache only: the server owns experiments,
 * assignments, interactions and questionnaire answers. Stored blobs carry a
 * storage schema version (RESEARCH_STORAGE_VERSION) that is migrated
 * explicitly in migrateResearchStorage(); it is unrelated to the export file
 * schema (EXPERIMENT_DATABASE_EXPORT_SCHEMA) written by experimentDatabaseJson().
 */
const RESEARCH_STORAGE_VERSION = 2

const STORAGE_VERSION_KEY = 'yeh.research.storage.version'
const LEGACY_STORAGE_KEY = 'yeh.researcher.experiments.v1'
const LEGACY_PERSONAL_STORAGE_PREFIX = `${LEGACY_STORAGE_KEY}.user.`
const LEGACY_DATABASE_STORAGE_PREFIX = 'yeh.experiment.database.v1.'
const PERSONAL_STORAGE_PREFIX = `yeh.researcher.experiments.v${RESEARCH_STORAGE_VERSION}.user.`
const DATABASE_STORAGE_PREFIX = `yeh.experiment.database.v${RESEARCH_STORAGE_VERSION}.`

/* ---------- guarded storage access ---------- */

export function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** Returns false instead of throwing on QuotaExceededError / disabled storage. */
export function writeStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    /* Nothing to remove or storage is unavailable. */
  }
}

function storageKeys(): string[] {
  const keys: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key) keys.push(key)
    }
  } catch {
    /* Storage unavailable: behave as empty. */
  }
  return keys
}

function storageKey(researcherId: string): string {
  return `${PERSONAL_STORAGE_PREFIX}${researcherId}`
}

export function activeAccountStorageScope(): string {
  return readStorage('yeh.activeAccountId')?.trim() || 'anonymous'
}

export function databaseStorageKey(experimentId: string): string {
  return `${DATABASE_STORAGE_PREFIX}${encodeURIComponent(activeAccountStorageScope())}.${experimentId}`
}

/* ---------- versioned storage migration ---------- */

let storageMigrated = false

/**
 * Upgrades research data written by older clients to RESEARCH_STORAGE_VERSION.
 * v1 → v2: experiment lists move under the v2 key, statuses that no longer
 * exist (`paused`, `completed`) become `archived`, missing `syncVersion`
 * becomes 0 (never synced), and database caches gain the newer tables.
 * Runs once per page load; safe to call repeatedly.
 */
export function migrateResearchStorage(): void {
  if (storageMigrated) return
  storageMigrated = true
  if (readStorage(STORAGE_VERSION_KEY) === String(RESEARCH_STORAGE_VERSION)) return

  for (const key of storageKeys()) {
    if (key.startsWith(LEGACY_PERSONAL_STORAGE_PREFIX)) {
      const researcherId = key.slice(LEGACY_PERSONAL_STORAGE_PREFIX.length)
      const legacy = parseExperiments(readStorage(key))
      const current = parseExperiments(readStorage(storageKey(researcherId))) ?? []
      if (legacy) {
        const merged = new Map<string, ExperimentDraft>()
        for (const experiment of legacy) merged.set(experiment.id, experiment)
        for (const experiment of current) merged.set(experiment.id, experiment)
        if (writeStorage(storageKey(researcherId), JSON.stringify(withResearcherId(Array.from(merged.values()), researcherId)))) {
          removeStorage(key)
        }
      } else {
        removeStorage(key)
      }
      continue
    }
    if (key.startsWith(LEGACY_DATABASE_STORAGE_PREFIX)) {
      const suffix = key.slice(LEGACY_DATABASE_STORAGE_PREFIX.length)
      const database = parseStoredDatabase(readStorage(key))
      const target = suffix.includes('.')
        ? `${DATABASE_STORAGE_PREFIX}${suffix}`
        : `${DATABASE_STORAGE_PREFIX}${encodeURIComponent(activeAccountStorageScope())}.${suffix}`
      if (database && !readStorage(target)) writeStorage(target, JSON.stringify(database))
      removeStorage(key)
    }
  }
  writeStorage(STORAGE_VERSION_KEY, String(RESEARCH_STORAGE_VERSION))
}

function experimentParticipantSessionPrefix(experimentId: string, participantId: string): string {
  return `yeh.study.${encodeURIComponent(experimentId)}.${encodeURIComponent(participantId)}`
}

export function experimentVideoPhaseSessionKey(experimentId: string, participantId: string): string {
  return `${experimentParticipantSessionPrefix(experimentId, participantId)}.videos-complete`
}

export function experimentQuestionnaireSessionKey(experimentId: string, participantId: string): string {
  return `${experimentParticipantSessionPrefix(experimentId, participantId)}.questionnaire-complete`
}

function experimentCompletedVideosSessionKey(experimentId: string, participantId: string): string {
  return `${experimentParticipantSessionPrefix(experimentId, participantId)}.completed-videos`
}

function readSessionJson(key: string): unknown {
  try {
    const raw = sessionStorage.getItem(key)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

export function completedExperimentVideoCount(experimentId: string, participantId: string): number {
  const parsed = readSessionJson(experimentCompletedVideosSessionKey(experimentId, participantId))
  return Array.isArray(parsed) ? new Set(parsed.filter((value): value is string => typeof value === 'string')).size : 0
}

export function markExperimentVideoComplete(
  experimentId: string,
  participantId: string,
  videoId: string,
): number {
  const key = experimentCompletedVideosSessionKey(experimentId, participantId)
  const completed = new Set<string>()
  const parsed = readSessionJson(key)
  if (Array.isArray(parsed)) {
    for (const value of parsed) if (typeof value === 'string') completed.add(value)
  }
  if (videoId.trim()) completed.add(videoId.trim())
  try {
    sessionStorage.setItem(key, JSON.stringify(Array.from(completed)))
  } catch {
    /* Session progress is a convenience; the server acknowledgement is authoritative. */
  }
  return completed.size
}

export function loadExperiments(researcherId?: string): ExperimentDraft[] {
  migrateResearchStorage()
  if (!researcherId) return loadAllExperiments()

  const key = storageKey(researcherId)
  const personal = parseExperiments(readStorage(key))
  if (personal) return withResearcherId(personal, researcherId)

  const legacy = parseExperiments(readStorage(LEGACY_STORAGE_KEY))
  if (legacy && legacy.length > 0) {
    const migrated = withResearcherId(legacy, researcherId)
    if (saveExperiments(migrated, researcherId)) removeStorage(LEGACY_STORAGE_KEY)
    return migrated
  }

  return []
}

function loadAllExperiments(): ExperimentDraft[] {
  migrateResearchStorage()
  const experiments: ExperimentDraft[] = []
  for (const key of storageKeys()) {
    if (!key.startsWith(PERSONAL_STORAGE_PREFIX)) continue
    const researcherId = key.slice(PERSONAL_STORAGE_PREFIX.length)
    const stored = parseExperiments(readStorage(key))
    if (stored) experiments.push(...withResearcherId(stored, researcherId))
  }

  const legacy = parseExperiments(readStorage(LEGACY_STORAGE_KEY))
  if (legacy) experiments.push(...legacy)

  const unique = new Map<string, ExperimentDraft>()
  for (const experiment of experiments) unique.set(`${experiment.researcherId ?? 'legacy'}:${experiment.id}`, experiment)
  return Array.from(unique.values())
}

export function loadPublishedExperiments(): ExperimentDraft[] {
  return loadAllExperiments().filter(
    (experiment) => experiment.status === 'published' && experiment.participantMode === 'openCode',
  )
}

export function findExperimentByCode(code: string | undefined, researcherId?: string): ExperimentDraft | null {
  if (!code) return null
  const normalized = code.toUpperCase()
  const own = researcherId
    ? loadExperiments(researcherId).find((experiment) => experiment.code.toUpperCase() === normalized)
    : null
  if (own) return own
  return loadPublishedExperiments().find((experiment) => experiment.code.toUpperCase() === normalized) ?? null
}

/** Writes the researcher's experiment cache; false when storage refused (quota, private mode). */
export function saveExperiments(experiments: ExperimentDraft[], researcherId: string): boolean {
  return writeStorage(storageKey(researcherId), JSON.stringify(withResearcherId(experiments, researcherId)))
}

export function invitedParticipantId(experimentId: string, fallback: string): string {
  return readStorage(`yeh.invitationIdentity.${encodeURIComponent(activeAccountStorageScope())}.${experimentId}`)?.trim() || fallback
}

export function saveInvitedParticipantId(experimentId: string, participantId: string): void {
  writeStorage(
    `yeh.invitationIdentity.${encodeURIComponent(activeAccountStorageScope())}.${experimentId}`,
    participantId.trim(),
  )
}

export function parseStoredDatabase(raw: string | null): ExperimentDatabase | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const candidate = 'database' in parsed ? (parsed as { database?: unknown }).database : parsed
    if (!candidate || typeof candidate !== 'object') return null
    const database = candidate as Partial<ExperimentDatabase>
    if (!database.experiment || !Array.isArray(database.videos) || !Array.isArray(database.users)) return null
    return database as ExperimentDatabase
  } catch {
    return null
  }
}
