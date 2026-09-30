import type { Dispatch, SetStateAction } from 'react'
import { useState } from 'react'
import type { SharedResearchDatasetSummary } from '../../api/types.ts'
import SharedDatasetViewer from '../../components/SharedDatasetViewer.tsx'
import TruncatedListNotice from '../../components/TruncatedListNotice.tsx'

interface SharedLibrarySectionProps {
  sharedDatasets: SharedResearchDatasetSummary[]
  sharedLoading: boolean
  sharedError: string | null
  setSharedError: Dispatch<SetStateAction<string | null>>
}

/** Anonymized datasets researchers shared, with a read-only, server-paged database preview. */
export default function SharedLibrarySection({
  sharedDatasets,
  sharedLoading,
  sharedError,
  setSharedError,
}: SharedLibrarySectionProps) {
  const [open, setOpen] = useState<SharedResearchDatasetSummary | null>(null)

  return (
    <section className="dash-db-view" aria-label="Shared research library">
      <div className="dash-db-toolbar">
        <div>
          <h2>Shared research library</h2>
          <p>
            Experiments marked as shared are available here as anonymized datasets for signed-in researchers.
            Participant IDs are replaced by stable pseudonyms and private profile, contact and free-text fields are removed.
          </p>
        </div>
      </div>
      {sharedLoading ? (
        <div className="dash-db-empty">Loading shared datasets...</div>
      ) : sharedError ? (
        <div className="form-error" role="alert">{sharedError}</div>
      ) : sharedDatasets.length === 0 ? (
        <div className="dash-db-empty">No shared research datasets yet.</div>
      ) : (
        <div className="dash-shared-list">
          <TruncatedListNotice list={sharedDatasets} what="shared datasets" />
          {sharedDatasets.map((dataset) => (
            <div key={dataset.id} className="dash-shared-row">
              <div>
                <strong>{dataset.name}</strong>
                <span>
                  {dataset.ownerDisplayName} | {dataset.videoCount} videos | {dataset.userCount} users | {dataset.interactionCount} interactions
                </span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSharedError(null)
                  setOpen(dataset)
                }}
              >
                View shared data
              </button>
            </div>
          ))}
        </div>
      )}

      {open && (
        <div style={{ marginTop: 16 }}>
          <SharedDatasetViewer
            key={open.id}
            datasetId={open.id}
            datasetName={open.datasetName || open.name}
            onClose={() => setOpen(null)}
          />
        </div>
      )}
    </section>
  )
}
