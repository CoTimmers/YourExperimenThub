import type { PublishedAlgorithmSnapshot } from '../../api/types.ts'
import {
  FEEDBACK_OPTIONS,
  countNonEmptyLines,
  type DatasetMode,
  type ExperimentPurpose,
  type FeedbackQuestion,
  type FeedbackType,
  type ParticipantMode,
  type SyntheticPersona,
  type TrainingVideoSelection,
  type VideoFormat,
} from '../../lib/experiments.ts'
import { DATASET_OPTIONS } from './options.ts'
import { completionUrlHost } from '../../lib/completionUrl.ts'
import HelpTip from '../../components/HelpTip.tsx'

interface ReviewStepProps {
  name: string
  experimentPurpose: ExperimentPurpose
  videoFormat: VideoFormat
  datasetName: string
  datasetMode: DatasetMode
  trainingVideoSelection: TrainingVideoSelection
  interactionDepth: number
  trainingVideoCount: number
  warmupVideoCount: number
  warmupMinWatchSeconds: number
  recommendationLimit: number
  filterMethodCount: number
  preFilterCount: number
  postFilterCount: number
  publishedAlgorithms: PublishedAlgorithmSnapshot[]
  /** "name — quick function" or "name — Python project (…)"; null without a researcher-defined arm. */
  customAlgorithmSummary: string | null
  participantMode: ParticipantMode
  participantEmails: string[]
  syntheticPersonas: SyntheticPersona[]
  syntheticRunCount: number
  userIds: string
  participantInstructions: string
  consentText: string
  /** The completion URL as saved (trimmed; empty = none). */
  completionUrl: string
  feedbackTypes: FeedbackType[]
  endFormEnabled: boolean
  questions: FeedbackQuestion[]
}

export default function ReviewStep({
  name,
  experimentPurpose,
  videoFormat,
  datasetName,
  datasetMode,
  trainingVideoSelection,
  interactionDepth,
  trainingVideoCount,
  warmupVideoCount,
  warmupMinWatchSeconds,
  recommendationLimit,
  filterMethodCount,
  preFilterCount,
  postFilterCount,
  publishedAlgorithms,
  customAlgorithmSummary,
  participantMode,
  participantEmails,
  syntheticPersonas,
  syntheticRunCount,
  userIds,
  participantInstructions,
  consentText,
  completionUrl,
  feedbackTypes,
  endFormEnabled,
  questions,
}: ReviewStepProps) {
  return (
    <section className="builder-section">
      <div className="builder-section__label">Step 6 of 6</div>
      <h2>{participantMode === 'synthetic' ? 'Review and run' : 'Review and publish'}<HelpTip topic="publishing" /></h2>
      <p>{participantMode === 'synthetic' ? 'Confirm the LLM experiment configuration before starting the run.' : 'Confirm the participant journey before saving the study.'}</p>
      <div className="builder-review">
        <div className="builder-review__row"><span>Study</span><strong>{name.trim() || 'Unnamed experiment'}</strong></div>
        <div className="builder-review__row">
          <span>Purpose</span>
          <strong>{experimentPurpose === 'training' ? 'Algorithm training data collection' : 'Recommender-system evaluation'}</strong>
        </div>
        <div className="builder-review__row"><span>Interface</span><strong>{videoFormat === 'short' ? 'Short videos' : 'Long videos'}</strong></div>
        <div className="builder-review__row"><span>Dataset</span><strong>{datasetName || DATASET_OPTIONS.find((option) => option.value === datasetMode)?.label}</strong></div>
        {experimentPurpose === 'training' ? (
          <div className="builder-review__row">
            <span>Video selection</span>
            <strong>
              {trainingVideoSelection === 'random'
                ? `${interactionDepth} randomized videos per participant`
                : `${trainingVideoCount} predefined videos`}
            </strong>
          </div>
        ) : (
          <>
            <div className="builder-review__row"><span>Warmup</span><strong>{warmupVideoCount > 0 ? `${warmupVideoCount} mandatory videos, ${warmupMinWatchSeconds}s minimum each` : 'Disabled'}</strong></div>
            <div className="builder-review__row"><span>Recommender phase</span><strong>{interactionDepth} videos with {recommendationLimit} recommendations shown</strong></div>
            <div className="builder-review__row">
              <span>Filtering pipeline</span>
              <strong>
                {filterMethodCount > 0
                  ? `${preFilterCount} pre-filter${preFilterCount === 1 ? '' : 's'} → algorithm → ${postFilterCount} post-filter${postFilterCount === 1 ? '' : 's'}`
                  : 'Algorithm only'}
              </strong>
            </div>
            {customAlgorithmSummary && (
              <div className="builder-review__row"><span>Researcher-defined algorithm</span><strong>{customAlgorithmSummary}</strong></div>
            )}
            {publishedAlgorithms.length > 0 && (
              <div className="builder-review__row">
                <span>Pinned catalog algorithms</span>
                <strong>
                  {publishedAlgorithms
                    .map((snapshot) => `${snapshot.name} v${snapshot.version} (${snapshot.authorDisplayName}${snapshot.checksum ? `, ${snapshot.checksum.slice(0, 12)}` : ''})`)
                    .join('; ')}
                </strong>
              </div>
            )}
          </>
        )}
        <div className="builder-review__row">
          <span>Participants</span>
          <strong>
            {participantMode === 'emailInvites'
              ? `${participantEmails.length} verified email invitations`
              : participantMode === 'synthetic'
                ? `${syntheticPersonas.length} personas across ${syntheticRunCount} LLM-driven runs`
                : countNonEmptyLines(userIds) > 0
                  ? `${countNonEmptyLines(userIds)} preassigned IDs plus study-code access`
                  : 'Open enrollment by study code'}
          </strong>
        </div>
        <div className="builder-review__row"><span>Participant instructions</span><strong>{participantInstructions.trim() ? 'Configured' : 'None'}</strong></div>
        {participantMode !== 'synthetic' && (
          <div className="builder-review__row"><span>Informed consent</span><strong>{consentText.trim() ? 'Participants agree before they join' : 'No consent step'}</strong></div>
        )}
        {participantMode !== 'synthetic' && (
          <div className="builder-review__row">
            <span>After completion</span>
            <strong>{completionUrl ? `Sent to ${completionUrlHost(completionUrl) || 'the completion URL'}` : 'Completion screen only'}</strong>
          </div>
        )}
        <div className="builder-review__row"><span>Required feedback</span><strong>{feedbackTypes.map((type) => FEEDBACK_OPTIONS.find((option) => option.id === type)?.label ?? type).join(', ') || 'None'}</strong></div>
        <div className="builder-review__row"><span>Final questionnaire</span><strong>{endFormEnabled ? `${questions.filter((question) => question.text.trim()).length} questions` : 'Disabled'}</strong></div>
      </div>
    </section>
  )
}
