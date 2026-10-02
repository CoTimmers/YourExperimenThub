import type { Dispatch, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { EXPERIMENT_LIMITS, PARTICIPANT_LANGUAGES, isParticipantLanguage, type ParticipantLanguage } from '../../lib/experimentContract.ts'
import type { ExperimentPurpose, VideoFormat } from '../../lib/experiments.ts'
import { FORMAT_OPTIONS, PURPOSE_OPTIONS } from './options.ts'
import HelpTip from '../../components/HelpTip.tsx'

/** Endonyms of the participant interface languages (contract C20). */
const LANGUAGE_LABELS: Record<ParticipantLanguage, string> = {
  en: 'English',
  fr: 'Français',
  nl: 'Nederlands',
  de: 'Deutsch',
}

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
  consentText: string
  setConsentText: Dispatch<SetStateAction<string>>
  participantLanguage: ParticipantLanguage
  setParticipantLanguage: Dispatch<SetStateAction<ParticipantLanguage>>
  /** Data collection started: the study purpose can no longer change (contract C14). */
  structureLocked: boolean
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
  consentText,
  setConsentText,
  participantLanguage,
  setParticipantLanguage,
  structureLocked,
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
      <div className="builder-section__label" style={{ marginTop: 16 }}>Study purpose<HelpTip topic="studyPurpose" /></div>
      <fieldset className="builder-lock builder-options" disabled={structureLocked}>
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
      </fieldset>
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
        <div className="field__label">
          <label htmlFor="participant-language">Participant interface language</label>
          <HelpTip topic="participantLanguage" />
        </div>
        <select
          id="participant-language"
          className="input"
          value={participantLanguage}
          onChange={(event) => {
            const value = event.currentTarget.value
            if (isParticipantLanguage(value)) setParticipantLanguage(value)
          }}
        >
          {PARTICIPANT_LANGUAGES.map((language) => (
            <option key={language} value={language}>{LANGUAGE_LABELS[language]}</option>
          ))}
        </select>
        <span className="muted">
          The language of the buttons, prompts and messages participants see. Write your instructions and questions in the same language.
        </span>
      </div>
      <div className="field" style={{ marginTop: 16 }}>
        <label htmlFor="participant-instructions">Participant instructions (optional)</label>
        <textarea
          id="participant-instructions"
          className="input"
          maxLength={EXPERIMENT_LIMITS.participantInstructionsMaxLength}
          value={participantInstructions}
          onChange={(event) => setParticipantInstructions(event.currentTarget.value)}
          placeholder="Add study-specific tasks or other instructions shown before the first video."
        />
      </div>
      <div className="field" style={{ marginTop: 16 }}>
        <div className="field__label">
          <label htmlFor="consent-text">Informed consent (optional)</label>
          <HelpTip topic="consent" />
        </div>
        <textarea
          id="consent-text"
          className="input"
          rows={8}
          maxLength={EXPERIMENT_LIMITS.consentTextMaxLength}
          value={consentText}
          disabled={structureLocked}
          aria-describedby="consent-text-help"
          onChange={(event) => setConsentText(event.currentTarget.value)}
          placeholder="Who runs the study and why, what participants do, what data is collected and how it is used, stored and shared, that taking part is voluntary and how to withdraw, and whom to contact."
        />
        <span id="consent-text-help" className="muted">
          Shown as plain text before a participant joins; they must tick “I agree” to take part, and declining records nothing.
          Each participant row keeps when they agreed and which text ({consentText.length.toLocaleString()} / {EXPERIMENT_LIMITS.consentTextMaxLength.toLocaleString()} characters).
          Write it in the participant language; the surrounding buttons follow that language.
          {structureLocked ? ' Locked: participants have already agreed to this text.' : ' Once the first participant joins, the text can no longer change.'}
          {' '}Leave it empty for no consent step. You are the controller of your participants’ data: the text must meet
          your ethics approval and the law (see the <Link to="/terms" target="_blank" rel="noopener" style={{ color: 'var(--link)' }}>Terms of Use</Link>{' '}
          and the <Link to="/guide#consent-and-data-protection" target="_blank" rel="noopener" style={{ color: 'var(--link)' }}>researcher guide</Link>).
        </span>
      </div>
    </section>
  )
}
