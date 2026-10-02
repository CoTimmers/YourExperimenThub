import type { Dispatch, SetStateAction } from 'react'
import { EXPERIMENT_LIMITS } from '../../lib/experimentContract.ts'
import type { DatasetMode, TrainingVideoSelection } from '../../lib/experiments.ts'
import { TRAINING_SELECTION_OPTIONS } from './options.ts'
import HelpTip from '../../components/HelpTip.tsx'

interface TrainingSelectionStepProps {
  trainingVideoSelection: TrainingVideoSelection
  setTrainingVideoSelection: Dispatch<SetStateAction<TrainingVideoSelection>>
  trainingVideoIds: string
  setTrainingVideoIds: Dispatch<SetStateAction<string>>
  datasetMode: DatasetMode
  trainingVideoCount: number
}

export default function TrainingSelectionStep({
  trainingVideoSelection,
  setTrainingVideoSelection,
  trainingVideoIds,
  setTrainingVideoIds,
  datasetMode,
  trainingVideoCount,
}: TrainingSelectionStepProps) {
  return (
    <section className="builder-section">
      <div className="builder-section__label">Step 3 of 6</div>
      <h2>Training video selection<HelpTip topic="trainingSelection" /></h2>
      <p>Choose how videos are assigned for feedback collection. No recommender is run during this study.</p>
      <div className="builder-options">
        {TRAINING_SELECTION_OPTIONS.map((option) => (
          <label className="builder-option" key={option.value}>
            <input
              type="radio"
              name="training-video-selection"
              checked={trainingVideoSelection === option.value}
              onChange={() => setTrainingVideoSelection(option.value)}
            />
            <span>
              <strong>{option.label}</strong>
              <span>{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {trainingVideoSelection === 'predefined' && (
        <div className="field" style={{ marginTop: 16 }}>
          <label htmlFor="training-video-ids">Ordered video IDs</label>
          <textarea
            id="training-video-ids"
            className="input"
            value={trainingVideoIds}
            maxLength={EXPERIMENT_LIMITS.trainingVideoIdsMaxLength}
            onChange={(event) => setTrainingVideoIds(event.currentTarget.value)}
            placeholder={datasetMode === 'existing'
              ? 'Video ID from the selected dataset, one per line'
              : datasetMode === 'platform'
                ? 'Picked video ID (shown in step 2), YouTube ID or URL, or direct video URL, one per line'
                : 'YouTube ID, YouTube URL, or direct video URL, one per line'}
          />
          <span className="muted">
            {trainingVideoCount} video{trainingVideoCount === 1 ? '' : 's'} configured.
          </span>
        </div>
      )}
    </section>
  )
}
