import { Suspense } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext.tsx'
import { isResearchPreviewMode } from '../lib/researchPreview.ts'
import Navbar from './Navbar.tsx'
import Sidebar from './Sidebar.tsx'
import Spinner from './Spinner.tsx'

/** App shell: sticky navbar, sidebar, and the routed page in <main>. */
export default function Layout() {
  const location = useLocation()
  const { accountProfile } = useAuth()
  const researchPreview = isResearchPreviewMode(location.search, accountProfile?.accountType)
  const videoSurface =
    location.pathname === '/browse' ||
    location.pathname.startsWith('/experiment/') ||
    location.pathname.startsWith('/watch/') ||
    location.pathname.startsWith('/search') ||
    location.pathname.startsWith('/channel/') ||
    location.pathname === '/subscriptions' ||
    location.pathname === '/history' ||
    location.pathname === '/liked'

  return (
    <div className="app-shell">
      <Navbar />
      <div className="app-body">
        {videoSurface && <Sidebar />}
        <main className={videoSurface ? 'app-main' : 'app-main app-main--wide'}>
          {researchPreview && (
            <div className="research-preview-banner" role="status">
              Researcher preview — read-only. Nothing in this preview is written to the database.
            </div>
          )}
          <Suspense
            fallback={
              <div className="page-fallback">
                <Spinner size={40} />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  )
}
