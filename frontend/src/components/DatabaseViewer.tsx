import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError } from '../api/client.ts'
import type { TablePage } from '../api/types.ts'
import {
  DATABASE_PAGE_SIZE,
  currentCursor,
  cursorPageBounds,
  firstCursorPage,
  initialCursorPages,
  nextCursorPage,
  previousCursorPage,
  resizeCursorPages,
  type CursorPageState,
} from '../lib/databasePagination.ts'
import { DATABASE_TABLE_COLUMNS, scrollDatabaseTableIntoView } from '../lib/databaseTables.ts'
import type { ResearchTableName } from '../lib/experimentContract.ts'
import type { ExperimentVideoRow } from '../lib/experiments.ts'
import { mergeEnrichedVideos } from '../lib/experiments.ts'
import DatabasePagination from './DatabasePagination.tsx'

const VIEWER_CSS = `
.database-viewer__tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; }
.database-viewer__tab { display: inline-flex; align-items: center; gap: 7px; }
.database-viewer__tab.active { background: var(--text); color: var(--bg); }
.database-viewer__tab-count { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; height: 20px; padding: 0 6px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 11px; }
.database-viewer__tab.active .database-viewer__tab-count { background: color-mix(in srgb, var(--bg) 18%, transparent); color: inherit; }
.database-viewer__table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; }
.database-viewer__table { width: max-content; min-width: 1500px; border-collapse: collapse; background: var(--bg-input); }
.database-viewer__table th, .database-viewer__table td { min-width: 180px; max-width: 360px; padding: 10px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
.database-viewer__table th { color: var(--text-2); font-size: 12px; font-weight: 500; background: var(--chip); }
.database-viewer__table tr:last-child td { border-bottom: none; }
.database-viewer__table code { display: block; color: var(--text-2); overflow-wrap: anywhere; white-space: pre-wrap; }
.database-viewer__section > .database-pagination:first-child { margin: 0 0 12px; }
.database-viewer__json { max-height: 420px; overflow: auto; margin-top: 12px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
`

const LONG_TEXT_COLUMNS = ['metadataJson', 'metadata', 'systemPrompt', 'userPrompt', 'rawAnswer', 'parsedAnswer', 'error', 'warnings']

function valueLabel(value: unknown, column?: string): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  const limit = column === 'description'
    ? 180
    : LONG_TEXT_COLUMNS.includes(column ?? '')
      ? 240
      : 0
  if (limit > 0 && text.length > limit) return `${text.slice(0, limit).trimEnd()}...`
  return text
}

export type TablePageLoader = (
  table: ResearchTableName,
  params: { cursor: string | null; limit: number },
  signal: AbortSignal,
) => Promise<TablePage<Record<string, unknown>>>

interface DatabaseViewerProps<T extends ResearchTableName> {
  tables: ReadonlyArray<{ id: T; label: string }>
  /** Row counts per table (from the study summary); the open table shows the server `total`. */
  counts: Partial<Record<ResearchTableName, number>>
  selectedTable: T
  onSelectTable: (table: T) => void
  /** Reads one keyset page (`GET …/tables/:table`); keep it referentially stable. */
  loadPage: TablePageLoader
  /** Changing it reloads the open table from its first page. */
  reloadKey?: string | number
  tabsLabel: string
  /** Prefix of the two pagination landmarks, e.g. "videos table" → "videos table top pagination". */
  paginationLabel: string
  /** Rendered instead of the table when the selected table has no rows. */
  emptyState: ReactNode
  /** Enriched video rows to show in place of the loaded ones (contract C5). */
  updatedVideos?: readonly ExperimentVideoRow[]
  /** Shows the loaded page as JSON below the table. */
  showRawJson?: boolean
}

/**
 * Table tabs plus one server-paged table of a study (contract C15): rows are
 * read page by page from the tables endpoint, never loaded whole. Shared by the
 * researcher dashboard (own and shared datasets) and the public dataset page.
 */
