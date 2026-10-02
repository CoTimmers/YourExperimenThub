import type { Dispatch, SetStateAction } from 'react'
import { COMPLETION_URL_EXAMPLE, completionRedirectUrl, completionUrlProblem } from '../../lib/completionUrl.ts'
import { EXPERIMENT_LIMITS, SYNTHETIC_LIMITS } from '../../lib/experimentContract.ts'
import {
  FEEDBACK_OPTIONS,
  createId,
  type DatasetMode,
  type ExperimentPurpose,
  type FeedbackQuestion,
  type FeedbackType,
  type ParticipantMode,
  type QuestionType,
  type TrainingVideoSelection,
} from '../../lib/experiments.ts'
import ToggleOption from './ToggleOption.tsx'
import { QUESTION_TYPES } from './options.ts'
import HelpTip from '../../components/HelpTip.tsx'

interface ParticipantFlowStepProps {
  /** Data collection started: the warm-up videos (part of the video list) can no longer change (contract C14). */
  structureLocked: boolean
  experimentPurpose: ExperimentPurpose
  datasetMode: DatasetMode
  participantMode: ParticipantMode
  trainingVideoSelection: TrainingVideoSelection
  trainingVideoCount: number
  warmupEnabled: boolean
  setWarmupEnabled: Dispatch<SetStateAction<boolean>>
  warmupVideoIds: string
  setWarmupVideoIds: Dispatch<SetStateAction<string>>
  warmupMinWatchSeconds: number
  setWarmupMinWatchSeconds: Dispatch<SetStateAction<number>>
  interactionDepth: number
  setInteractionDepth: Dispatch<SetStateAction<number>>
  recommendationLimit: number
  setRecommendationLimit: Dispatch<SetStateAction<number>>
  shareData: boolean
  setShareData: Dispatch<SetStateAction<boolean>>
  /**
   * When the sharing choice takes effect (it is a PATCH, never part of a save):
   * `onPublish` (new or draft study: applied when it is published), `published`
   * (applied with the next save), `archived` (cannot change).
   */
  shareDataTiming: 'onPublish' | 'published' | 'archived'
  /** Where participants are sent once the study is complete (never locked: codes get fixed). */
  completionUrl: string
  setCompletionUrl: Dispatch<SetStateAction<string>>
  feedbackTypes: FeedbackType[]
  toggleFeedback: (id: FeedbackType, checked: boolean) => void
  endFormEnabled: boolean
  setEndFormEnabled: Dispatch<SetStateAction<boolean>>
  questions: FeedbackQuestion[]
  setQuestions: Dispatch<SetStateAction<FeedbackQuestion[]>>
  updateQuestion: (id: string, patch: Partial<FeedbackQuestion>) => void
  removeQuestion: (id: string) => void
}

