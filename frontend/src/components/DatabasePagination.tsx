import { useEffect, useId, useState, type FormEvent } from 'react'
import { DATABASE_PAGE_SIZES, type DatabasePage } from '../lib/databasePagination.ts'

const PAGINATION_CSS = `
.database-pagination { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 12px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text-2); font-size: 13px; }
.database-pagination__summary, .database-pagination__controls, .database-pagination__pages, .database-pagination__jump, .database-pagination__size { display: flex; align-items: center; gap: 7px; }
.database-pagination__summary { flex-wrap: wrap; }
.database-pagination__controls { flex-wrap: wrap; justify-content: flex-end; }
.database-pagination__button { min-width: 36px; min-height: 36px; padding: 0 10px; }
.database-pagination__button.current { border-color: var(--text); background: var(--text); color: var(--bg); }
.database-pagination__ellipsis { min-width: 20px; text-align: center; }
.database-pagination__page-status { min-width: 84px; text-align: center; }
.database-pagination select, .database-pagination input { height: 36px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-raised); color: var(--text); }
.database-pagination select { padding: 0 28px 0 9px; }
.database-pagination input { width: 64px; padding: 0 8px; }
.database-pagination__jump .btn { min-height: 36px; }
@media (max-width: 760px) {
  .database-pagination { align-items: stretch; }
  .database-pagination__summary, .database-pagination__controls { width: 100%; justify-content: space-between; }
  .database-pagination__pages { order: 3; width: 100%; justify-content: center; }
  .database-pagination__edge-label { display: none; }
}
`

interface DatabasePaginationProps {
  pagination: DatabasePage<unknown>
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: number) => void
  label: string
}

type PageLink = number | 'start-ellipsis' | 'end-ellipsis'

function visiblePageLinks(page: number, pageCount: number): PageLink[] {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, index) => index + 1)
  if (page <= 4) return [1, 2, 3, 4, 5, 'end-ellipsis', pageCount]
  if (page >= pageCount - 3) {
    return [1, 'start-ellipsis', pageCount - 4, pageCount - 3, pageCount - 2, pageCount - 1, pageCount]
  }
  return [1, 'start-ellipsis', page - 1, page, page + 1, 'end-ellipsis', pageCount]
}

export default function DatabasePagination({
  pagination,
  onPageChange,
  onPageSizeChange,
  label,
}: DatabasePaginationProps) {
  const inputId = useId()
  const [pageInput, setPageInput] = useState(String(pagination.page))

  useEffect(() => {
    setPageInput(String(pagination.page))
  }, [pagination.page])

  function goToInputPage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const requestedPage = Number.parseInt(pageInput, 10)
    if (!Number.isFinite(requestedPage)) {
      setPageInput(String(pagination.page))
      return
    }
    const page = Math.min(pagination.pageCount, Math.max(1, requestedPage))
    setPageInput(String(page))
    onPageChange(page)
  }

  const pageLinks = visiblePageLinks(pagination.page, pagination.pageCount)

  return (
    <nav className="database-pagination" aria-label={label}>
      <style>{PAGINATION_CSS}</style>
      <div className="database-pagination__summary">
        <strong>Rows {pagination.start}–{pagination.end}</strong>
        <span>of {pagination.totalRows}</span>
        <label className="database-pagination__size">
          <span>Rows per page</span>
          <select
            value={pagination.pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
          >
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
          disabled={pagination.page <= 1}
          onClick={() => onPageChange(1)}
          aria-label="Go to first page"
        >
          « <span className="database-pagination__edge-label">First</span>
        </button>
        <button
          type="button"
          className="btn database-pagination__button"
          disabled={pagination.page <= 1}
          onClick={() => onPageChange(pagination.page - 1)}
          aria-label="Go to previous page"
        >
          ‹ <span className="database-pagination__edge-label">Previous</span>
        </button>
        <div className="database-pagination__pages" aria-label="Choose a page">
          {pageLinks.map((item) => typeof item === 'number' ? (
            <button
              key={item}
              type="button"
              className={`btn database-pagination__button${item === pagination.page ? ' current' : ''}`}
              aria-current={item === pagination.page ? 'page' : undefined}
              aria-label={`Go to page ${item}`}
              onClick={() => onPageChange(item)}
            >
              {item}
            </button>
          ) : (
            <span key={item} className="database-pagination__ellipsis" aria-hidden="true">…</span>
          ))}
        </div>
        <button
          type="button"
          className="btn database-pagination__button"
          disabled={pagination.page >= pagination.pageCount}
          onClick={() => onPageChange(pagination.page + 1)}
          aria-label="Go to next page"
        >
          <span className="database-pagination__edge-label">Next</span> ›
        </button>
        <button
          type="button"
          className="btn database-pagination__button"
          disabled={pagination.page >= pagination.pageCount}
          onClick={() => onPageChange(pagination.pageCount)}
          aria-label="Go to last page"
        >
          <span className="database-pagination__edge-label">Last</span> »
        </button>
        <span className="database-pagination__page-status" aria-live="polite">
          Page {pagination.page} of {pagination.pageCount}
        </span>
        <form className="database-pagination__jump" onSubmit={goToInputPage}>
          <label htmlFor={inputId}>Go to</label>
          <input
            id={inputId}
            type="number"
            min={1}
            max={pagination.pageCount}
            inputMode="numeric"
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value)}
            aria-label={`Page number, 1 to ${pagination.pageCount}`}
          />
          <button type="submit" className="btn">Go</button>
        </form>
      </div>
    </nav>
  )
}
