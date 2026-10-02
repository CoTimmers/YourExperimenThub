import { lazy, useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import {
  Link,
  Navigate,
  Route,
  RouterProvider,
  createBrowserRouter,
  createRoutesFromElements,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import Layout from './components/Layout.tsx'
import AdminGate from './components/AdminGate.tsx'
import UploadsGate from './components/UploadsGate.tsx'
import EmptyState from './components/EmptyState.tsx'
import Spinner from './components/Spinner.tsx'
import { useAuth } from './context/useAuth.ts'
import { extractInvitationToken, storePendingInvitationToken } from './lib/invitations.ts'
import { loginPathFor } from './lib/loginRedirect.ts'
import { languageFromSearch, useParticipantDictionary } from './lib/i18n/participant.ts'
import { guardRouterNavigation, registerPopstateGuard } from './lib/thirdPartyPages.ts'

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
const PrivacyPage = lazy(() => import('./pages/PrivacyPage.tsx'))
const TermsPage = lazy(() => import('./pages/TermsPage.tsx'))
const GuidePage = lazy(() => import('./pages/GuidePage.tsx'))
const AccountSettingsPage = lazy(() => import('./pages/AccountSettingsPage.tsx'))
const AccountDeletedPage = lazy(() => import('./pages/AccountDeletedPage.tsx'))
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage.tsx'))
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage.tsx'))
const VerifyEmailPage = lazy(() => import('./pages/VerifyEmailPage.tsx'))
const AdminPage = lazy(() => import('./pages/AdminPage.tsx'))

type AccountRole = 'researcher' | 'participant'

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
    return <Navigate to={loginPathFor(location)} replace state={{ from: location.pathname + location.search }} />
  }
  return children
}

function RoleGate({
  role,
  children,
  title,
  message,
}: {
  role: AccountRole
  children: ReactNode
  /** Shown to a signed-in account of the other type (defaults explain the account type). */
  title?: string
  message?: string
}) {
  const { user, ready, logout } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  // Participant routes speak the study language of the link (`?lang=`), like the rest of the participant flow.
  const participantDictionary = useParticipantDictionary(role === 'participant' && !title && !message ? languageFromSearch(location.search) : null)

  async function signInForRole() {
    if (await logout()) navigate(loginPathFor(location, role))
  }

  if (!ready) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }
  if (!user) {
    return <Navigate to={loginPathFor(location, role)} replace state={{ from: location.pathname + location.search, role }} />
  }
  if (user.accountType === role) return children

  if (!participantDictionary) {
    return (
      <div className="page-fallback">
        <Spinner size={40} label="" />
      </div>
    )
  }
  const participantText = role === 'participant' && !title && !message ? participantDictionary.study : null
  return (
    <EmptyState
      title={participantText?.participantAccountTitle ?? title ?? `${role === 'researcher' ? 'Researcher' : 'Participant'} account required`}
      message={participantText?.participantAccountMessage ?? message ?? `This account is registered as a ${user.accountType}. Sign in with a ${role} account to continue.`}
      action={<button type="button" className="btn btn-primary" onClick={() => void signInForRole()}>{participantText?.useParticipantAccount ?? 'Use another account'}</button>}
    />
  )
}

const UPLOAD_ROLE_MESSAGE = {
  title: 'Uploads are for researcher accounts',
  message: 'Participant accounts take part in studies and cannot upload videos or manage a channel. Sign in with a researcher account to upload.',
} as const

/**
 * Invitation links carry their token in the URL fragment (`/participant/invite#<token>`),
 * which browsers never send to servers. The token is captured before any auth
 * gate runs (so it survives the sign-in redirect), stashed in sessionStorage,
 * and stripped from the address bar with a replace navigation.
 */
function InvitationTokenCapture({ children }: { children: ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  const token = extractInvitationToken(location.hash)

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

const appRoutes = createRoutesFromElements(
  <Route element={<Layout />}>
    <Route path="/" element={<RoleLandingPage />} />
    <Route path="/browse" element={<HomePage />} />
    <Route
      path="/datasets"
      element={
        <RoleGate role="researcher">
          <PublicDatasetsPage />
        </RoleGate>
      }
    />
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
    <Route path="/watch/:id" element={<WatchPage />} />
    <Route path="/search" element={<SearchPage />} />
    <Route path="/channel/:handle" element={<ChannelPage />} />
    {/* Uploading: only where uploads are enabled, and only for researcher accounts (API-CONTRACT.md: POST /videos).
        Managing stored videos (edit, make private, delete) stays open when uploads are off. */}
    <Route
      path="/studio"
      element={
        <RoleGate role="researcher" {...UPLOAD_ROLE_MESSAGE}>
          <StudioPage />
        </RoleGate>
      }
    />
    <Route
      path="/upload"
      element={
        <UploadsGate>
          <RoleGate role="researcher" {...UPLOAD_ROLE_MESSAGE}>
            <UploadPage />
          </RoleGate>
        </UploadsGate>
      }
    />
    <Route path="/login" element={<LoginPage />} />
    <Route path="/register" element={<RegisterPage />} />
    {/* Account links (API-CONTRACT.md "Auth"): the token is in the URL fragment, read once and removed. */}
    <Route path="/forgot-password" element={<ForgotPasswordPage />} />
    <Route path="/reset-password" element={<ResetPasswordPage />} />
    <Route path="/verify-email" element={<VerifyEmailPage />} />
    {/* Privacy notice (every visitor) and the account's privacy controls (API-CONTRACT.md "Account"). */}
    <Route path="/privacy" element={<PrivacyPage />} />
    {/* Terms of Use (every visitor; API-CONTRACT.md "Terms of Use"). */}
    <Route path="/terms" element={<TermsPage />} />
    {/* The researcher guide and the export codebook (docs/*.md, rendered in English). */}
    <Route path="/guide" element={<GuidePage document="guide" />} />
    <Route path="/guide/codebook" element={<GuidePage document="codebook" />} />
    <Route
      path="/account"
      element={
        <RequireAuth>
          <AccountSettingsPage />
        </RequireAuth>
      }
    />
    <Route path="/account/deleted" element={<AccountDeletedPage />} />
    <Route
      path="/admin"
      element={
        <AdminGate fallback={<NotFound />}>
          <AdminPage />
        </AdminGate>
      }
    />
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
  </Route>,
)

/**
 * A data router (not `<BrowserRouter>`): pages can block navigation with
 * `useBlocker` (the experiment builder's unsaved-changes guard). Created on
 * first render, once per page load, so importing this module has no side effects.
 * A page that loaded an optional Google script (reCAPTCHA, Google Analytics)
 * leaves it behind with a full page load when the next page is not one of its
 * pages (lib/thirdPartyPages.ts): the back/forward guard is registered before
 * the router's own listener, and the router's navigations go through it.
 */
let appRouter: ReturnType<typeof createBrowserRouter> | null = null

export default function App() {
  if (!appRouter) {
    registerPopstateGuard()
    appRouter = guardRouterNavigation(createBrowserRouter(appRoutes))
  }
  return <RouterProvider router={appRouter} />
}
