import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../context/useAuth.ts'
import Avatar from './Avatar.tsx'
import BrandWordmark from './BrandWordmark.tsx'

function Logo() {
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
  const videoSurface =
    location.pathname === '/browse' ||
    location.pathname.startsWith('/experiment/') ||
    location.pathname.startsWith('/watch/') ||
    location.pathname.startsWith('/search') ||
    location.pathname.startsWith('/channel/') ||
    location.pathname === '/subscriptions' ||
    location.pathname === '/history' ||
    location.pathname === '/liked'
  const urlQuery = location.pathname === '/search' ? (searchParams.get('q') ?? '') : ''

  const [query, setQuery] = useState(urlQuery)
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
    const q = query.trim()
    if (q) navigate(`/search?q=${encodeURIComponent(q)}`)
  }

  async function onSignOut() {
    setMenuOpen(false)
    await logout()
    navigate('/')
  }

  return (
    <header className="navbar">
      <Logo />

      {videoSurface ? (
        <form className="navbar__search" role="search" onSubmit={onSearchSubmit}>
          <input
            className="navbar__search-input"
            type="search"
            placeholder="Search videos"
            aria-label="Search videos"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="submit" className="navbar__search-btn" aria-label="Search">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.8-3.8" strokeLinecap="round" />
            </svg>
          </button>
        </form>
      ) : (
        <div className="navbar__spacer" />
      )}

      <div className="navbar__actions">
        {!videoSurface && isResearcher ? (
          <Link to="/researcher/experiments/new" className="btn btn-primary">
            Create experiment
          </Link>
        ) : null}

        {user ? (
          <div className="menu-anchor" ref={menuRef}>
            <button
              type="button"
              className="icon-btn"
              aria-label="Account menu"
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
                {isResearcher && (
                  <Link to={`/channel/${user.handle}`} className="menu__item" role="menuitem">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <circle cx="12" cy="8" r="4" />
                      <path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" strokeLinecap="round" />
                    </svg>
                    Your channel
                  </Link>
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
                <Link to="/participant" className="menu__item" role="menuitem">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <circle cx="12" cy="8" r="4" />
                    <path d="M4 21c1.7-4 4.6-6 8-6s6.3 2 8 6" strokeLinecap="round" />
                  </svg>
                  Join experiment
                </Link>
                <button type="button" className="menu__item" role="menuitem" onClick={onSignOut}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path d="M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4" strokeLinecap="round" />
                    <path d="M14 8l4 4-4 4M18 12H9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  Sign out
                </button>
              </div>
            )}
          </div>
        ) : (
          <Link to="/login" className="btn btn-ghost">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" strokeLinecap="round" />
            </svg>
            Sign in
          </Link>
        )}
      </div>
    </header>
  )
}