export default function ParticipantFlowStep({
  experimentPurpose,
  datasetMode,
  participantMode,
  trainingVideoSelection,
  trainingVideoCount,
  warmupEnabled,
  setWarmupEnabled,
  warmupVideoIds,
  setWarmupVideoIds,
  warmupMinWatchSeconds,
  setWarmupMinWatchSeconds,
  interactionDepth,
  setInteractionDepth,
  recommendationLimit,
  setRecommendationLimit,
  shareData,
  setShareData,
  shareDataTiming,
  completionUrl,
  setCompletionUrl,
  feedbackTypes,
  toggleFeedback,
  endFormEnabled,
  setEndFormEnabled,
  questions,
  setQuestions,
  updateQuestion,
  removeQuestion,
  structureLocked,
}: ParticipantFlowStepProps) {
  return (
    <>
      {experimentPurpose === 'recommender' && (
      <fieldset className="builder-lock builder-section" disabled={structureLocked}>
        <div className="builder-section__label">Step 5 of 6</div>
        <h2>Mandatory warmup phase<HelpTip topic="warmup" /></h2>
        <p>Collect initial preferences before the recommender starts. Participants see these videos in the entered order.</p>
        <ToggleOption
          checked={warmupEnabled}
          onChange={setWarmupEnabled}
          title="Require a warmup phase"
          hint="Every participant must watch each warmup video and complete all selected feedback before recommendations begin."
        />
        {warmupEnabled && (
          <div className="builder-grid" style={{ marginTop: 14 }}>
            <div className="field">
              <label htmlFor="warmup-video-ids">Ordered warmup video IDs</label>
              <textarea
                id="warmup-video-ids"
                className="input"
                value={warmupVideoIds}
                maxLength={EXPERIMENT_LIMITS.warmupVideoIdsMaxLength}
                onChange={(event) => setWarmupVideoIds(event.currentTarget.value)}
                placeholder={datasetMode === 'existing'
                  ? 'Platform video ID, one per line'
                  : datasetMode === 'platform'
                    ? 'Picked video ID, YouTube ID or URL, or direct video URL, one per line'
                    : 'YouTube ID, YouTube URL, or direct video URL, one per line'}
              />
              <span className="muted">
                {datasetMode === 'existing'
                  ? 'Use IDs from the selected platform dataset.'
                  : datasetMode === 'platform'
                    ? 'Name picked videos by the ID shown under their title (step 2); YouTube and direct videos are added for the warmup only.'
                    : 'Warmup videos are added automatically and excluded from recommendations.'}
              </span>
            </div>
            <div className="field">
              <label htmlFor="warmup-watch-seconds">Minimum watch time per video</label>
              <input
                id="warmup-watch-seconds"
                className="input"
                type="number"
                min={EXPERIMENT_LIMITS.warmupMinWatchSeconds.min}
                max={EXPERIMENT_LIMITS.warmupMinWatchSeconds.max}
                value={warmupMinWatchSeconds}
                onChange={(event) => setWarmupMinWatchSeconds(Number(event.currentTarget.value))}
              />
              <span className="muted">Seconds required before the warmup video can be completed.</span>
            </div>
          </div>
        )}
      </fieldset>
      )}

      <section className="builder-section">
        <h2>{experimentPurpose === 'training' ? 'Feedback collection' : 'Recommendations and feedback'}<HelpTip topic="feedbackTypes" /></h2>
        <p>
          {experimentPurpose === 'training'
            ? 'Set the number of videos and choose the feedback participants must complete on every video.'
            : 'Configure the recommender phase that begins after warmup and select the feedback required on every video.'}
        </p>
        <div className="builder-grid">
          {(experimentPurpose === 'recommender' || trainingVideoSelection === 'random') ? (
          <fieldset className="builder-lock field" disabled={structureLocked} aria-describedby={structureLocked ? 'builder-lock-reason' : undefined} style={{ border: 0, padding: 0, margin: 0 }}>
            <div className="field__label">
              <label htmlFor="depth">
                {experimentPurpose === 'training' ? 'Videos per participant' : 'Recommended videos per participant'}
              </label>
              <HelpTip topic="interactionDepth" />
            </div>
            <input
              id="depth"
              className="input"
              type="number"
              min={1}
              max={participantMode === 'synthetic' ? SYNTHETIC_LIMITS.maxInteractionsPerParticipant : EXPERIMENT_LIMITS.interactionDepth.max}
              value={interactionDepth}
              onChange={(e) => setInteractionDepth(Number(e.currentTarget.value))}
            />
          </fieldset>
          ) : (
            <div className="field">
              <label htmlFor="predefined-video-total">Videos per participant</label>
              <output id="predefined-video-total" className="input">
                {trainingVideoCount || 'Add predefined videos in step 3'}
              </output>
            </div>
          )}
          {experimentPurpose === 'recommender' && (
          <div className="field">
            <label htmlFor="recommendation-limit">Recommendations shown</label>
            <input
              id="recommendation-limit"
              className="input"
              type="number"
              min={EXPERIMENT_LIMITS.recommendationLimit.min}
              max={EXPERIMENT_LIMITS.recommendationLimit.max}
              value={recommendationLimit}
              onChange={(e) => setRecommendationLimit(Number(e.currentTarget.value))}
            />
          </div>
          )}
          <ToggleOption
            checked={shareData}
            onChange={setShareData}
            disabled={shareDataTiming === 'archived'}
            help="shareData"
            title="Share data after completion"
            hint={shareDataTiming === 'onPublish'
              ? 'Publish anonymized interaction logs and feedback for reuse. Saved with the draft and applied when the study is published, here or from the dashboard: a draft is never shared.'
              : shareDataTiming === 'published'
                ? 'Publish anonymized interaction logs and feedback for reuse. Applied when you save your changes.'
                : 'This study is archived: unarchive it from the dashboard to change sharing.'}
          />
        </div>
        <fieldset className="builder-lock builder-grid" disabled={structureLocked} aria-describedby={structureLocked ? 'builder-lock-reason' : undefined} style={{ marginTop: 12, border: 0, padding: 0 }}>
          {FEEDBACK_OPTIONS.map((option) => (
            <ToggleOption
              key={option.id}
              checked={feedbackTypes.includes(option.id)}
              onChange={(checked) => toggleFeedback(option.id, checked)}
              title={option.label}
              hint={option.id === 'implicit' ? 'Records watch time and repeated plays.' : 'Collected in the participant interface.'}
            />
          ))}
        </fieldset>
      </section>

      <section className="builder-section">
        <h2>End feedback form<HelpTip topic="questionnaire" /></h2>
        <p>Add questions that appear after the participant reaches the configured interaction depth.</p>
        {structureLocked && (
          <p className="muted">The questionnaire structure is locked (data collection started): only the wording of the questions can change.</p>
        )}
        <ToggleOption
          checked={endFormEnabled}
          disabled={structureLocked}
          onChange={setEndFormEnabled}
          title="Show final questionnaire"
          hint="Ask participants about perceived relevance, diversity, trust, or effort."
        />
        {endFormEnabled && (
          <div style={{ marginTop: 14 }}>
            {questions.map((question) => (
              <div className="question-row" key={question.id}>
                <input
                  className="input"
                  value={question.text}
                  maxLength={EXPERIMENT_LIMITS.questionTextMaxLength}
                  onChange={(e) => updateQuestion(question.id, { text: e.currentTarget.value })}
                  placeholder="Question text"
                  aria-label="Question text"
                />
                <select
                  className="input"
                  value={question.type}
                  disabled={structureLocked}
                  aria-label="Question type"
                  onChange={(e) => updateQuestion(question.id, { type: e.currentTarget.value as QuestionType })}
                >
                  {QUESTION_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
                </select>
                <button type="button" className="icon-btn" aria-label="Remove question" disabled={structureLocked} onClick={() => removeQuestion(question.id)}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
            ))}
            <button type="button" className="btn" disabled={structureLocked} onClick={() => setQuestions((items) => [...items, { id: createId(), text: '', type: 'text' }])}>
              Add question
            </button>
          </div>
        )}
      </section>

      {participantMode !== 'synthetic' && <CompletionUrlSection completionUrl={completionUrl} setCompletionUrl={setCompletionUrl} />}
    </>
  )
}

/** Sample values for the preview of the substituted completion URL. */
const PREVIEW_VALUES = { externalId: '5f2a9c1e7b', participantId: 'p-0123456789abcdef0123' } as const

/**
 * The end of the study: an optional completion URL (the recruitment
 * platform's completion link), shown to participants on the "Study complete"
 * screen once the server confirms completion, with an automatic redirect.
 */
function CompletionUrlSection({ completionUrl, setCompletionUrl }: { completionUrl: string; setCompletionUrl: Dispatch<SetStateAction<string>> }) {
  const value = completionUrl.trim()
  const problem = completionUrlProblem(value)
  const preview = problem ? null : completionRedirectUrl(value, PREVIEW_VALUES)
  return (
    <section className="builder-section">
      <h2>End of the study</h2>
      <p>
        Optionally send participants back to your recruitment platform when they finish. The &ldquo;Study complete&rdquo;
        screen then shows a button and redirects automatically after a few seconds (only once the server has every
        answer).
      </p>
      <div className="field">
        <div className="field__label">
          <label htmlFor="completion-url">Completion URL (optional)</label>
          <HelpTip topic="completionUrl" />
        </div>
        <input
          id="completion-url"
          className="input"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={completionUrl}
          maxLength={EXPERIMENT_LIMITS.completionUrlMaxLength}
          placeholder={COMPLETION_URL_EXAMPLE}
          aria-invalid={problem ? true : undefined}
          aria-describedby="completion-url-help completion-url-preview"
          onChange={(event) => setCompletionUrl(event.currentTarget.value)}
        />
        <span id="completion-url-help" className="muted">
          An <code>https://</code> address, for example Prolific&rsquo;s <code>{COMPLETION_URL_EXAMPLE}</code>.
          {' '}<code>{'{externalId}'}</code> is replaced by the participant&rsquo;s recruitment id (from the study link,
          e.g. <code>?PROLIFIC_PID=…</code>, or typed in) and <code>{'{participantId}'}</code> by their id in this study,
          both URL-encoded. You can change it after data collection started.
        </span>
        <span id="completion-url-preview" className={problem ? 'form-error' : 'muted'} role={problem ? 'alert' : undefined}>
          {problem
            ? `The completion URL ${problem}.`
            : preview
              ? <>Preview: <code style={{ wordBreak: 'break-all' }}>{preview}</code></>
              : 'Without a URL, participants see the completion screen only.'}
        </span>
      </div>
    </section>
  )
}
