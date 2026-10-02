/*
 * Redirect targets after sign-in / registration (`location.state.from`,
 * `?from=`). Only same-origin local paths are followed: anything a browser or
 * the router could resolve to another origin — `//host`, `/\host` (a
 * backslash counts as a slash in URL parsing), a scheme, tabs or newlines that
 * the URL parser strips (`/\t/host` becomes `//host`), or the percent-encoded
 * forms of any of these — is refused. React Router falls back to a full-page
 * `location.assign()` when `history.pushState` refuses a cross-origin URL, so
 * an unchecked target is an open redirect, not just a failed navigation.
 */

/** Longer targets are refused (a real in-app path with its query stays far below). */
export const MAX_REDIRECT_PATH_LENGTH = 2_048

const LOCAL_ORIGIN = 'http://local.invalid'
/** How many percent-decoding rounds are inspected (`%252F` → `%2F` → `/`). */
const DECODE_ROUNDS = 3

/**
 * Characters no redirect target may contain: C0 controls (the URL parser
 * strips tabs and newlines anywhere, so `/\t/host` becomes `//host`), DEL, C1
 * controls, the backslash (a slash for http(s): `/\host` is `//host`), Unicode
 * line separators and the BOM. The raw target may not contain a space either
 * (a real in-app path is percent-encoded); its decoded forms may (`q=a%20b`).
 */
function hasUnsafeCharacters(value: string, allowSpace: boolean): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 0x20 && allowSpace) continue
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) return true
    if (code === 0x5c) return true
    if (code === 0x2028 || code === 0x2029 || code === 0xfeff) return true
  }
  return false
}

/** The structural checks one form (raw, or percent-decoded) of the target must pass. */
function isPlainLocalForm(value: string, decoded: boolean): boolean {
  if (!value.startsWith('/')) return false
  // `//host` is protocol-relative; `/\host` is refused with the backslash.
  if (value.startsWith('//')) return false
  return !hasUnsafeCharacters(value, decoded)
}

/**
 * True only for a same-origin local path: one leading `/` (not `//`, not
 * `/\`), no scheme, no backslash, no control character or whitespace, at most
 * {@link MAX_REDIRECT_PATH_LENGTH} characters — and the same holds for its
 * percent-decoded forms. Resolving it against an origin must keep that origin.
 */
export function isLocalPath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > MAX_REDIRECT_PATH_LENGTH) return false
  let form = value
  let settled = false
  for (let round = 0; round <= DECODE_ROUNDS; round += 1) {
    if (!isPlainLocalForm(form, round > 0)) return false
    let decoded: string
    try {
      decoded = decodeURIComponent(form)
    } catch {
      // Malformed percent-encoding: never guess what a browser would do with it.
      return false
    }
    if (decoded === form) {
      settled = true
      break
    }
    form = decoded
  }
  // Still decoding after every round: an encoding this deep is not a real app path.
  if (!settled) return false
  try {
    const resolved = new URL(value, LOCAL_ORIGIN)
    return resolved.origin === LOCAL_ORIGIN
  } catch {
    return false
  }
}

/**
 * The target to go to after signing in: `state.from`, else the `?from=` query
 * parameter, else `fallback` — each candidate only when {@link isLocalPath}.
 */
export function redirectTarget(
  state: unknown,
  search: string,
  fallback = '/',
): string {
  const fromState = state && typeof state === 'object' ? (state as { from?: unknown }).from : undefined
  if (isLocalPath(fromState)) return fromState
  const fromQuery = new URLSearchParams(search).get('from')
  if (isLocalPath(fromQuery)) return fromQuery
  return fallback
}

const ACCOUNT_ROLES = ['participant', 'researcher'] as const

/**
 * The navbar's "Sign in" link. On the sign-in and registration pages it keeps
 * where the visitor was headed (`from`, from the query or the router state),
 * the chosen `role` and the study language (`lang`); elsewhere it returns to
 * the current page after signing in. Every carried value is sanitized:
 * `from` only when {@link isLocalPath}, `role` only a known role, `lang` is
 * the caller's already-validated study language (omitted for English).
 */
export function signInHref(
  location: { pathname: string; search: string; state?: unknown },
  language: string | null,
): string {
  const params = new URLSearchParams()
  const onAuthPage = location.pathname === '/login' || location.pathname === '/register'
  if (onAuthPage) {
    const from = redirectTarget(location.state, location.search, '')
    if (from && from !== '/') params.set('from', from)
    const role = new URLSearchParams(location.search).get('role')
      ?? (location.state && typeof location.state === 'object' ? (location.state as { role?: unknown }).role : null)
    if ((ACCOUNT_ROLES as readonly unknown[]).includes(role)) params.set('role', role as string)
  } else {
    const here = `${location.pathname}${location.search}`
    if (location.pathname !== '/' && isLocalPath(here)) params.set('from', here)
  }
  if (language && language !== 'en') params.set('lang', language)
  const query = params.toString()
  return query ? `/login?${query}` : '/login'
}
