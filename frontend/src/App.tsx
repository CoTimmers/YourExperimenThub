import { lazy, useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import Layout from './components/Layout.tsx'
import EmptyState from './components/EmptyState.tsx'
import Spinner from './components/Spinner.tsx'
import { useAuth } from './context/useAuth.ts'
import { extractInvitationToken, storePendingInvitationToken } from './lib/invitations.ts'

// Page components are provided by page agents; each default-exports its component.
const HomePage = lazy(() => import('./pages/HomePage.tsx'))
const ExperimentPage = lazy(() => import('./pages/ExperimentPage.tsx'))
const RoleLandingPage = lazy(() => import('./pages/RoleLandingPage.tsx'))
const ResearcherDashboardPage = lazy(() => import('./pages/ResearcherDashboardPage.tsx'))
const CreateExperimentPage = lazy(() => import('./pages/CreateExperimentPage.tsx'))
const PublicDatasetsPage = lazy(() => import('./pages/PublicDatasetsPage.tsx'))
const ParticipantStartPage = lazy(() => import('./pages/ParticipantStartPage.tsx'))
const ParticipantInvitationPage = lazy(() => import('./pages/ParticipantInvitationPage.tsx'))
const WatchPage = lazy(() => import('./pages/WatchPage.tsx'))
const SearchPage = lazy(() => import('./pages/SearchPage.tsx'))
const ChannelPage = lazy(() => import('./pages/ChannelPage.tsx'))
const LoginPage = lazy(() => import('./pages/LoginPage.tsx'))
const RegisterPage = lazy(() => import('./pages/RegisterPage.tsx'))
const SubscriptionsPage = lazy(() => import('./pages/SubscriptionsPage.tsx'))
const HistoryPage = lazy(() => import('./pages/HistoryPage.tsx'))
const LikedPage = lazy(() => import('./pages/LikedPage.tsx'))
const StudioPage = lazy(() => import('./pages/StudioPage.tsx'))
const UploadPage = lazy(() => import('./pages/UploadPage.tsx'))

/** Redirects anonymous users to /login (once the initial auth check settles). */
function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth()
  const location = useLocation()
  if (!ready) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  }
  return children
}

function RoleGate({
  role,
  children,
}: {
  role: 'researcher' | 'participant'
  children: ReactNode
}) {
  const { user, ready, logout } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()

  async function signInForRole() {
    await logout()
    navigate(`/login?role=${role}&from=${encodeURIComponent(location.pathname + location.search)}`)
  }

  if (!ready) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  }
  if (user.accountType === role) return children

  return (
    <EmptyState
      title={`${role === 'researcher' ? 'Researcher' : 'Participant'} account required`}
      message={`This account is registered as a ${user.accountType}. Sign in with a ${role} account to continue.`}
      action={<button type="button" className="btn btn-primary" onClick={() => void signInForRole()}>Use another account</button>}
    />
  )
}

/**
 * Invitation links carry their token in the URL fragment (`/participant/invite#<token>`);
 * the legacy `/participant/invite/:token` path still works. The token is captured
 * before any auth gate runs (so it survives the sign-in redirect), stashed in
 * sessionStorage, and stripped from the address bar with a replace navigation.
 */
function InvitationTokenCapture({ children }: { children: ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  const { token: pathToken } = useParams<{ token: string }>()
  const token = extractInvitationToken({ hash: location.hash, pathToken })

  useLayoutEffect(() => {
    if (!token) return
    storePendingInvitationToken(token)
    navigate({ pathname: '/participant/invite', search: location.search, hash: '' }, { replace: true })
  }, [location.search, navigate, token])

  if (token) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }
  return children
}

function NotFound() {
  return (
    <EmptyState
      title="Page not found"
      message="The page you are looking for does not exist."
      action={
        <Link to="/" className="btn">
          Go home
        </Link>
      }
    />
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<RoleLandingPage />} />
          <Route path="/browse" element={<HomePage />} />
          <Route path="/datasets" element={<PublicDatasetsPage />} />
          <Route path="/experiment/:code" element={<ExperimentPage />} />
          <Route
            path="/researcher"
            element={
              <RoleGate role="researcher">
                <ResearcherDashboardPage />
              </RoleGate>
            }
          />
          <Route
            path="/researcher/experiments/new"
            element={
              <RoleGate role="researcher">
                <CreateExperimentPage />
              </RoleGate>
            }
          />
          <Route
            path="/researcher/experiments/:id/edit"
            element={
              <RoleGate role="researcher">
                <CreateExperimentPage />
              </RoleGate>
            }
          />
          <Route
            path="/participant"
            element={
              <RoleGate role="participant">
                <ParticipantStartPage />
              </RoleGate>
            }
          />
          <Route
            path="/participant/invite"
            element={
              <InvitationTokenCapture>
                <RoleGate role="participant">
                  <ParticipantInvitationPage />
                </RoleGate>
              </InvitationTokenCapture>
            }
          />
          <Route
            path="/participant/invite/:token"
            element={
              <InvitationTokenCapture>
                <RoleGate role="participant">
                  <ParticipantInvitationPage />
                </RoleGate>
              </InvitationTokenCapture>
            }
          />
          <Route path="/watch/:id" element={<WatchPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/channel/:handle" element={<ChannelPage />} />
          <Route path="/studio" element={<RequireAuth><StudioPage /></RequireAuth>} />
          <Route path="/upload" element={<RequireAuth><UploadPage /></RequireAuth>} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route
            path="/subscriptions"
            element={
              <RequireAuth>
                <SubscriptionsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/history"
            element={
              <RequireAuth>
                <HistoryPage />
              </RequireAuth>
            }
          />
          <Route
            path="/liked"
            element={
              <RequireAuth>
                <LikedPage />
              </RequireAuth>
            }
          />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
