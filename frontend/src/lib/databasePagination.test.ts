import { describe, expect, it } from 'vitest'
import { DATABASE_PAGE_SIZE, paginateDatabaseRows } from './databasePagination'

describe('paginateDatabaseRows', () => {
  const rows = Array.from({ length: 53 }, (_, index) => index + 1)

  it('slices the requested page and reports 1-based bounds', () => {
    const page = paginateDatabaseRows(rows, 2, 25)
    expect(page.rows).toEqual(rows.slice(25, 50))
    expect(page).toMatchObject({ page: 2, pageCount: 3, start: 26, end: 50, totalRows: 53, pageSize: 25 })
  })

  it('clamps out-of-range pages and falls back to the default page size', () => {
    expect(paginateDatabaseRows(rows, 99, 25).page).toBe(3)
    expect(paginateDatabaseRows(rows, 0, 25).page).toBe(1)
    expect(paginateDatabaseRows(rows, 1, 7).pageSize).toBe(DATABASE_PAGE_SIZE)
  })

  it('handles an empty table without a phantom row range', () => {
    expect(paginateDatabaseRows([], 1)).toMatchObject({ rows: [], page: 1, pageCount: 1, start: 0, end: 0, totalRows: 0 })
  })
})
