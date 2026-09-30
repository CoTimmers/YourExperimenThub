import type { ExperimentDraft } from './experiments/types.ts'
import type { SyntheticPromptKind } from './syntheticPrompts.ts'

/*
 * Unsaved-changes detection of the experiment builder. A snapshot is the
 * draft the builder would save, minus what does not come from the
 * researcher's edits: timestamps, the server's version and status, run state.
 * Synthetic prompts that were never customized follow the configuration
 * automatically (generated defaults), so they only count once customized.
 * Snapshots hold references to the (possibly large) import strings: comparing
 * two snapshots is cheap until something really changed.
 */

export type DraftSnapshot = Readonly<Record<string, unknown>>

const IGNORED_FIELDS = new Set<string>([
  // Changed by PATCH only; the researcher's edit is `shareDataOnPublish`.
  'shareData',
  'createdAt',
  'updatedAt',
  'syncVersion',
  'status',
  'researcherId',
  'participantCount',
  'syntheticRunStatus',
  'syntheticRunCompleted',
  'syntheticRunError',
  // Server-derived from `consentText` (never saved).
  'consentTextHash',
])

export const PROMPT_FIELDS: Record<SyntheticPromptKind, 'syntheticSystemPrompt' | 'syntheticChoicePrompt' | 'syntheticDecisionPrompt' | 'syntheticQuestionnairePrompt'> = {
  system: 'syntheticSystemPrompt',
  choice: 'syntheticChoicePrompt',
  feedback: 'syntheticDecisionPrompt',
  questionnaire: 'syntheticQuestionnairePrompt',
}

export function draftSnapshot(
  draft: ExperimentDraft,
  context: { customizedPrompts: Readonly<Record<SyntheticPromptKind, boolean>>; selectedDatasetId: string },
): DraftSnapshot {
  const snapshot: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(draft)) {
    if (!IGNORED_FIELDS.has(key)) snapshot[key] = value
  }
  for (const [kind, field] of Object.entries(PROMPT_FIELDS) as Array<[SyntheticPromptKind, string]>) {
    if (!context.customizedPrompts[kind]) snapshot[field] = ''
  }
  // Which dataset an "existing dataset" study imports is an edit of its own.
  snapshot.selectedDatasetId = context.selectedDatasetId
  return snapshot
}

/** Structural equality of JSON-like values (strings compared by value, `===` first). */
export function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => sameValue(item, right[index]))
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    if (leftKeys.length !== rightKeys.length) return false
    return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key)
      && sameValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]))
  }
  return false
}

/** Does `current` differ from the last saved (or loaded) `baseline`? No baseline yet: nothing to lose. */
export function hasUnsavedChanges(baseline: DraftSnapshot | null, current: DraftSnapshot): boolean {
  return baseline !== null && !sameValue(baseline, current)
}

/** Loaded prompts that differ from the generated defaults of the loaded configuration are the researcher's own. */
export function customizedPromptsOf(
  loaded: Pick<ExperimentDraft, 'syntheticSystemPrompt' | 'syntheticChoicePrompt' | 'syntheticDecisionPrompt' | 'syntheticQuestionnairePrompt'>,
  generated: Readonly<Record<SyntheticPromptKind, string>>,
): Record<SyntheticPromptKind, boolean> {
  const customized = {} as Record<SyntheticPromptKind, boolean>
  for (const [kind, field] of Object.entries(PROMPT_FIELDS) as Array<[SyntheticPromptKind, keyof typeof loaded]>) {
    const text = (loaded[field] ?? '').trim()
    customized[kind] = text !== '' && text !== generated[kind].trim()
  }
  return customized
}
