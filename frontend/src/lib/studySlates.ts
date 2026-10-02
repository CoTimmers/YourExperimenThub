import { activeAccountStorageScope } from './experiments/storage.ts'
import { onResearchReset } from './researchReset.ts'

/*
 * The server slates this tab received (contract C13), so a study page can
 * verify the context another page hands it: a watch page opened from a study
 * card gets `{ slateId, rank }` in the navigation state (never in the URL, and
 * never trusted as such) and accepts the rank only when that slate really
 * offered this video at that position. It is also how the watch page knows a
 * participant reached a video through their recommendations rather than by
 * editing the address bar. Kept per account in localStorage (shared by the
 * account's tabs, so a study card opened in a new tab still works; survives a
 * reload); cleared on logout.
 */

export const STUDY_SLATES_STORAGE_PREFIX = 'yeh.study.slates.'
/** Slates kept per study: a long session in one study never evicts another study's slate still on screen. */
export const MAX_REMEMBERED_SLATES = 40
/** Bound on all studies together (storage size). */
export const MAX_REMEMBERED_SLATES_TOTAL = 160

interface RememberedSlate {
  code: string
  slateId: string
  videoIds: string[]
}

let memory: { scope: string; slates: RememberedSlate[] } | null = null

function storageKey(scope: string): string {
  return `${STUDY_SLATES_STORAGE_PREFIX}${encodeURIComponent(scope)}`
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase()
}

function isRememberedSlate(value: unknown): value is RememberedSlate {
  if (!value || typeof value !== 'object') return false
  const slate = value as Partial<RememberedSlate>
  return typeof slate.code === 'string'
    && typeof slate.slateId === 'string'
    && Array.isArray(slate.videoIds)
    && slate.videoIds.every((id) => typeof id === 'string')
}

/** The remembered slates (cached; `fresh` re-reads what other tabs stored meanwhile). */
function load(fresh = false): RememberedSlate[] {
  const scope = activeAccountStorageScope()
  if (!fresh && memory?.scope === scope) return memory.slates
  let slates: RememberedSlate[] = []
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(scope)) ?? '[]') as unknown
    if (Array.isArray(parsed)) slates = parsed.filter(isRememberedSlate)
  } catch {
    slates = []
  }
  memory = { scope, slates }
  return slates
}

/** Remembers one server slate (the newest MAX_REMEMBERED_SLATES of each study are kept). */
export function rememberStudySlate(code: string, slateId: string, videoIds: readonly string[]): void {
  if (!slateId) return
  const scope = activeAccountStorageScope()
  const study = normalizeCode(code)
  const all = [
    ...load(true).filter((slate) => slate.slateId !== slateId),
    { code: study, slateId, videoIds: [...videoIds] },
  ]
  const sameStudy = all.filter((slate) => slate.code === study)
  const evicted = new Set(sameStudy.slice(0, Math.max(0, sameStudy.length - MAX_REMEMBERED_SLATES)))
  const slates = all.filter((slate) => !evicted.has(slate)).slice(-MAX_REMEMBERED_SLATES_TOTAL)
  memory = { scope, slates }
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(slates))
  } catch {
    /* The in-memory copy still serves this page. */
  }
}

/**
 * The 1-based position of `videoId` in slate `slateId` of this study, when
 * this tab received that slate and it holds the video at `claimedRank`; null
 * otherwise (unknown slate, other study, other position).
 */
export function verifiedSlateRank(code: string, slateId: unknown, claimedRank: unknown, videoId: string): number | null {
  if (typeof slateId !== 'string' || !slateId) return null
  const rank = Number(claimedRank)
  if (!Number.isInteger(rank) || rank < 1) return null
  const slate = findSlate(code, slateId)
  return slate && slate.videoIds[rank - 1] === videoId ? rank : null
}

function findSlate(code: string, slateId: string): RememberedSlate | undefined {
  const target = normalizeCode(code)
  const match = (slates: RememberedSlate[]) => slates.find((candidate) => candidate.slateId === slateId && candidate.code === target)
  return match(load()) ?? match(load(true))
}

/** The videos of a slate of this study this account received (in order), null when unknown. */
export function studySlateVideoIds(code: string, slateId: string): readonly string[] | null {
  if (!slateId) return null
  return findSlate(code, slateId)?.videoIds ?? null
}

/** Did any slate of this study received by this account (any tab) offer the video? */
export function offeredInStudySlates(code: string, videoId: string): boolean {
  const target = normalizeCode(code)
  const offered = (slates: RememberedSlate[]) => slates.some((slate) => slate.code === target && slate.videoIds.includes(videoId))
  return offered(load()) || offered(load(true))
}

/** Logout / account switch (the storage keys are removed by the research storage purge). */
export function resetStudySlates(): void {
  memory = null
}

onResearchReset(resetStudySlates)
