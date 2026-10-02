import { TABLE_PAGE_LIMIT } from './experimentContract.ts'

/*
 * Keyset pagination of the research tables endpoints (contract C15): a page
 * is requested with the opaque `nextCursor` of the previous one, so the viewer
 * keeps the cursor of every page it visited (to go back) and moves one page at
 * a time. Pure state helpers; the viewer component does the I/O.
 */

export const DATABASE_PAGE_SIZE = 25
export const DATABASE_PAGE_SIZES = [10, 25, 50, 100] as const

export interface CursorPageState {
  pageSize: number
  /** `cursors[i]` requests page i; page 0 has no cursor. */
  cursors: Array<string | null>
  /** Zero-based index of the current page. */
  page: number
}

export function normalizePageSize(pageSize: number): number {
  return (DATABASE_PAGE_SIZES as readonly number[]).includes(pageSize) && pageSize <= TABLE_PAGE_LIMIT.max
    ? pageSize
    : DATABASE_PAGE_SIZE
}

export function initialCursorPages(pageSize: number = DATABASE_PAGE_SIZE): CursorPageState {
  return { pageSize: normalizePageSize(pageSize), cursors: [null], page: 0 }
}

/** The cursor that requests the current page. */
export function currentCursor(state: CursorPageState): string | null {
  return state.cursors[state.page] ?? null
}

/** Moves to the page after the current one, remembering its cursor. No-op without a cursor. */
export function nextCursorPage(state: CursorPageState, nextCursor: string | null): CursorPageState {
  if (!nextCursor) return state
  const cursors = state.cursors.slice(0, state.page + 1)
  cursors.push(nextCursor)
  return { ...state, cursors, page: state.page + 1 }
}

export function previousCursorPage(state: CursorPageState): CursorPageState {
  return state.page > 0 ? { ...state, page: state.page - 1 } : state
}

export function firstCursorPage(state: CursorPageState): CursorPageState {
  return { ...state, page: 0 }
}

/** A new page size invalidates every cursor: back to the first page. */
export function resizeCursorPages(state: CursorPageState, pageSize: number): CursorPageState {
  return initialCursorPages(pageSize || state.pageSize)
}

export interface CursorPageBounds {
  /** One-based page number. */
  page: number
  pageCount: number
  /** One-based index of the first row shown (0 when the page is empty). */
  start: number
  end: number
  total: number
  pageSize: number
  hasPrevious: boolean
  hasNext: boolean
}

export function cursorPageBounds(state: CursorPageState, rowCount: number, total: number, nextCursor: string | null): CursorPageBounds {
  const safeTotal = Math.max(0, Math.trunc(total) || 0)
  const first = state.page * state.pageSize
  return {
    page: state.page + 1,
    pageCount: Math.max(1, Math.ceil(safeTotal / state.pageSize), state.page + 1),
    start: rowCount === 0 ? 0 : first + 1,
    end: first + rowCount,
    total: safeTotal,
    pageSize: state.pageSize,
    hasPrevious: state.page > 0,
    hasNext: Boolean(nextCursor),
  }
}
