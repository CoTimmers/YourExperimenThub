/**
 * Study mode of the app shell: while a participant (or the owner's preview) is
 * inside a study — `/experiment/:code`, or a watch page opened with
 * `?experiment=` — the platform chrome that could contaminate the experiment
 * is hidden: the sidebar (feeds, subscriptions, history, liked), the navbar
 * search and the account menu's platform links. The page itself hides the
 * comments, reactions, subscriptions and channel links.
 */
export function isStudyRoute(pathname: string, search: string): boolean {
  if (pathname.startsWith('/experiment/')) return true
  return pathname.startsWith('/watch/') && new URLSearchParams(search).has('experiment')
}
