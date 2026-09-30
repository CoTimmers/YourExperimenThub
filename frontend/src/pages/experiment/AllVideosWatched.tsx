import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { PAGE_CSS } from './ExperimentStyles.ts'

/** Shown when a resumed participant has already completed every video of this phase. */
export default function AllVideosWatched({ onContinue }: { onContinue: () => void }) {
  const t = useParticipantStrings()
  return (
    <section className="study-intro" aria-labelledby="all-videos-watched-title">
      <style>{PAGE_CSS}</style>
      <div className="study-intro__eyebrow">{t.study.welcomeBack}</div>
      <h1 id="all-videos-watched-title">{t.study.alreadyWatchedTitle}</h1>
      <p className="study-intro__text">{t.study.alreadyWatchedMessage}</p>
      <div className="study-intro__actions">
        <button type="button" className="btn btn-primary" onClick={onContinue}>{t.common.continue}</button>
      </div>
    </section>
  )
}
