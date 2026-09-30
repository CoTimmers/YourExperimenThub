import { parseExperiments, withResearcherId } from './drafts.ts'
import type { ExperimentDraft } from './types.ts'

/*
 * Browser storage is a convenience cache only: the server owns experiments,
 * participant identities, assignments, interactions, questionnaire answers and
 * progress. What remains here:
 * - the researcher's experiment list (draft summaries), rendered before the
 *   server answers and replaced by it;
 * - per-tab study UI flags in sessionStorage (instructions accepted, warm-up
 *   finished, video phase finished) that only skip screens the server progress
 *   cannot describe.
 * Data from older builds is not migrated: incompatible entries are dropped.
 */
const PERSONAL_STORAGE_PREFIX = 'yeh.researcher.experiments.v2.user.'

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

export function readSessionFlag(key: string): boolean {
  if (!key) return false
  try {
    return sessionStorage.getItem(key) === 'true'
  } catch {
    return false
  }
}

export function writeSessionFlag(key: string): void {
  if (!key) return
  try {
    sessionStorage.setItem(key, 'true')
  } catch {
    /* A per-tab convenience; the server progress stays authoritative. */
  }
}

function storageKey(researcherId: string): string {
  return `${PERSONAL_STORAGE_PREFIX}${researcherId}`
}

/**
 * The account this tab acts for, kept in memory by AuthContext (`undefined`
 * until this tab confirmed one). It wins over the shared `yeh.activeAccountId`
 * key: another tab signing in with another account must not re-file this tab's
 * events under that account (REVIEW-3B R7), and a browser without storage still
 * knows who is signed in (R2). The storage key only tells a fresh page load
 * whose research data the device holds.
 */
let tabAccountScope: string | null | undefined

/** AuthContext: the account this tab now acts for (null: nobody is signed in here). */
export function setActiveAccountScope(accountId: string | null): void {
  tabAccountScope = accountId?.trim() || null
}

/** The account this tab confirmed (null when signed out, undefined before the first confirmation). */
export function tabActiveAccount(): string | null | undefined {
  return tabAccountScope
}

export function activeAccountStorageScope(): string {
  if (tabAccountScope !== undefined) return tabAccountScope ?? 'anonymous'
  return readStorage('yeh.activeAccountId')?.trim() || 'anonymous'
}

/* ---------- per-tab study flags (sessionStorage) ---------- */

/**
 * Key prefix of one participant's (or one owner preview's) flags. `participantId`
 * is the server-assigned id; previews use `preview`.
 */
export function studySessionPrefix(experimentId: string, participantId: string): string {
  return `yeh.study.${encodeURIComponent(experimentId)}.${encodeURIComponent(participantId)}`
}

export function experimentVideoPhaseSessionKey(experimentId: string, participantId: string): string {
  return `${studySessionPrefix(experimentId, participantId)}.videos-complete`
}

export function experimentQuestionnaireSessionKey(experimentId: string, participantId: string): string {
  return `${studySessionPrefix(experimentId, participantId)}.questionnaire-complete`
}

function experimentCompletedVideosSessionKey(experimentId: string, participantId: string): string {
  return `${studySessionPrefix(experimentId, participantId)}.completed-videos`
}

function readSessionJson(key: string): unknown {
  try {
    const raw = sessionStorage.getItem(key)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

/** Videos whose feedback was completed in this tab (owner previews record nothing server-side). */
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

/* ---------- researcher experiment list cache ---------- */

export function loadExperiments(researcherId: string): ExperimentDraft[] {
  const personal = parseExperiments(readStorage(storageKey(researcherId)))
  return personal ? withResearcherId(personal, researcherId) : []
}

/** Writes the researcher's experiment cache; false when storage refused (quota, private mode). */
export function saveExperiments(experiments: ExperimentDraft[], researcherId: string): boolean {
  return writeStorage(storageKey(researcherId), JSON.stringify(withResearcherId(experiments, researcherId)))
}

/* ---------- the data-sharing choice of a draft (applied when it is published) ---------- */

const SHARE_INTENT_PREFIX = 'yeh.researcher.shareIntent.'

function shareIntentKey(researcherId: string, experimentId: string): string {
  return `${SHARE_INTENT_PREFIX}${encodeURIComponent(researcherId)}.${encodeURIComponent(experimentId)}`
}

/**
 * The "Share data" choice saved with a draft. The server only shares a
 * published study (`shareData ⇒ published`), so the choice is kept here and
 * sent with the publish PATCH — from the builder or the dashboard. Null when
 * no choice was saved for the draft.
 */
export function readDraftShareIntent(researcherId: string, experimentId: string): boolean | null {
  const value = readStorage(shareIntentKey(researcherId, experimentId))
  return value === 'true' ? true : value === 'false' ? false : null
}

export function writeDraftShareIntent(researcherId: string, experimentId: string, shareData: boolean): void {
  writeStorage(shareIntentKey(researcherId, experimentId), String(shareData))
}

export function clearDraftShareIntent(researcherId: string, experimentId: string): void {
  try {
    localStorage.removeItem(shareIntentKey(researcherId, experimentId))
  } catch {
    /* Nothing stored. */
  }
}
