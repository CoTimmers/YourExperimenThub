import type { ReactNode, RefObject } from 'react'
import { DATABASE_TABLE_COLUMNS } from '../lib/databaseTables.ts'
import type { DatabasePage } from '../lib/databasePagination.ts'
import type { ExperimentTableName } from '../lib/experiments.ts'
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
`

const LONG_TEXT_COLUMNS = ['metadataJson', 'metadata', 'systemPrompt', 'userPrompt', 'rawAnswer', 'parsedAnswer', 'error']

function valueLabel(value: unknown, column?: string): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const text = String(value)
  const limit = column === 'description'
    ? 180
    : LONG_TEXT_COLUMNS.includes(column ?? '')
      ? 240
      : 0
  if (limit > 0 && text.length > limit) return `${text.slice(0, limit).trimEnd()}...`
  return text
}

interface DatabaseViewerProps {
  tables: ReadonlyArray<{ id: ExperimentTableName; label: string }>
  counts: Record<ExperimentTableName, number>
  selectedTable: ExperimentTableName
  onSelectTable: (table: ExperimentTableName) => void
  tabsLabel: string
  rows: Array<Record<string, unknown>>
  pagination: DatabasePage<Record<string, unknown>>
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: number) => void
  /** Prefix of the two pagination landmarks, e.g. "videos table" → "videos table top pagination". */
  paginationLabel: string
  /** Rendered instead of the table when the selected table has no rows. */
  emptyState: ReactNode
  /** Scroll target for page changes (the section holding both paginations and the table). */
  sectionRef?: RefObject<HTMLDivElement>
}

/**
 * Table tabs plus one paginated table of an experiment database, shared by the
 * researcher dashboard (own and shared databases) and the public dataset page.
 */
export default function DatabaseViewer({
  tables,
  counts,
  selectedTable,
  onSelectTable,
  tabsLabel,
  rows,
  pagination,
  onPageChange,
  onPageSizeChange,
  paginationLabel,
  emptyState,
  sectionRef,
}: DatabaseViewerProps) {
  const columns = DATABASE_TABLE_COLUMNS[selectedTable]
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
              {counts[table.id]}
            </span>
          </button>
        ))}
      </div>
      {rows.length === 0 ? emptyState : (
        <div ref={sectionRef} className="database-viewer__section">
          <DatabasePagination
            pagination={pagination}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            label={`${paginationLabel} top pagination`}
          />
          <div className="database-viewer__table-wrap">
            <table className="database-viewer__table">
              <thead>
                <tr>
                  {columns.map((column) => <th key={column}>{column}</th>)}
                </tr>
              </thead>
              <tbody>
                {pagination.rows.map((row, index) => (
                  <tr key={pagination.start + index}>
                    {columns.map((column) => (
                      <td key={column}><code>{valueLabel(row[column], column)}</code></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <DatabasePagination
            pagination={pagination}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            label={`${paginationLabel} bottom pagination`}
          />
        </div>
      )}
    </>
  )
}