export default function DatabaseViewer<T extends ResearchTableName>({
  tables,
  counts,
  selectedTable,
  onSelectTable,
  loadPage,
  reloadKey = '',
  tabsLabel,
  paginationLabel,
  emptyState,
  updatedVideos,
  showRawJson = false,
}: DatabaseViewerProps<T>) {
  const sectionRef = useRef<HTMLDivElement | null>(null)
  const resetKey = `${selectedTable}\u0000${String(reloadKey)}`
  const [paging, setPaging] = useState<CursorPageState & { key: string }>(() => ({ key: resetKey, ...initialCursorPages(DATABASE_PAGE_SIZE) }))
  const effective: CursorPageState = paging.key === resetKey ? paging : initialCursorPages(paging.pageSize)
  const cursor = currentCursor(effective)
  const requestKey = `${resetKey}\u0000${effective.page}\u0000${effective.pageSize}\u0000${cursor ?? ''}`
  const [result, setResult] = useState<{ key: string; page: TablePage<Record<string, unknown>> | null; error: string | null }>({
    key: '',
    page: null,
    error: null,
  })

  useEffect(() => {
    const controller = new AbortController()
    loadPage(selectedTable, { cursor, limit: effective.pageSize }, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, page, error: null })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || (error instanceof ApiError && error.code === 'ABORTED')) return
        setResult({ key: requestKey, page: null, error: error instanceof Error ? error.message : 'Could not load this table.' })
      })
    return () => controller.abort()
    // `requestKey` covers the table, the page, its size, its cursor and the reload key.
  }, [cursor, effective.pageSize, loadPage, requestKey, selectedTable])

  const current = result.key === requestKey ? result : null
  const loading = current === null
  const rawRows = useMemo(() => (Array.isArray(current?.page?.items) ? current.page.items : []), [current])
  const rows = useMemo(
    () => (selectedTable === 'videos' && updatedVideos?.length
      ? mergeEnrichedVideos(rawRows as unknown as ExperimentVideoRow[], updatedVideos) as unknown as Array<Record<string, unknown>>
      : rawRows),
    [rawRows, selectedTable, updatedVideos],
  )
  const total = current?.page ? Number(current.page.total) || 0 : counts[selectedTable] ?? 0
  const nextCursor = current?.page && typeof current.page.nextCursor === 'string' && current.page.nextCursor ? current.page.nextCursor : null
  const bounds = cursorPageBounds(effective, rows.length, total, nextCursor)
  const columns = DATABASE_TABLE_COLUMNS[selectedTable]

  function move(next: CursorPageState) {
    setPaging({ key: resetKey, ...next })
    scrollDatabaseTableIntoView(sectionRef.current)
  }

  const pagination = (position: 'top' | 'bottom') => (
    <DatabasePagination
      bounds={bounds}
      loading={loading}
      onFirst={() => move(firstCursorPage(effective))}
      onPrevious={() => move(previousCursorPage(effective))}
      onNext={() => move(nextCursorPage(effective, nextCursor))}
      onPageSizeChange={(pageSize) => move(resizeCursorPages(effective, pageSize))}
      label={`${paginationLabel} ${position} pagination`}
    />
  )

  return (
    <>
      <style>{VIEWER_CSS}</style>
      <div className="database-viewer__tabs" role="tablist" aria-label={tabsLabel}>
        {tables.map((table) => (
          <button
            key={table.id}
            type="button"
            role="tab"
            aria-selected={selectedTable === table.id}
            className={selectedTable === table.id ? 'btn database-viewer__tab active' : 'btn database-viewer__tab'}
            onClick={() => onSelectTable(table.id)}
          >
            {table.label}
            <span className="database-viewer__tab-count">
              {selectedTable === table.id && current?.page ? total : counts[table.id] ?? '…'}
            </span>
          </button>
        ))}
      </div>
      {current?.error ? (
        <div className="form-error" role="alert">{current.error}</div>
      ) : loading && rows.length === 0 ? (
        <div className="dash-db-empty" role="status">Loading rows…</div>
      ) : rows.length === 0 && !bounds.hasPrevious ? emptyState : (
        <div ref={sectionRef} className="database-viewer__section">
          {pagination('top')}
          <div className="database-viewer__table-wrap">
            <table className="database-viewer__table">
              <thead>
                <tr>
                  {columns.map((column) => <th key={column}>{column}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={bounds.start + index}>
                    {columns.map((column) => (
                      <td key={column}><code>{valueLabel(row[column], column)}</code></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pagination('bottom')}
          {showRawJson && <pre className="database-viewer__json">{JSON.stringify(rows, null, 2)}</pre>}
        </div>
      )}
    </>
  )
}
