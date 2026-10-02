import { describe, expect, it } from 'vitest'
import {
  DATABASE_PAGE_SIZE,
  currentCursor,
  cursorPageBounds,
  firstCursorPage,
  initialCursorPages,
  nextCursorPage,
  previousCursorPage,
  resizeCursorPages,
} from './databasePagination'

describe('cursor pagination of the research tables (contract C15)', () => {
  it('walks forward with the server cursors and back with the remembered ones', () => {
    let state = initialCursorPages(25)
    expect(currentCursor(state)).toBeNull()
    state = nextCursorPage(state, 'c1')
    state = nextCursorPage(state, 'c2')
    expect(state.page).toBe(2)
    expect(currentCursor(state)).toBe('c2')
    state = previousCursorPage(state)
    expect(currentCursor(state)).toBe('c1')
    // Going forward again from page 1 replaces the stale tail.
    state = nextCursorPage(state, 'c2b')
    expect(state.cursors).toEqual([null, 'c1', 'c2b'])
    expect(currentCursor(firstCursorPage(state))).toBeNull()
    expect(previousCursorPage(initialCursorPages()).page).toBe(0)
    expect(nextCursorPage(state, null)).toBe(state)
  })

  it('reports 1-based bounds from the page, its row count and the table total', () => {
    const state = nextCursorPage(initialCursorPages(25), 'c1')
    expect(cursorPageBounds(state, 25, 53, 'c2')).toEqual({
      page: 2, pageCount: 3, start: 26, end: 50, total: 53, pageSize: 25, hasPrevious: true, hasNext: true,
    })
    expect(cursorPageBounds(initialCursorPages(), 0, 0, null)).toMatchObject({ page: 1, pageCount: 1, start: 0, end: 0, hasNext: false })
  })

  it('resets to the first page on a new page size and rejects unsupported sizes', () => {
    const state = nextCursorPage(initialCursorPages(25), 'c1')
    expect(resizeCursorPages(state, 50)).toEqual({ pageSize: 50, cursors: [null], page: 0 })
    expect(initialCursorPages(7).pageSize).toBe(DATABASE_PAGE_SIZE)
  })
})
