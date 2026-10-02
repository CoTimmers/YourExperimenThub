import { Suspense } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { participantStrings, useShellLanguage, withLanguageParam } from '../lib/i18n/participant.ts'
import { isStudyRoute } from '../lib/studyShell.ts'
import AnalyticsConsent, { CookieSettingsLink } from './AnalyticsConsent.tsx'
import EmailVerificationBanner from './EmailVerificationBanner.tsx'
import { EmailVerificationProvider } from './EmailVerificationDialog.tsx'
import Navbar from './Navbar.tsx'
import Sidebar from './Sidebar.tsx'
import Spinner from './Spinner.tsx'
import TermsGate from './TermsGate.tsx'

/**
 * The footer every page ends with: the privacy notice and the Terms of Use,
 * in the language the page speaks (a study's language inside a study,
 * `?lang=` on participant pages), and "Cookie settings" where the optional
 * Google Analytics may run.
 */
function SiteFooter() {
  const language = useShellLanguage()
  const strings = participantStrings(language)
  return (
    <footer className="site-footer">
      <Link to={withLanguageParam('/privacy', language)}>{strings.shell.privacy}</Link>
      <Link to={withLanguageParam('/terms', language)}>{strings.shell.terms}</Link>
      <CookieSettingsLink />
    </footer>
  )
}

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
          {/* A researcher's unconfirmed address (never inside a study). */}
          {!studyMode && <EmailVerificationBanner />}
          <Suspense
            fallback={
              <div className="page-fallback">
                <Spinner size={40} />
              </div>
            }
          >
            {/* A new version of the Terms of Use to accept replaces the page (TermsGate). */}
            <TermsGate>
              {/* Actions that need a confirmed email address ask first, or explain the server's refusal (a dialog). */}
              <EmailVerificationProvider>
                <Outlet />
              </EmailVerificationProvider>
            </TermsGate>
          </Suspense>
          <SiteFooter />
          {/* Optional Google Analytics: consent banner, script and page views (never in studies). */}
          <AnalyticsConsent />
        </main>
      </div>
    </div>
  )
}
