import type { ExperimentDraft } from '../../lib/experiments.ts'
import { PAGE_CSS } from './ExperimentStyles.ts'

export default function StudyInstructions({
  experiment,
  onContinue,
}: {
  experiment: ExperimentDraft
  onContinue: () => void
}) {
  return (
    <section className="study-intro" aria-labelledby="study-instructions-title">
      <style>{PAGE_CSS}</style>
      <div className="study-intro__eyebrow">Before you begin</div>
      <h1 id="study-instructions-title">{experiment.name}</h1>
      <div className="study-intro__text">{experiment.participantInstructions}</div>
      <div className="study-intro__actions">
        <button type="button" className="btn btn-primary" onClick={onContinue}>
          Start study
        </button>
      </div>
    </section>
  )
}
