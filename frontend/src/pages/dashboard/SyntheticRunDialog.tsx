import type { Dispatch, RefObject, SetStateAction } from 'react'
import { SYNTHETIC_LIMITS } from '../../lib/experimentContract.ts'
import type { ExperimentDraft } from '../../lib/experiments.ts'
import type { ApiKeyRequirement } from '../../lib/researchCapabilities.ts'

interface SyntheticRunDialogProps {
  syntheticRunDialogRef: RefObject<HTMLFormElement>
  syntheticRunTarget: ExperimentDraft
  syntheticReplaceRequired: boolean
  syntheticRunApiKey: string
  setSyntheticRunApiKey: Dispatch<SetStateAction<string>>
  openRouterKeyRule: ApiKeyRequirement
  startingSyntheticExperimentId: string | null
  syntheticRunDialogError: string | null
  closeSyntheticRunDialog: () => void
  runSyntheticExperiment: (experiment: ExperimentDraft, replaceExistingResults: boolean) => Promise<void>
}

/** Starts (or re-runs) a synthetic study; becomes a destructive confirmation once results exist (contract C3). */
export default function SyntheticRunDialog({
  syntheticRunDialogRef,
  syntheticRunTarget,
  syntheticReplaceRequired,
  syntheticRunApiKey,
  setSyntheticRunApiKey,
  openRouterKeyRule,
  startingSyntheticExperimentId,
  syntheticRunDialogError,
  closeSyntheticRunDialog,
  runSyntheticExperiment,
}: SyntheticRunDialogProps) {
  return (
    <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeSyntheticRunDialog}>
      <form
        ref={syntheticRunDialogRef}
        className="dash-modal"
        role={syntheticReplaceRequired ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby="synthetic-run-title"
        aria-describedby="synthetic-run-description"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault()
          void runSyntheticExperiment(syntheticRunTarget, syntheticReplaceRequired)
        }}
      >
        <h2 id="synthetic-run-title">
          {syntheticReplaceRequired
            ? `Replace existing results for ${syntheticRunTarget.name}?`
            : `${syntheticRunTarget.syntheticRunStatus === 'idle' ? 'Run' : 'Re-run'} ${syntheticRunTarget.name}`}
        </h2>
        <p id="synthetic-run-description">
          {syntheticReplaceRequired
            ? 'This experiment already holds synthetic interactions, questionnaire answers, and LLM-call audit rows. Confirming permanently deletes them before the personas run again. This cannot be undone.'
            : `This starts ${syntheticRunTarget.syntheticRunTotal || syntheticRunTarget.syntheticPersonas.reduce((sum, persona) => sum + persona.runCount, 0)} LLM-driven run(s). OpenRouter usage charges may apply. If earlier synthetic results exist you will be asked to confirm before they are replaced.`}
        </p>
        {!syntheticReplaceRequired && (
          <div className="dash-field">
            <label htmlFor="openrouter-run-api-key">{openRouterKeyRule.label}</label>
            <input
              id="openrouter-run-api-key"
              type="password"
              value={syntheticRunApiKey}
              maxLength={SYNTHETIC_LIMITS.openRouterApiKeyMaxLength}
              onChange={(event) => setSyntheticRunApiKey(event.target.value)}
              autoComplete="off"
              placeholder={openRouterKeyRule.placeholder}
              aria-required={openRouterKeyRule.required}
              aria-describedby="openrouter-run-api-key-note"
              disabled={Boolean(startingSyntheticExperimentId)}
              data-autofocus
            />
            <span id="openrouter-run-api-key-note" className="dash-key-note">{openRouterKeyRule.note}</span>
          </div>
        )}
        {syntheticRunDialogError && <div className="form-error" role="alert">{syntheticRunDialogError}</div>}
        <div className="dash-modal-actions">
          <button type="button" className="btn btn-ghost" onClick={closeSyntheticRunDialog} disabled={Boolean(startingSyntheticExperimentId)}>
            {syntheticReplaceRequired ? 'Keep existing results' : 'Cancel'}
          </button>
          <button
            type="submit"
            className={syntheticReplaceRequired ? 'btn btn-danger' : 'btn btn-primary'}
            disabled={Boolean(startingSyntheticExperimentId)}
            data-autofocus={syntheticReplaceRequired ? true : undefined}
          >
            {startingSyntheticExperimentId === syntheticRunTarget.id
              ? 'Starting...'
              : syntheticReplaceRequired
                ? 'Delete results and run again'
                : syntheticRunTarget.syntheticRunStatus === 'idle' ? 'Run experiment' : 'Re-run experiment'}
          </button>
        </div>
      </form>
    </div>
  )
}
