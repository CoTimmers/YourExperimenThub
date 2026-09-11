export const DATABASE_PAGE_SIZE = 25
export const DATABASE_PAGE_SIZES = [10, 25, 50, 100] as const

export interface DatabasePage<T> {
  rows: T[]
  page: number
  pageCount: number
  start: number
  end: number
  totalRows: number
  pageSize: number
}

export function paginateDatabaseRows<T>(
  rows: T[],
  requestedPage: number,
  requestedPageSize = DATABASE_PAGE_SIZE,
): DatabasePage<T> {
  const pageSize = DATABASE_PAGE_SIZES.includes(requestedPageSize as (typeof DATABASE_PAGE_SIZES)[number])
    ? requestedPageSize
    : DATABASE_PAGE_SIZE
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const page = Math.min(pageCount, Math.max(1, requestedPage))
  const startIndex = (page - 1) * pageSize
  const pageRows = rows.slice(startIndex, startIndex + pageSize)
  return {
    rows: pageRows,
    page,
    pageCount,
    start: rows.length === 0 ? 0 : startIndex + 1,
    end: startIndex + pageRows.length,
    totalRows: rows.length,
    pageSize,
  }
}
