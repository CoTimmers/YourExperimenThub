import type { ExperimentDraft, ExperimentTableCounts } from './experiments.ts'

/*
 * Structural lock (contract C14). Once data collection started — a
 * participant joined, or runtime/synthetic data or a ranking event exists — a
 * save may not change what that data depends on; the server answers
 * `409 EXPERIMENT_LOCKED`. While a synthetic run is queued or running every
 * save is refused. The client only explains the rule and disables the locked
 * controls when it already knows data exists; the server decides.
 */

export const STRUCTURE_LOCKED_PARTS = [
  'participant mode',
  'algorithm assignment mode',
  'study purpose',
  'recommendation arms and their order',
  'ranking pipeline (catalog versions, custom algorithm and filter code and names, filter methods, Python project files and environment)',
  'video list (dataset, warm-up and training videos)',
  'imported participants and their arms',
  'imported interactions',
  'completion rule (feedback types, warm-up videos and minimum watch time, videos per participant, training video selection)',
  'questionnaire structure (the final questionnaire on or off, questions added, removed, reordered or retyped)',
  'informed consent text (participants agreed to it)',
] as const

export const STRUCTURE_EDITABLE_PARTS =
  'name, instructions, recommendations shown, question wording, invitee list, participant language, sharing and synthetic prompts/personas'

export interface KnownImports {
  /** Imported participant rows this study is known to have (researcher imports are not data collection). */
  users: number
  /** Imported interaction rows. */
  interactions: number
}

/** True when a synthetic run holds the experiment: every save is refused until it ends. */
export function syntheticRunActive(experiment: Pick<ExperimentDraft, 'syntheticRunStatus'>): boolean {
  return experiment.syntheticRunStatus === 'queued' || experiment.syntheticRunStatus === 'running'
}

/**
 * Whether the client already knows that data collection started. Unknown
 * cases return false (the server still enforces the lock on save).
 */
export function knownCollectionStarted(
  experiment: Pick<ExperimentDraft, 'participantCount'>,
  counts: ExperimentTableCounts | null,
  imports?: KnownImports,
): boolean {
  if (experiment.participantCount > 0) return true
  if (!counts) return false
  if (counts.questionnaireResponses > 0 || counts.syntheticLlmCalls > 0 || counts.rankingEvents > 0) return true
  if (imports && (counts.users > imports.users || counts.interactions > imports.interactions)) return true
  return false
}

/** What the researcher should know before editing, or null when nothing is known to be locked. */
export function structureLockReason(
  experiment: Pick<ExperimentDraft, 'participantCount' | 'syntheticRunStatus'>,
  counts: ExperimentTableCounts | null,
  imports?: KnownImports,
): string | null {
  if (syntheticRunActive(experiment)) {
    return 'A synthetic run is queued or running: this experiment cannot be saved until it has finished.'
  }
  if (!knownCollectionStarted(experiment, counts, imports)) return null
  return `Data collection has started, so the structure is locked: ${STRUCTURE_LOCKED_PARTS.join(', ')} can no longer change. You can still edit the ${STRUCTURE_EDITABLE_PARTS}.`
}

/** Text for a `409 EXPERIMENT_LOCKED` answer: the server's list of changed parts plus the rule. */
export function experimentLockedExplanation(serverMessage: string): string {
  return `${serverMessage.trim()} Once data collection has started, only the ${STRUCTURE_EDITABLE_PARTS} can be saved; revert the structural changes (or create a new experiment) and save again.`
}
