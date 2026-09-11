import type { ExperimentDraft, FeedbackType } from '../lib/experiments.ts'
import {
  isExperimentFeedbackComplete,
  type ExperimentFeedbackStatus,
  type RecordFeedbackEvent,
  uniqueFeedbackTypes,
} from '../lib/experimentFeedback.ts'

const PANEL_CSS = `
.experiment-feedback { display: grid; gap: 12px; margin-top: 16px; padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.experiment-feedback__head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.experiment-feedback__head h2 { margin: 0; font-size: 15px; font-weight: 650; }
.experiment-feedback__state { color: var(--text-2); font-size: 12px; }
.experiment-feedback__group { display: grid; gap: 8px; }
.experiment-feedback__label { color: var(--text-2); font-size: 12px; font-weight: 600; }
.experiment-feedback__buttons { display: flex; gap: 8px; flex-wrap: wrap; }
.experiment-feedback__buttons .active, .experiment-feedback__rating .active { color: #fff; background: var(--accent); }
.experiment-feedback__rating { display: flex; gap: 6px; flex-wrap: wrap; }
.experiment-feedback__rating button { min-width: 38px; }
.experiment-feedback textarea { width: 100%; min-height: 84px; resize: vertical; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text); }
.experiment-feedback__note { color: var(--text-2); font-size: 12px; line-height: 1.4; }
.experiment-feedback__note.error { color: var(--danger, #d93025); }
`

interface ExperimentFeedbackPanelProps {
  experiment: Pick<ExperimentDraft, 'feedbackTypes'>
  videoId: string
  title: string
  algorithmId: string
  rank: number
  format: string
  source: string
  sourceId?: string
  status: ExperimentFeedbackStatus
  onStatusChange: (patch: Partial<ExperimentFeedbackStatus>) => void
  onRecord: RecordFeedbackEvent
  renderTypes?: FeedbackType[]
}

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
  const types = uniqueFeedbackTypes(renderTypes ?? experiment.feedbackTypes)
  const complete = isExperimentFeedbackComplete(experiment, status)
  const saving = status.syncState === 'saving'

  async function record(
    patch: Partial<ExperimentFeedbackStatus>,
    input: Parameters<RecordFeedbackEvent>[0],
  ) {
    onStatusChange({ ...patch, syncState: 'saving', syncMessage: '' })
    try {
      const result = await onRecord(input)
      onStatusChange({ syncState: result.syncState, syncMessage: result.message ?? '' })
    } catch (reason) {
      onStatusChange({
        syncState: 'failed',
        syncMessage: reason instanceof Error ? reason.message : 'This feedback could not be saved. Try again.',
      })
    }
  }

  function baseMetadata(feedbackType: FeedbackType) {
    return { format, source, sourceId, title, feedbackType }
  }

  if (types.length === 0) return null

  if (status.unavailable) {
    return (
      <section className="experiment-feedback" aria-label="Experiment feedback">
        <style>{PANEL_CSS}</style>
        <div className="experiment-feedback__head">
          <h2>Video unavailable</h2>
          <span className="experiment-feedback__state">Skipped</span>
        </div>
        <div className="experiment-feedback__note">
          This video could not be displayed. No feedback or minimum watch time is required for it.
        </div>
      </section>
    )
  }

  return (
    <section className="experiment-feedback" aria-label="Experiment feedback">
      <style>{PANEL_CSS}</style>
      <div className="experiment-feedback__head">
        <h2>Feedback</h2>
        <span className="experiment-feedback__state" role="status">
          {saving
            ? 'Saving…'
            : status.syncState === 'queued'
              ? 'Saved on device · sync queued'
              : status.syncState === 'failed'
                ? 'Not saved'
                : complete ? 'Saved' : 'Required'}
        </span>
      </div>

      {types.includes('likeDislike') && (
        <div className="experiment-feedback__group">
          <div className="experiment-feedback__label">Relevance</div>
          <div className="experiment-feedback__buttons">
            <button
              type="button"
              className={status.likeDislike === 'like' ? 'btn active' : 'btn'}
              disabled={saving}
              onClick={() => {
                const next = status.likeDislike === 'like' ? undefined : 'like'
                void record({ likeDislike: next }, {
                  videoId,
                  eventType: 'like_dislike',
                  liked: next === undefined ? '' : true,
                  algorithmId,
                  rank,
                  metadata: { ...baseMetadata('likeDislike'), reaction: next ?? 'none' },
                })
              }}
            >
              Relevant
            </button>
            <button
              type="button"
              className={status.likeDislike === 'dislike' ? 'btn active' : 'btn'}
              disabled={saving}
              onClick={() => {
                const next = status.likeDislike === 'dislike' ? undefined : 'dislike'
                void record({ likeDislike: next }, {
                  videoId,
                  eventType: 'like_dislike',
                  liked: next === undefined ? '' : false,
                  algorithmId,
                  rank,
                  metadata: { ...baseMetadata('likeDislike'), reaction: next ?? 'none' },
                })
              }}
            >
              Not relevant
            </button>
          </div>
        </div>
      )}

      {types.includes('rating') && (
        <div className="experiment-feedback__group">
          <div className="experiment-feedback__label">Rating</div>
          <div className="experiment-feedback__rating">
            {[1, 2, 3, 4, 5].map((value) => (
              <button
                key={value}
                type="button"
                className={status.rating === value ? 'btn active' : 'btn'}
                aria-pressed={status.rating === value}
                disabled={saving}
                onClick={() => {
                  void record({ rating: value }, {
                    videoId,
                    eventType: 'rating',
                    rating: value,
                    algorithmId,
                    rank,
                    metadata: baseMetadata('rating'),
                  })
                }}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
      )}

      {types.includes('clicks') && (
        <div className="experiment-feedback__group">
          <div className="experiment-feedback__label">Click choice</div>
          <button
            type="button"
            className={status.clicks ? 'btn active' : 'btn'}
            disabled={saving}
            onClick={() => {
              void record({ clicks: true }, {
                videoId,
                eventType: 'click',
                algorithmId,
                rank,
                metadata: { ...baseMetadata('clicks'), action: 'selected_video' },
              })
            }}
          >
            Select this video
          </button>
        </div>
      )}

      {types.includes('text') && (
        <div className="experiment-feedback__group">
          <label className="experiment-feedback__label" htmlFor={`feedback-text-${videoId}`}>Text feedback</label>
          <textarea
            id={`feedback-text-${videoId}`}
            value={status.textDraft ?? ''}
            onChange={(event) => onStatusChange({ textDraft: event.currentTarget.value, textSubmitted: '' })}
          />
          <button
            type="button"
            className="btn"
            disabled={saving || !status.textDraft?.trim()}
            onClick={() => {
              const text = status.textDraft?.trim() ?? ''
              if (!text) return
              void record({ textSubmitted: text }, {
                videoId,
                eventType: 'text_feedback',
                textFeedback: text,
                algorithmId,
                rank,
                metadata: baseMetadata('text'),
              })
            }}
          >
            Save feedback
          </button>
        </div>
      )}

      {types.includes('implicit') && (
        <div className="experiment-feedback__note">
          {status.implicit ? 'Watch requirement met.' : 'Keep watching to continue.'}
        </div>
      )}

      {!complete && <div className="experiment-feedback__note">Complete the required feedback to continue.</div>}
      {status.syncMessage && (
        <div className={`experiment-feedback__note${status.syncState === 'failed' ? ' error' : ''}`} role={status.syncState === 'failed' ? 'alert' : 'status'}>
          {status.syncMessage}
        </div>
      )}
    </section>
  )
}
