import type { CursorPageBounds } from '../lib/databasePagination.ts'
import { DATABASE_PAGE_SIZES } from '../lib/databasePagination.ts'

const PAGINATION_CSS = `
.database-pagination { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 12px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text-2); font-size: 13px; }
.database-pagination__summary, .database-pagination__controls, .database-pagination__size { display: flex; align-items: center; gap: 7px; }
.database-pagination__summary { flex-wrap: wrap; }
.database-pagination__controls { flex-wrap: wrap; justify-content: flex-end; }
.database-pagination__button { min-width: 36px; min-height: 36px; padding: 0 10px; }
.database-pagination__page-status { min-width: 84px; text-align: center; }
.database-pagination select { height: 36px; padding: 0 28px 0 9px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-raised); color: var(--text); }
@media (max-width: 760px) {
  .database-pagination { align-items: stretch; }
  .database-pagination__summary, .database-pagination__controls { width: 100%; justify-content: space-between; }
  .database-pagination__edge-label { display: none; }
}
`

interface DatabasePaginationProps {
  bounds: CursorPageBounds
  loading: boolean
  onFirst: () => void
  onPrevious: () => void
  onNext: () => void
  onPageSizeChange: (pageSize: number) => void
  label: string
}

/**
 * Controls of a keyset-paged table (contract C15): the server hands out one
 * cursor per page, so navigation is first / previous / next.
 */
export default function DatabasePagination({
  bounds,
  loading,
  onFirst,
  onPrevious,
  onNext,
  onPageSizeChange,
  label,
}: DatabasePaginationProps) {
  return (
    <nav className="database-pagination" aria-label={label}>
      <style>{PAGINATION_CSS}</style>
      <div className="database-pagination__summary">
        <strong>Rows {bounds.start}–{bounds.end}</strong>
        <span>of {bounds.total}</span>
        <label className="database-pagination__size">
          <span>Rows per page</span>
          <select value={bounds.pageSize} onChange={(event) => onPageSizeChange(Number(event.target.value))}>
            {DATABASE_PAGE_SIZES.map((pageSize) => (
              <option key={pageSize} value={pageSize}>{pageSize}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="database-pagination__controls">
        <button
          type="button"
          className="btn database-pagination__button"
          disabled={loading || !bounds.hasPrevious}
          onClick={onFirst}
          aria-label="Go to first page"
        >
          « <span className="database-pagination__edge-label">First</span>
        </button>
        <button
          type="button"
          className="btn database-pagination__button"
          disabled={loading || !bounds.hasPrevious}
          onClick={onPrevious}
          aria-label="Go to previous page"
        >
          ‹ <span className="database-pagination__edge-label">Previous</span>
        </button>
        <span className="database-pagination__page-status" aria-live="polite">
          Page {bounds.page} of {bounds.pageCount}
        </span>
        <button
          type="button"
          className="btn database-pagination__button"
          disabled={loading || !bounds.hasNext}
          onClick={onNext}
          aria-label="Go to next page"
        >
          <span className="database-pagination__edge-label">Next</span> ›
        </button>
      </div>
    </nav>
  )
}
