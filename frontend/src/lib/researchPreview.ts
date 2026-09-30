import { useCallback, useSyncExternalStore } from 'react'
import { onResearchReset } from './researchReset.ts'

/**
 * Owner preview (contract C13). The experiment owner opening their study sees
 * the participant interface with `?preview=1`; rankings are requested with
 * `preview: true` for an arm the owner picks (any configured arm), and nothing
 * is recorded — no participant, interaction, answer or ranking event.
 */

export function withResearchPreview(url: string, preview: boolean): string {
  if (!preview) return url
  return `${url}${url.includes('?') ? '&' : '?'}preview=1`
}

/** `search` with `preview=1` set (other parameters kept). */
export function searchWithPreview(search: string): string {
  const params = new URLSearchParams(search)
  params.set('preview', '1')
  return `?${params.toString()}`
}

/* ---------- the previewed arm (per tab, shared by every component of the study) ---------- */

const listeners = new Set<() => void>()

function previewArmKey(experimentId: string): string {
  return `yeh.preview.arm.${encodeURIComponent(experimentId)}`
}

function readPreviewArm(experimentId: string): string {
  try {
    return sessionStorage.getItem(previewArmKey(experimentId)) ?? ''
  } catch {
    return ''
  }
}

export function setPreviewArm(experimentId: string, algorithmId: string): void {
  try {
    sessionStorage.setItem(previewArmKey(experimentId), algorithmId)
  } catch {
    /* Kept for this render only when storage is unavailable. */
  }
  memoryArms.set(experimentId, algorithmId)
  for (const listener of listeners) listener()
}

const memoryArms = new Map<string, string>()

// Logout / account switch: the next user starts without this preview's choices.
onResearchReset(() => {
  memoryArms.clear()
  for (const listener of listeners) listener()
})

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The configured arm this preview ranks with: the stored choice when still configured, else the first arm. */
export function resolvePreviewArm(stored: string, arms: readonly string[]): string {
  return arms.includes(stored) ? stored : arms[0] ?? ''
}

/**
 * The arm an owner preview ranks with, shared by every component of the study
 * (picker, feed, player) and kept for the tab.
 */
export function usePreviewArm(experimentId: string, arms: readonly string[]): [string, (algorithmId: string) => void] {
  const stored = useSyncExternalStore(
    subscribe,
    () => memoryArms.get(experimentId) ?? readPreviewArm(experimentId),
    () => '',
  )
  const choose = useCallback((algorithmId: string) => setPreviewArm(experimentId, algorithmId), [experimentId])
  return [resolvePreviewArm(stored, arms), choose]
}
