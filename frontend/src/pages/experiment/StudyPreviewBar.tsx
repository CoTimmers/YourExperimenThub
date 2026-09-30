import { useId } from 'react'
import type { ExperimentDraft } from '../../lib/experiments.ts'

const BAR_CSS = `
.study-preview-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; padding: 10px 14px; border: 1px dashed var(--accent); border-radius: 8px; background: var(--bg-raised); }
.study-preview-bar__text { display: grid; gap: 3px; min-width: 0; }
.study-preview-bar__text strong { font-size: 14px; }
.study-preview-bar__text span { color: var(--text-2); font-size: 12px; line-height: 1.4; }
.study-preview-bar__arm { display: flex; align-items: center; gap: 8px; }
.study-preview-bar__arm select { height: 34px; padding: 0 28px 0 9px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-input); color: var(--text); }
`

/**
 * Shown on every page of an owner preview (contract C13): which arm the
 * rankings use and the explicit promise that nothing is recorded.
 */
export default function StudyPreviewBar({
  experiment,
  arms,
  arm,
  onArmChange,
  onRestart,
}: {
  experiment: Pick<ExperimentDraft, 'name' | 'experimentPurpose' | 'status'>
  arms: readonly string[]
  arm: string
  onArmChange: (algorithmId: string) => void
  /** Clears this tab's preview progress (instructions, warm-up, completion). */
  onRestart?: () => void
}) {
  const selectId = useId()
  const ranks = experiment.experimentPurpose === 'recommender'
  return (
    <section className="study-preview-bar" aria-label="Owner preview">
      <style>{BAR_CSS}</style>
      <div className="study-preview-bar__text">
        <strong>Owner preview{experiment.status === 'published' ? '' : ` (${experiment.status})`}</strong>
        <span>
          Nothing is recorded: no participant, interaction, answer or ranking event is stored, and this visit does not count toward
          participants.{ranks ? ' Rankings are requested in preview mode for the arm you pick.' : ''}
        </span>
      </div>
      <div className="study-preview-bar__arm">
        {ranks && arms.length > 0 && (
          <>
            <label htmlFor={selectId}>Arm</label>
            <select id={selectId} value={arm} onChange={(event) => onArmChange(event.currentTarget.value)}>
              {arms.map((algorithmId) => <option key={algorithmId} value={algorithmId}>{algorithmId}</option>)}
            </select>
          </>
        )}
        {onRestart && <button type="button" className="btn" onClick={onRestart}>Restart preview</button>}
      </div>
    </section>
  )
}
