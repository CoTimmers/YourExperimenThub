import { ApiError } from '../api/client.ts'

/**
 * Video search terms (`GET /videos/search?q=`, API-CONTRACT.md): at most 100
 * characters after trimming, with at least one word of 3 or more letters or
 * digits — the trigram indexes need three characters, so shorter terms
 * (`"ab"`, `"a b"`, `"a-b"`, `"!!!"`) would need a full scan and the server
 * refuses them (`400 SEARCH_TERMS_TOO_SHORT`). The client never sends them.
 */
export const SEARCH_QUERY_LIMITS = { minLength: 3, maxLength: 100 } as const

/** One word of at least `minLength` letters or digits (the server's rule). */
const SEARCHABLE_WORD = /[\p{L}\p{N}]{3,}/u

/** Error code of a search the server refused as too short. */
export const SEARCH_TERMS_TOO_SHORT = 'SEARCH_TERMS_TOO_SHORT'

/** Wait this long after the last query change before searching (typing, back/forward bursts). */
export const SEARCH_DEBOUNCE_MS = 280

export const SEARCH_TOO_SHORT_HINT = `Type at least one word of ${SEARCH_QUERY_LIMITS.minLength} or more letters or digits to search.`
export const SEARCH_TIMEOUT_MESSAGE = 'Search took too long. Try a more specific search (more or longer words).'

/** The trimmed terms, or null when they are too short to be searched. */
export function searchableQuery(raw: string): string | null {
  const trimmed = raw.trim().slice(0, SEARCH_QUERY_LIMITS.maxLength)
  if (!SEARCHABLE_WORD.test(trimmed)) return null
  return trimmed
}

/** A search failure in plain words (the server's own wording only for input errors). */
export function searchErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 503 && err.code === 'SEARCH_TIMEOUT') return SEARCH_TIMEOUT_MESSAGE
    if (err.code === SEARCH_TERMS_TOO_SHORT) return SEARCH_TOO_SHORT_HINT
    if (err.status === 429) return 'Too many searches in a short time. Wait a moment and try again.'
    if (err.status === 0) return 'Could not reach the server. Check your connection and try again.'
    if (err.status === 400) return err.message
    return 'The search failed. Please try again.'
  }
  return 'Could not reach the server. Check your connection and try again.'
}
