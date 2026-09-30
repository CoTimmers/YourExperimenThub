import { useCallback, useEffect, useId, useRef } from 'react'
import type { ExperimentDraft, FeedbackType } from '../lib/experiments.ts'
import { PARTICIPANT_LIMITS } from '../lib/experimentContract.ts'
import {
  isExperimentFeedbackComplete,
  type ExperimentFeedbackStatus,
  type RecordFeedbackEvent,
  requiredFeedbackTypes,
  uniqueFeedbackTypes,
} from '../lib/experimentFeedback.ts'
import { useParticipantStrings } from '../lib/i18n/participant.ts'
import CharacterCounter from '../pages/experiment/CharacterCounter.tsx'
import ChoiceGroup from '../pages/experiment/ChoiceGroup.tsx'

const PANEL_CSS = `
.experiment-feedback { display: grid; gap: 14px; margin-top: 16px; padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.experiment-feedback__head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.experiment-feedback__head h2 { margin: 0; font-size: 15px; font-weight: 650; }
.experiment-feedback__state { color: var(--text-2); font-size: 12px; }
.experiment-feedback__group { display: grid; gap: 8px; }
.experiment-feedback__label { color: var(--text-2); font-size: 12px; font-weight: 600; }
.experiment-feedback__buttons { display: flex; gap: 8px; flex-wrap: wrap; }
.experiment-feedback__buttons .active { color: #fff; background: var(--accent); }
.experiment-feedback textarea { width: 100%; min-height: 84px; resize: vertical; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text); }
.experiment-feedback__note { color: var(--text-2); font-size: 12px; line-height: 1.4; }
`

const RATING_MAX = 5
/** A radio choice is recorded once it settles (arrow keys move the choice one step at a time). */
export const CHOICE_COMMIT_DELAY_MS = 400

interface ExperimentFeedbackPanelProps {
  experiment: Pick<ExperimentDraft, 'feedbackTypes'>
  videoId: string
  title: string
  algorithmId: string
  rank: number | ''
  format: string
  source: string
  sourceId?: string
  status: ExperimentFeedbackStatus
  onStatusChange: (patch: Partial<ExperimentFeedbackStatus>) => void
  onRecord: RecordFeedbackEvent
  renderTypes?: FeedbackType[]
}

type RecordInput = Parameters<RecordFeedbackEvent>[0]

/**
 * The participant's feedback on one study video, in the study language. Every
 * answer is recorded through the outbox: "Saving…" while the first attempt
 * runs (moving on waits for it), "Saved on this device" when it is queued for
 * later delivery, and a discreet non-blocking note when the server refused it.
 */
