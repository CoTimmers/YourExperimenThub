import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../context/useAuth.ts'
import { languageFromSearch, participantStrings, useShellLanguage, withLanguageParam } from '../lib/i18n/participant.ts'
import { signInHref } from '../lib/safeRedirect.ts'
import { SEARCH_QUERY_LIMITS, SEARCH_TOO_SHORT_HINT, searchableQuery } from '../lib/searchQuery.ts'
import { isStudyRoute } from '../lib/studyShell.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'
import Avatar from './Avatar.tsx'
import BrandWordmark from './BrandWordmark.tsx'

/** Below the search box, over the page (the navbar keeps its height). */
const SEARCH_HINT_STYLE = {
  position: 'absolute',
  top: 'calc(100% + 4px)',
  left: 16,
  color: 'var(--text-2)',
  fontSize: 12,
  pointerEvents: 'none',
} as const

function Logo({ linked }: { linked: boolean }) {
  if (!linked) {
    return (
      <span className="navbar__logo">
        <BrandWordmark decorative />
      </span>
    )
  }
  return (
    <Link to="/" className="navbar__logo" aria-label="YourExperimentHub home">
      <BrandWordmark decorative />
    </Link>
  )
}

export default function Navbar() {
  const { user, accountProfile, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const isResearcher = accountProfile?.accountType === 'researcher'
  // Upload only where the server accepts uploads (GET /capabilities); "Your
  // videos" (Studio) always, so stored videos can be made private or deleted.
  const uploadsEnabled = usePlatformCapabilities().capabilities?.videoUploads === true
  // Inside a study: no search, no platform links (the study language labels what remains).
  const studyMode = isStudyRoute(location.pathname, location.search)
  const shellLanguage = useShellLanguage()
  const studyStrings = shellLanguage ? participantStrings(shellLanguage) : null
  const videoSurface =
    !studyMode && (location.pathname === '/browse' ||
    location.pathname.startsWith('/experiment/') ||
    location.pathname.startsWith('/watch/') ||
    location.pathname.startsWith('/search') ||
    location.pathname.startsWith('/channel/') ||
    location.pathname === '/subscriptions' ||
    location.pathname === '/history' ||
    location.pathname === '/liked')
  const urlQuery = location.pathname === '/search' ? (searchParams.get('q') ?? '') : ''

  const [query, setQuery] = useState(urlQuery)
  /** Shown after a submit with fewer than three characters, cleared by typing. */
  const [searchHint, setSearchHint] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)

  // Keep the box in sync when the URL query changes (back/forward, chip links).
  useEffect(() => {
    if (location.pathname === '/search') setQuery(urlQuery)
  }, [location.pathname, urlQuery])

  // Close the avatar menu on outside click, on Escape (focus back on the trigger) and on navigation.
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setMenuOpen(false)
      menuRef.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  useEffect(() => {
    setMenuOpen(false)
  }, [location])

  function onSearchSubmit(e: FormEvent) {
    e.preventDefault()
    const q = searchableQuery(query)
    if (!q) {
      // Too short to search (the server refuses it): say so instead of navigating.
      setSearchHint(query.trim() ? SEARCH_TOO_SHORT_HINT : null)
      return
    }
    setSearchHint(null)
    navigate(`/search?q=${encodeURIComponent(q)}`)
  }

  async function onSignOut() {
    setMenuOpen(false)
    if (await logout()) navigate('/')
  }

  return (
    <header className="navbar">
      <Logo linked={!studyMode} />

      {videoSurface ? (
        <form className="navbar__search" role="search" onSubmit={onSearchSubmit} style={{ position: 'relative' }}>
          <input
            className="navbar__search-input"
            type="search"
            placeholder="Search videos"
            aria-label="Search videos"
            value={query}
            maxLength={SEARCH_QUERY_LIMITS.maxLength}
            aria-describedby="navbar-search-hint"
            aria-invalid={searchHint ? true : undefined}
            onChange={(e) => {
              setQuery(e.target.value)
              setSearchHint(null)
            }}
          />
          <button type="submit" className="navbar__search-btn" aria-label="Search">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.8-3.8" strokeLinecap="round" />
            </svg>
          </button>
          <span id="navbar-search-hint" role="status" aria-live="polite" style={SEARCH_HINT_STYLE}>
            {searchHint}
          </span>
        </form>
      ) : (
        <div className="navbar__spacer" />
      )}

      <div className="navbar__actions">
        {!videoSurface && isResearcher ? (
          <Link to="/researcher/experiments/new" className="btn btn-primary navbar__create">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <path d="M12 5v14M5 12h14" strokeLinecap="round" />
            </svg>
            {/* Visually hidden on a phone (the icon remains); always the link's accessible name. */}
            <span className="navbar__create-label">Create experiment</span>
          </Link>
        ) : null}

        {user ? (
          <div className="menu-anchor" ref={menuRef}>
            <button
              type="button"
              className="icon-btn"
              aria-label={studyStrings?.shell.accountMenu ?? 'Account menu'}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <Avatar name={user.displayName} color={user.avatarColor} size={32} />
            </button>
            {menuOpen && (
              <div className="menu" role="menu">
                <div className="menu__header">
                  <Avatar name={user.displayName} color={user.avatarColor} size={40} />
                  <div>
                    <div>{user.displayName}</div>
                    <div className="muted">@{user.handle}</div>
                  </div>
                </div>
                {isResearcher && !studyMode && (
                  <Link to={`/channel/${user.handle}`} className="menu__item" role="menuitem">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <circle cx="12" cy="8" r="4" />
                      <path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" strokeLinecap="round" />
                    </svg>
                    Your channel
                  </Link>
                )}
                {isResearcher && !studyMode && (
                  <>
                    {uploadsEnabled && (
                      <Link to="/upload" className="menu__item" role="menuitem">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                          <path d="M12 16V4M7 9l5-5 5 5" strokeLinecap="round" strokeLinejoin="round" />
                          <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" strokeLinecap="round" />
                        </svg>
                        Upload video
                      </Link>
                    )}
                    <Link to="/studio" className="menu__item" role="menuitem">
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <rect x="3" y="5" width="18" height="14" rx="2" />
                        <path d="M10 9.5v5l4.5-2.5L10 9.5Z" fill="currentColor" stroke="none" />
                      </svg>
                      Your videos
                    </Link>
                  </>
                )}
                {isResearcher && (
                  <Link to="/researcher" className="menu__item" role="menuitem">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <path d="M9 3h6M10 3v5.5L5.2 18a2 2 0 0 0 1.8 3h10a2 2 0 0 0 1.8-3L14 8.5V3" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M8 15h8" strokeLinecap="round" />
                    </svg>
                    Researcher dashboard
                  </Link>
                )}
                {!studyMode && (
                  <Link to="/participant" className="menu__item" role="menuitem">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <circle cx="12" cy="8" r="4" />
                      <path d="M4 21c1.7-4 4.6-6 8-6s6.3 2 8 6" strokeLinecap="round" />
                    </svg>
                    Join experiment
                  </Link>
                )}
                {user.isAdmin && !studyMode && (
                  <Link to="/admin" className="menu__item" role="menuitem">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <path d="M4 7h16M4 12h16M4 17h10" strokeLinecap="round" />
                      <circle cx="18" cy="17" r="2.2" />
                    </svg>
                    Administration
                  </Link>
                )}
                <Link to={withLanguageParam('/account', shellLanguage)} className="menu__item" role="menuitem">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6l-7-3Z" strokeLinejoin="round" />
                    <path d="m9 12 2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  {studyStrings?.shell.accountSettings ?? 'Account and privacy'}
                </Link>
                <button type="button" className="menu__item" role="menuitem" onClick={onSignOut}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path d="M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4" strokeLinecap="round" />
                    <path d="M14 8l4 4-4 4M18 12H9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  {studyStrings?.shell.signOut ?? 'Sign out'}
                </button>
              </div>
            )}
          </div>
        ) : (
          <Link to={signInHref(location, shellLanguage ?? languageFromSearch(location.search))} className="btn btn-ghost">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" strokeLinecap="round" />
            </svg>
            {studyStrings?.auth.signIn ?? 'Sign in'}
          </Link>
        )}
      </div>
    </header>
  )
}
