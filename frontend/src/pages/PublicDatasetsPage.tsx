import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { downloadSharedResearchDatasetExport, listAllSharedResearchDatasets } from '../api/endpoints.ts'
import type { SharedResearchDatasetSummary } from '../api/types.ts'
import SharedDatasetViewer from '../components/SharedDatasetViewer.tsx'
import { downloadBlob } from '../lib/download.ts'
import TruncatedListNotice from '../components/TruncatedListNotice.tsx'

const PAGE_CSS = `
.datasets-page { max-width: 1180px; margin: 0 auto; padding: 28px 0 56px; }
.datasets-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.datasets-head h1 { font-size: 30px; line-height: 1.1; font-weight: 650; }
.datasets-head p { color: var(--text-2); margin-top: 8px; line-height: 1.5; max-width: 700px; }
.datasets-list { display: grid; gap: 10px; }
.datasets-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 14px; align-items: center; padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.datasets-row h2 { font-size: 17px; font-weight: 650; overflow-wrap: anywhere; }
.datasets-row p { color: var(--text-2); margin-top: 5px; font-size: 13px; }
.datasets-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.datasets-meta { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.datasets-meta span { display: inline-flex; align-items: center; min-height: 26px; padding: 0 8px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 12px; }
.datasets-preview { margin-top: 20px; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.datasets-toolbar { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.datasets-toolbar h2 { font-size: 20px; font-weight: 650; }
.datasets-toolbar p { color: var(--text-2); margin-top: 5px; }
.datasets-toolbar__actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.datasets-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 14px; }
.datasets-count { padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.datasets-count span { display: block; color: var(--text-2); font-size: 12px; }
.datasets-count strong { display: block; margin-top: 3px; font-size: 18px; }
.datasets-empty { padding: 28px; color: var(--text-2); border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); text-align: center; }
@media (max-width: 720px) {
  .datasets-head, .datasets-row { grid-template-columns: 1fr; align-items: start; }
}
`

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Anonymized datasets researchers shared (contract C15). Researcher accounts
 * only (the route is gated); tables are paged and exports streamed by the
 * server. Study codes are never listed: they are participant credentials.
 */
export default function PublicDatasetsPage() {
  const [datasets, setDatasets] = useState<SharedResearchDatasetSummary[]>([])
  const [selected, setSelected] = useState<SharedResearchDatasetSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [downloadingDatasetId, setDownloadingDatasetId] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    listAllSharedResearchDatasets()
      .then((items) => {
        if (!cancelled) setDatasets(items)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load the shared datasets.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function downloadDataset(dataset: SharedResearchDatasetSummary) {
    setDownloadingDatasetId(dataset.id)
    setDownloadError(null)
    try {
      const file = await downloadSharedResearchDatasetExport(dataset.id, { format: 'json' })
      downloadBlob(file.filename, file.blob)
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Could not download this dataset.')
    } finally {
      setDownloadingDatasetId(null)
    }
  }

  return (
    <div className="datasets-page">
      <style>{PAGE_CSS}</style>
      <div className="datasets-head">
        <div>
          <h1>Shared research datasets</h1>
          <p>Browse anonymized experiment datasets shared by researchers for reuse and comparison.</p>
        </div>
        <Link to="/researcher" className="btn">Dashboard</Link>
      </div>

      {loading ? (
        <div className="datasets-empty">Loading shared datasets...</div>
      ) : error ? (
        <div className="form-error" role="alert">{error}</div>
      ) : datasets.length === 0 ? (
        <div className="datasets-empty">No shared datasets are available yet.</div>
      ) : (
        <>
          {downloadError && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{downloadError}</div>}
          <TruncatedListNotice list={datasets} what="shared datasets" />
          <div className="datasets-list">
            {datasets.map((dataset) => (
              <div key={dataset.id} className="datasets-row">
                <div>
                  <h2>{dataset.name}</h2>
                  <p>{dataset.datasetName || 'Shared experiment dataset'} | {dataset.ownerDisplayName} | Updated {formatDate(dataset.updatedAt)}</p>
                  <div className="datasets-meta">
                    <span>{dataset.videoCount} videos</span>
                    <span>{dataset.userCount} users</span>
                    <span>{dataset.interactionCount} interactions</span>
                    <span>{dataset.algorithmCount} algorithms</span>
                    <span>{dataset.videoFormat}</span>
                  </div>
                </div>
                <div className="datasets-actions">
                  <button type="button" className="btn btn-primary" onClick={() => setSelected(dataset)}>
                    View dataset
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={downloadingDatasetId === dataset.id}
                    onClick={() => void downloadDataset(dataset)}
                  >
                    {downloadingDatasetId === dataset.id ? 'Downloading...' : 'Download JSON'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {selected && (
        <div className="datasets-preview">
          <SharedDatasetViewer
            key={selected.id}
            datasetId={selected.id}
            datasetName={selected.datasetName || selected.name}
            onClose={() => setSelected(null)}
          />
        </div>
      )}
    </div>
  )
}
