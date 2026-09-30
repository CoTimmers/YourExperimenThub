import { Suspense } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { isStudyRoute } from '../lib/studyShell.ts'
import Navbar from './Navbar.tsx'
import Sidebar from './Sidebar.tsx'
import Spinner from './Spinner.tsx'

/**
 * App shell: sticky navbar, sidebar, and the routed page in <main>. Inside a
 * study (participants and the owner preview) the sidebar is not shown; the
 * owner preview's banner is the study page's own preview bar.
 */
export default function Layout() {
  const location = useLocation()
  const studyMode = isStudyRoute(location.pathname, location.search)
  const videoSurface =
    !studyMode && (location.pathname === '/browse' ||
    location.pathname.startsWith('/experiment/') ||
    location.pathname.startsWith('/watch/') ||
    location.pathname.startsWith('/search') ||
    location.pathname.startsWith('/channel/') ||
    location.pathname === '/subscriptions' ||
    location.pathname === '/history' ||
    location.pathname === '/liked')

  return (
    <div className="app-shell">
      <Navbar />
      <div className="app-body">
        {videoSurface && <Sidebar />}
        <main className={videoSurface ? 'app-main' : 'app-main app-main--wide'}>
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