export default function ExperimentFeedbackPanel({
  experiment,
  videoId,
  title,
  algorithmId,
  rank,
  format,
  source,
  sourceId,
  status,
  onStatusChange,
  onRecord,
  renderTypes,
}: ExperimentFeedbackPanelProps) {
  const t = useParticipantStrings()
  const textId = useId()
  // The steps the server requires (a study without configured feedback: the watch requirement).
  const types = renderTypes ? uniqueFeedbackTypes(renderTypes) : requiredFeedbackTypes(experiment)
  const complete = isExperimentFeedbackComplete(experiment, status)
  const saving = status.syncState === 'saving'
  const pendingChoice = useRef<{ timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null)

  const record = useCallback(async (input: RecordInput, report: (patch: Partial<ExperimentFeedbackStatus>) => void) => {
    try {
      const result = await onRecord(input)
      report({ syncState: result.syncState })
    } catch {
      report({ syncState: 'failed' })
    }
  }, [onRecord])

  /** Records a pending radio choice right away (focus left the group, the video changes, the panel unmounts). */
  const commitPendingChoice = useCallback(() => {
    const pending = pendingChoice.current
    if (!pending) return
    pendingChoice.current = null
    clearTimeout(pending.timer)
    pending.run()
  }, [])

  useEffect(() => commitPendingChoice, [commitPendingChoice, videoId])

  function recordNow(patch: Partial<ExperimentFeedbackStatus>, input: RecordInput) {
    onStatusChange({ ...patch, syncState: 'saving' })
    void record(input, onStatusChange)
  }

  function recordChoice(patch: Partial<ExperimentFeedbackStatus>, input: RecordInput) {
    onStatusChange({ ...patch, syncState: 'saving' })
    if (pendingChoice.current) clearTimeout(pendingChoice.current.timer)
    // The report goes to the video the choice was made for, even if the page moved on.
    const report = onStatusChange
    const run = () => {
      void record(input, report)
    }
    pendingChoice.current = {
      run,
      timer: setTimeout(() => {
        pendingChoice.current = null
        run()
      }, CHOICE_COMMIT_DELAY_MS),
    }
  }

  function baseMetadata(feedbackType: FeedbackType) {
    return { format, source, sourceId, title, feedbackType }
  }

  if (types.length === 0) return null

  if (status.unavailable) {
    return (
      <section className="experiment-feedback" aria-label={t.feedback.title}>
        <style>{PANEL_CSS}</style>
        <div className="experiment-feedback__head">
          <h2>{t.feedback.unavailableTitle}</h2>
          <span className="experiment-feedback__state">{t.feedback.unavailableState}</span>
        </div>
        <div className="experiment-feedback__note">{t.feedback.unavailableNote}</div>
      </section>
    )
  }

  const stateLabel = saving
    ? t.feedback.stateSaving
    : status.syncState === 'queued'
      ? t.feedback.stateQueued
      : status.syncState === 'unsent'
        ? t.feedback.stateUnsent
      : status.syncState === 'failed'
        ? t.feedback.stateFailed
        : complete ? t.feedback.stateSaved : t.feedback.stateRequired
  const textDraft = status.textDraft ?? ''

  return (
    <section className="experiment-feedback" aria-label={t.feedback.title}>
      <style>{PANEL_CSS}</style>
      <div className="experiment-feedback__head">
        <h2>{t.feedback.title}</h2>
        <span className="experiment-feedback__state" role="status">{stateLabel}</span>
      </div>

      {types.includes('likeDislike') && (
        <ChoiceGroup<'like' | 'dislike'>
          legend={t.feedback.relevance}
          options={[
            { value: 'like', label: t.feedback.relevant },
            { value: 'dislike', label: t.feedback.notRelevant },
          ]}
          value={status.likeDislike}
          onBlur={commitPendingChoice}
          onChange={(next) => recordChoice({ likeDislike: next }, {
            videoId,
            eventType: 'like_dislike',
            liked: next === 'like',
            algorithmId,
            rank,
            metadata: { ...baseMetadata('likeDislike'), reaction: next },
          })}
        />
      )}

      {types.includes('rating') && (
        <ChoiceGroup<number>
          legend={t.feedback.rating}
          hint={t.feedback.ratingScaleHint(RATING_MAX)}
          options={Array.from({ length: RATING_MAX }, (_, index) => ({
            value: index + 1,
            label: String(index + 1),
            accessibleLabel: t.feedback.ratingOption(index + 1, RATING_MAX),
          }))}
          value={status.rating}
          onBlur={commitPendingChoice}
          onChange={(value) => recordChoice({ rating: value }, {
            videoId,
            eventType: 'rating',
            rating: value,
            algorithmId,
            rank,
            metadata: baseMetadata('rating'),
          })}
        />
      )}

      {types.includes('clicks') && (
        <div className="experiment-feedback__group">
          <div className="experiment-feedback__label" id={`${textId}-choice`}>{t.feedback.choice}</div>
          <div className="experiment-feedback__buttons">
            <button
              type="button"
              className={status.clicks ? 'btn active' : 'btn'}
              aria-pressed={status.clicks === true}
              aria-describedby={`${textId}-choice`}
              disabled={saving}
              onClick={() => {
                recordNow({ clicks: true }, {
                  videoId,
                  eventType: 'click',
                  algorithmId,
                  rank,
                  metadata: { ...baseMetadata('clicks'), action: 'selected_video' },
                })
              }}
            >
              {status.clicks ? t.feedback.selected : t.feedback.selectVideo}
            </button>
          </div>
        </div>
      )}

      {types.includes('text') && (
        <div className="experiment-feedback__group">
          <label className="experiment-feedback__label" htmlFor={textId}>{t.feedback.text}</label>
          <textarea
            id={textId}
            value={textDraft}
            maxLength={PARTICIPANT_LIMITS.textFeedbackMaxLength}
            aria-describedby={`${textId}-count`}
            onChange={(event) => onStatusChange({ textDraft: event.currentTarget.value, textSubmitted: '' })}
          />
          <CharacterCounter id={`${textId}-count`} length={textDraft.length} max={PARTICIPANT_LIMITS.textFeedbackMaxLength} />
          <div className="experiment-feedback__buttons">
            <button
              type="button"
              className="btn"
              disabled={saving || !textDraft.trim()}
              onClick={() => {
                const text = textDraft.trim()
                if (!text) return
                recordNow({ textSubmitted: text }, {
                  videoId,
                  eventType: 'text_feedback',
                  textFeedback: text,
                  algorithmId,
                  rank,
                  metadata: baseMetadata('text'),
                })
              }}
            >
              {t.feedback.saveText}
            </button>
          </div>
        </div>
      )}

      {types.includes('implicit') && (
        <div className="experiment-feedback__note">
          {status.implicit ? t.feedback.implicitMet : t.feedback.implicitPending}
        </div>
      )}

      {!complete && <div className="experiment-feedback__note">{t.feedback.completeToContinue}</div>}
      {status.syncState === 'queued' && <div className="experiment-feedback__note" role="status">{t.feedback.queuedNote}</div>}
      {status.syncState === 'unsent' && <div className="experiment-feedback__note" role="status">{t.feedback.unsentNote}</div>}
      {status.syncState === 'failed' && <div className="experiment-feedback__note" role="status">{t.feedback.failedNote}</div>}
    </section>
  )
}
