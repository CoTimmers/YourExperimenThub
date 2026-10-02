import type { ExperimentDraft } from '../../lib/experiments.ts'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { PAGE_CSS } from './ExperimentStyles.ts'

/** The researcher's instructions (their own text, shown as written) before the study starts. */
export default function StudyInstructions({
  experiment,
  onContinue,
}: {
  experiment: ExperimentDraft
  onContinue: () => void
}) {
  const t = useParticipantStrings()
  return (
    <section className="study-intro" aria-labelledby="study-instructions-title">
      <style>{PAGE_CSS}</style>
      <div className="study-intro__eyebrow">{t.instructions.eyebrow}</div>
      <h1 id="study-instructions-title">{experiment.name}</h1>
      <div className="study-intro__text">{experiment.participantInstructions}</div>
      <div className="study-intro__actions">
        <button type="button" className="btn btn-primary" onClick={onContinue}>
          {t.instructions.start}
        </button>
      </div>
    </section>
  )
}
