import type { RefObject } from 'react'
import { EXPERIMENT_LIMITS } from '../../lib/experimentContract.ts'
import type { ExperimentPurpose, FeedbackQuestion } from '../../lib/experiments.ts'
import type { SyntheticPromptKind } from '../../lib/syntheticPrompts.ts'
import PromptVariableButtons from './PromptVariableButtons.tsx'

interface PromptEditorDialogProps {
  promptEditorRef: RefObject<HTMLDivElement>
  onClose: () => void
  experimentPurpose: ExperimentPurpose
  customizedPrompts: Record<SyntheticPromptKind, boolean>
  syntheticSystemPrompt: string
  syntheticChoicePrompt: string
  syntheticDecisionPrompt: string
  syntheticQuestionnairePrompt: string
  updateSyntheticPrompt: (kind: SyntheticPromptKind, value: string) => void
  resetSyntheticPrompts: () => void
  endFormEnabled: boolean
  questions: FeedbackQuestion[]
}

export default function PromptEditorDialog({
  promptEditorRef,
  onClose,
  experimentPurpose,
  customizedPrompts,
  syntheticSystemPrompt,
  syntheticChoicePrompt,
  syntheticDecisionPrompt,
  syntheticQuestionnairePrompt,
  updateSyntheticPrompt,
  resetSyntheticPrompts,
  endFormEnabled,
  questions,
}: PromptEditorDialogProps) {
  return (
    <div
      className="builder-publish-backdrop"
      role="presentation"
      onMouseDown={onClose}
    >
      <div
        ref={promptEditorRef}
        className="builder-publish-dialog builder-prompt-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-editor-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="prompt-editor-title">Modify synthetic participant prompts</h2>
        <p className="muted" style={{ marginTop: 6 }}>
          All stages use the same Task, Input, Instructions, and Output structure. Runtime variables are inserted safely when each LLM request is created; the exact JSON output contract remains controlled by the application.
        </p>
        <div className="builder-prompt-fields">
          <div className="builder-prompt-field field">
            <div className="builder-prompt-meta">
              <label htmlFor="synthetic-system-prompt">Persona system prompt</label>
              <span className="builder-prompt-state">{customizedPrompts.system ? 'Customized' : 'Generated from configuration'}</span>
            </div>
            <textarea
              id="synthetic-system-prompt"
              className="input"
              style={{ minHeight: 280 }}
              value={syntheticSystemPrompt}
              maxLength={EXPERIMENT_LIMITS.syntheticPromptMaxLength}
              onChange={(event) => updateSyntheticPrompt('system', event.currentTarget.value)}
            />
            <PromptVariableButtons
              kind="system"
              textareaId="synthetic-system-prompt"
              value={syntheticSystemPrompt}
              onChange={(value) => updateSyntheticPrompt('system', value)}
            />
          </div>
          {experimentPurpose === 'recommender' && (
            <div className="builder-prompt-field field">
              <div className="builder-prompt-meta">
                <label htmlFor="synthetic-choice-prompt">Recommendation choice prompt</label>
                <span className="builder-prompt-state">{customizedPrompts.choice ? 'Customized' : 'Generated from configuration'}</span>
              </div>
              <textarea
                id="synthetic-choice-prompt"
                className="input"
                style={{ minHeight: 330 }}
                value={syntheticChoicePrompt}
                maxLength={EXPERIMENT_LIMITS.syntheticPromptMaxLength}
                onChange={(event) => updateSyntheticPrompt('choice', event.currentTarget.value)}
              />
              <PromptVariableButtons
                kind="choice"
                textareaId="synthetic-choice-prompt"
                value={syntheticChoicePrompt}
                onChange={(value) => updateSyntheticPrompt('choice', value)}
              />
            </div>
          )}
          <div className="builder-prompt-field field">
            <div className="builder-prompt-meta">
              <label htmlFor="synthetic-decision-prompt">Per-video feedback prompt</label>
              <span className="builder-prompt-state">{customizedPrompts.feedback ? 'Customized' : 'Generated from configuration'}</span>
            </div>
            <textarea
              id="synthetic-decision-prompt"
              className="input"
              style={{ minHeight: 320 }}
              value={syntheticDecisionPrompt}
              maxLength={EXPERIMENT_LIMITS.syntheticPromptMaxLength}
              onChange={(event) => updateSyntheticPrompt('feedback', event.currentTarget.value)}
            />
            <PromptVariableButtons
              kind="feedback"
              textareaId="synthetic-decision-prompt"
              value={syntheticDecisionPrompt}
              onChange={(value) => updateSyntheticPrompt('feedback', value)}
            />
          </div>
          {endFormEnabled && questions.some((question) => question.text.trim()) && (
            <div className="builder-prompt-field field">
              <div className="builder-prompt-meta">
                <label htmlFor="synthetic-questionnaire-prompt">Final questionnaire prompt</label>
                <span className="builder-prompt-state">{customizedPrompts.questionnaire ? 'Customized' : 'Generated from configuration'}</span>
              </div>
              <textarea
                id="synthetic-questionnaire-prompt"
                className="input"
                style={{ minHeight: 300 }}
                value={syntheticQuestionnairePrompt}
                maxLength={EXPERIMENT_LIMITS.syntheticPromptMaxLength}
                onChange={(event) => updateSyntheticPrompt('questionnaire', event.currentTarget.value)}
              />
              <PromptVariableButtons
                kind="questionnaire"
                textareaId="synthetic-questionnaire-prompt"
                value={syntheticQuestionnairePrompt}
                onChange={(value) => updateSyntheticPrompt('questionnaire', value)}
              />
            </div>
          )}
        </div>
        <div className="builder-publish-dialog__actions">
          <button
            type="button"
            className="btn"
            onClick={resetSyntheticPrompts}
          >
            Regenerate all defaults
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-autofocus
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
