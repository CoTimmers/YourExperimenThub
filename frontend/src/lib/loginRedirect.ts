import { languageFromSearch, withLanguageParam } from './i18n/participant.ts'

/**
 * The sign-in URL for a page that needs an account: `from` brings the user
 * back to that page afterwards (the login page accepts only local paths), the
 * account type preselects the right role, and a study language in the page's
 * URL (`?lang=`, e.g. an invitation link) keeps the sign-in page in that language.
 */
export function loginPathFor(location: { pathname: string; search: string }, role?: 'researcher' | 'participant'): string {
  const params = new URLSearchParams()
  if (role) params.set('role', role)
  params.set('from', location.pathname + location.search)
  return withLanguageParam(`/login?${params.toString()}`, languageFromSearch(location.search))
}
