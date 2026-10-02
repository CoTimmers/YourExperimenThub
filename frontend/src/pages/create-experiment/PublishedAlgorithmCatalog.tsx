import type { Dispatch, SetStateAction } from 'react'
import type { PublishedAlgorithmSnapshot } from '../../api/types.ts'
import { ALGORITHM_CONTEXT_VARIABLES, ALGORITHM_VARIABLES } from '../../lib/algorithmConfiguration.ts'
import type { PublishedAlgorithmCatalogState } from './usePublishedAlgorithmCatalog.ts'
import TruncatedListNotice from '../../components/TruncatedListNotice.tsx'
import HelpTip from '../../components/HelpTip.tsx'

interface PublishedAlgorithmCatalogProps {
  algorithms: string[]
  publishedAlgorithms: PublishedAlgorithmSnapshot[]
  setPublishedAlgorithms: Dispatch<SetStateAction<PublishedAlgorithmSnapshot[]>>
  catalog: PublishedAlgorithmCatalogState
}

/** Catalog of published researcher algorithms that can be pinned as immutable experiment arms. */
export default function PublishedAlgorithmCatalog({
  algorithms,
  publishedAlgorithms,
  setPublishedAlgorithms,
  catalog,
}: PublishedAlgorithmCatalogProps) {
  const {
    algorithmCatalog,
    catalogDetails,
    catalogExpandedId,
    setCatalogExpandedId,
    catalogLoading,
    catalogError,
    inspectPublishedAlgorithm,
    togglePublishedAlgorithm,
    prepareNewPublishedVersion,
    unpublishAlgorithm,
  } = catalog
  return (
    <section className="builder-catalog" aria-labelledby="published-algorithm-title">
      <div className="builder-catalog__head">
        <div>
          <h4><span id="published-algorithm-title">Published researcher algorithms</span><HelpTip topic="publishedAlgorithms" /></h4>
          <p className="muted">Inspect public Python, its variable contract, author, and immutable version before adding it as an arm.</p>
        </div>
        {catalogLoading && <span role="status">Loading catalog…</span>}
      </div>
      {catalogError && <div className="form-error" role="alert">{catalogError}</div>}
      <TruncatedListNotice list={algorithmCatalog} what="published algorithms" />
      {!catalogLoading && algorithmCatalog.length === 0 && !catalogError && (
        <p className="muted">No researcher algorithms have been published yet.</p>
      )}
      {algorithmCatalog.map((summary) => {
        const selectedIndex = publishedAlgorithms.findIndex((algorithm) => algorithm.publicationId === summary.id)
        const selectedSnapshot = selectedIndex >= 0 ? publishedAlgorithms[selectedIndex] : undefined
        const detail = catalogDetails[summary.id]
        const expanded = catalogExpandedId === summary.id
        return (
          <article className="builder-catalog__item" key={`${summary.id}:${summary.version}`}>
            <label className="builder-option">
              <input
                type="checkbox"
                checked={selectedIndex >= 0}
                onChange={(event) => void togglePublishedAlgorithm(summary, event.currentTarget.checked)}
              />
              <span>
                <strong>
                  {summary.name}
                  {selectedIndex >= 0 && <span className="builder-filter-order">#{algorithms.length + selectedIndex + 1}</span>}
                </strong>
                <span>{summary.description || 'No public description provided.'}</span>
              </span>
            </label>
            <div className="builder-catalog__meta">
              <span>By {summary.authorDisplayName}</span>
              <span>Contract {summary.contractVersion}</span>
              <span>Latest v{summary.version}</span>
              {selectedSnapshot && <span>Pinned v{selectedSnapshot.version}</span>}
            </div>
            <div className="builder-catalog__actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  if (expanded) setCatalogExpandedId('')
                  else void inspectPublishedAlgorithm(summary).then((loaded) => loaded && setCatalogExpandedId(summary.id))
                }}
              >
                {expanded ? 'Hide implementation' : 'Inspect code and variables'}
              </button>
              {(summary.ownedByMe || summary.isOwner) && (
                <>
                  <button type="button" className="btn" onClick={() => void prepareNewPublishedVersion(summary)}>
                    Publish new version
                  </button>
                  <button type="button" className="btn btn-danger" onClick={() => void unpublishAlgorithm(summary)}>
                    Unpublish from catalog
                  </button>
                </>
              )}
              {selectedSnapshot && selectedSnapshot.version !== summary.version && (
                <button type="button" className="btn" onClick={() => void togglePublishedAlgorithm(summary, true)}>
                  Upgrade snapshot to latest v{summary.version}
                </button>
              )}
            </div>
            {expanded && detail && (
              <div>
                <div className="builder-catalog__meta">
                  <span>Version v{detail.version}</span>
                  <span>Author {detail.authorDisplayName}</span>
                  <span>Checksum <code>{detail.checksum || 'pending'}</code></span>
                  <span>Published {detail.createdAt ? new Date(detail.createdAt).toLocaleDateString() : 'date unavailable'}</span>
                  <span>{detail.source.length.toLocaleString()} characters of Python</span>
                </div>
                <p className="muted">Adopting this arm pins exactly this version and checksum; later catalog versions never change a running study.</p>
                <pre className="builder-catalog__source"><code>{detail.source || 'Source is redacted in participant mode.'}</code></pre>
                <details className="builder-filter-reference">
                  <summary>Available candidate and context variables</summary>
                  <p>This version uses the fixed <code>candidate-context-v1</code> contract. Existing study snapshots will not change.</p>
                  <div className="builder-filter-table-wrap">
                    <table>
                      <thead><tr><th>Variable</th><th>Type / range</th><th>Meaning</th></tr></thead>
                      <tbody>
                        {[...ALGORITHM_VARIABLES, ...ALGORITHM_CONTEXT_VARIABLES].map((variable) => (
                          <tr key={variable.name}>
                            <td><code>{variable.accessor}</code></td>
                            <td>{variable.type} · {variable.range}</td>
                            <td>{variable.description}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </div>
            )}
          </article>
        )
      })}
      {publishedAlgorithms
        .filter((snapshot) => !algorithmCatalog.some((summary) => summary.id === snapshot.publicationId))
        .map((snapshot) => (
          <article className="builder-catalog__item" key={`pinned:${snapshot.publicationId}:${snapshot.version}`}>
            <label className="builder-option">
              <input
                type="checkbox"
                checked
                onChange={() => setPublishedAlgorithms((current) => current.filter((algorithm) => algorithm.publicationId !== snapshot.publicationId))}
              />
              <span>
                <strong>{snapshot.name} <span className="builder-filter-order">#{algorithms.length + publishedAlgorithms.indexOf(snapshot) + 1}</span></strong>
                <span>{snapshot.description}</span>
              </span>
            </label>
            <div className="builder-catalog__meta">
              <span>Pinned v{snapshot.version}</span>
              <span>By {snapshot.authorDisplayName}</span>
              <span>Not currently listed in catalog</span>
              <span>Checksum <code>{snapshot.checksum}</code></span>
            </div>
            <details>
              <summary>Inspect pinned Python snapshot</summary>
              <pre className="builder-catalog__source"><code>{snapshot.source}</code></pre>
            </details>
          </article>
        ))}
    </section>
  )
}
