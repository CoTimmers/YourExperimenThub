import type { Dispatch, SetStateAction } from 'react'
import { EXPERIMENT_LIMITS } from '../../lib/experimentContract.ts'
import type { ExperimentPurpose, VideoFormat } from '../../lib/experiments.ts'
import { FORMAT_OPTIONS, PURPOSE_OPTIONS } from './options.ts'

interface StudyStepProps {
  name: string
  setName: Dispatch<SetStateAction<string>>
  code: string
  experimentPurpose: ExperimentPurpose
  setExperimentPurpose: Dispatch<SetStateAction<ExperimentPurpose>>
  videoFormat: VideoFormat
  setVideoFormat: Dispatch<SetStateAction<VideoFormat>>
  participantInstructions: string
  setParticipantInstructions: Dispatch<SetStateAction<string>>
}

export default function StudyStep({
  name,
  setName,
  code,
  experimentPurpose,
  setExperimentPurpose,
  videoFormat,
  setVideoFormat,
  participantInstructions,
  setParticipantInstructions,
}: StudyStepProps) {
  return (
    <section className="builder-section">
      <div className="builder-section__label">Step 1 of 6</div>
      <h2>Study setup</h2>
      <p>Name the study and choose the video interface participants will use.</p>
      <div className="builder-grid">
        <div className="field">
          <label htmlFor="experiment-name">Experiment name</label>
          <input id="experiment-name" className="input" value={name} maxLength={EXPERIMENT_LIMITS.nameMaxLength} onChange={(e) => setName(e.currentTarget.value)} />
        </div>
        <div className="field">
          <label htmlFor="experiment-code">Participant code</label>
          <input id="experiment-code" className="input" value={code} readOnly />
        </div>
      </div>
      <div className="builder-section__label" style={{ marginTop: 16 }}>Study purpose</div>
      <div className="builder-options">
        {PURPOSE_OPTIONS.map((option) => (
          <label className="builder-option" key={option.value}>
            <input
              type="radio"
              name="experiment-purpose"
              checked={experimentPurpose === option.value}
              onChange={() => setExperimentPurpose(option.value)}
            />
            <span>
              <strong>{option.label}</strong>
              <span>{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="builder-section__label" style={{ marginTop: 16 }}>Video interface</div>
      <div className="builder-options">
        {FORMAT_OPTIONS.map((option) => (
          <label className="builder-option" key={option.value}>
            <input
              type="radio"
              name="format"
              checked={videoFormat === option.value}
              onChange={() => setVideoFormat(option.value)}
            />
            <span>
              <strong>{option.label}</strong>
              <span>{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="field" style={{ marginTop: 16 }}>
        <label htmlFor="participant-instructions">Participant instructions (optional)</label>
        <textarea
          id="participant-instructions"
          className="input"
          maxLength={EXPERIMENT_LIMITS.participantInstructionsMaxLength}
          value={participantInstructions}
          onChange={(event) => setParticipantInstructions(event.currentTarget.value)}
          placeholder="Add consent reminders, study-specific tasks, or other instructions shown before the first video."
        />
      </div>
    </section>
  )
}
