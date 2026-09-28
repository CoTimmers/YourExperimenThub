import { NavLink, useLocation } from 'react-router-dom'
import type { ReactNode } from 'react'

interface SidebarItem {
  to: string
  label: string
  end?: boolean
  icon: ReactNode
}

const STATIC_ITEMS: SidebarItem[] = [
  {
    to: '/browse',
    label: 'Video feed',
    end: true,
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1v-9.5Z" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    to: '/subscriptions',
    label: 'Subscriptions',
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M6 4h12M4 8h16" strokeLinecap="round" />
        <rect x="3" y="11" width="18" height="9" rx="2" />
        <path d="M10.5 13.4v4.2l3.8-2.1z" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    to: '/history',
    label: 'History',
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 8.9" strokeLinecap="round" />
        <path d="M4.5 4.5v4.4h4.4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M12 8v4.5l3 2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    to: '/liked',
    label: 'Liked',
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path
          d="M7 11v9H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3Zm0 0 4-7c1.5 0 2.5 1 2.5 2.5V10H19a2 2 0 0 1 2 2.4l-1.1 5.5A2.6 2.6 0 0 1 17.3 20H7"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
]

/** Last experiment the participant opened; storage may be unavailable (private mode). */
function readStoredExperimentCode(): string {
  try {
    return localStorage.getItem('yeh.activeExperimentCode') ?? ''
  } catch {
    return ''
  }
}

/**
 * Left navigation. Collapses to an icon rail at <=1100px and hides at <=640px
 * (pure CSS — see .sidebar rules in index.css).
 */
export default function Sidebar() {
  const location = useLocation()
  const searchParams = new URLSearchParams(location.search)
  const pathExperimentCode = /^\/experiment\/([^/?#]+)/.exec(location.pathname)?.[1]
  const queryExperimentCode = searchParams.get('experiment') ?? ''
  const preservePreview = searchParams.get('preview') === '1'
  const storedExperimentCode = readStoredExperimentCode()
  const activeExperimentCode = pathExperimentCode
    ? decodeURIComponent(pathExperimentCode)
    : queryExperimentCode || storedExperimentCode
  const items = activeExperimentCode
    ? STATIC_ITEMS.map((item) =>
        item.label === 'Video feed'
          ? { ...item, to: `/experiment/${encodeURIComponent(activeExperimentCode)}${preservePreview ? '?preview=1' : ''}` }
          : item,
      )
    : STATIC_ITEMS

  return (
    <nav className="sidebar" aria-label="Primary">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          className={({ isActive }) => (isActive ? 'sidebar__link active' : 'sidebar__link')}
        >
          {item.icon}
          <span>{item.label}</span>
        </NavLink>
      ))}
    </nav>
  )
}
