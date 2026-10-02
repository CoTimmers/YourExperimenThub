import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ENRICHMENT_LIMITS } from '../../lib/experimentContract.ts'
import type { ExperimentDraft } from '../../lib/experiments.ts'
import { YOUTUBE_KEY_NOTE } from '../../lib/researchCapabilities.ts'

interface EnrichmentDialogProps {
  enrichmentDialogRef: RefObject<HTMLFormElement>
  enrichmentTarget: ExperimentDraft
  enrichmentApiKey: string
  setEnrichmentApiKey: Dispatch<SetStateAction<string>>
  enrichingExperimentId: string | null
  closeEnrichmentDialog: () => void
  enrichVideos: (experiment: ExperimentDraft, youtubeApiKey: string) => void
}

/** Asks for the YouTube Data API key (contract C5/C8) before running video enrichment. */
export default function EnrichmentDialog({
  enrichmentDialogRef,
  enrichmentTarget,
  enrichmentApiKey,
  setEnrichmentApiKey,
  enrichingExperimentId,
  closeEnrichmentDialog,
  enrichVideos,
}: EnrichmentDialogProps) {
  return (
    <div className="dash-modal-backdrop" role="presentation" onMouseDown={closeEnrichmentDialog}>
      <form
        ref={enrichmentDialogRef}
        className="dash-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="enrichment-title"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault()
          enrichVideos(enrichmentTarget, enrichmentApiKey)
        }}
      >
        <h2 id="enrichment-title">Enrich {enrichmentTarget.name}</h2>
        <p>Videos are processed in bounded batches; progress is shown in the database view.</p>
        <div className="dash-field">
          <label htmlFor="youtube-api-key">
            YouTube Data API key (optional)
          </label>
          <input
            id="youtube-api-key"
            type="password"
            value={enrichmentApiKey}
            maxLength={ENRICHMENT_LIMITS.youtubeApiKeyMaxLength}
            onChange={(event) => setEnrichmentApiKey(event.target.value)}
            autoComplete="off"
            placeholder="AIza…"
            aria-describedby="youtube-api-key-note"
            disabled={Boolean(enrichingExperimentId)}
            data-autofocus
          />
          <span id="youtube-api-key-note" className="dash-key-note">{YOUTUBE_KEY_NOTE}</span>
        </div>
        <div className="dash-modal-actions">
          <button type="button" className="btn btn-ghost" onClick={closeEnrichmentDialog} disabled={Boolean(enrichingExperimentId)}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={Boolean(enrichingExperimentId)}>
            {enrichingExperimentId === enrichmentTarget.id ? 'Enriching...' : 'Enrich videos'}
          </button>
        </div>
      </form>
    </div>
  )
}
