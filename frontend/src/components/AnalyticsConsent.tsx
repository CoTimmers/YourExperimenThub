import { useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useAuth } from '../context/useAuth.ts'
import {
  chooseAnalytics,
  closeAnalyticsSettings,
  loadAnalytics,
  openAnalyticsSettings,
  sendPageView,
  useAnalyticsConsent,
} from '../lib/analytics.ts'
import { isAnalyticsPage, isThirdPartyScriptLoaded } from '../lib/thirdPartyPages.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

/**
 * Whether Google Analytics may run on this page for this visitor: the
 * operator configured it, the page is a public or researcher page
 * (`isAnalyticsPage`), and nobody is signed in with a participant account.
 * Unknown (capabilities or session still loading) counts as no.
 */
function useAnalyticsEligibility(): { measurementId: string; eligible: boolean } {
  const { capabilities } = usePlatformCapabilities()
  const { user, ready } = useAuth()
  const location = useLocation()
  const measurementId = capabilities?.gaMeasurementId ?? ''
  const eligible = Boolean(measurementId)
    && ready
    && user?.accountType !== 'participant'
    && isAnalyticsPage(location.pathname, location.search)
  return { measurementId, eligible }
}

/**
 * Google Analytics (optional, README.md "Optional Google services"): the
 * consent banner, the script once the visitor accepted, and one page view
 * per page. Renders nothing — and loads nothing — where analytics may not
 * run: without a measurement ID, in studies, on participant and account-link
 * pages, or for a participant account.
 */
export default function AnalyticsConsent() {
  const { measurementId, eligible } = useAnalyticsEligibility()
  const { user } = useAuth()
  const { consent, settingsOpen } = useAnalyticsConsent()
  const location = useLocation()
  const bannerRef = useRef<HTMLElement>(null)
  const measuring = eligible && consent === 'granted'

  useEffect(() => {
    if (measuring) loadAnalytics(measurementId)
  }, [measuring, measurementId])

  useEffect(() => {
    if (measuring) sendPageView(location.pathname)
  }, [measuring, location.pathname])

  // A participant session in a page that runs Google's script (another tab
  // signed in): leave it behind at once.
  useEffect(() => {
    if (user?.accountType === 'participant' && isThirdPartyScriptLoaded('analytics')) window.location.reload()
  }, [user?.accountType])

  const showBanner = eligible && (consent === null || settingsOpen)
  useEffect(() => {
    // Opened from "Cookie settings": the choice gets the focus (a first visit is not interrupted).
    if (showBanner && settingsOpen) bannerRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [showBanner, settingsOpen])

  if (!showBanner) return null
  return (
    <section
      ref={bannerRef}
      className="consent-banner"
      role="region"
      aria-labelledby="consent-banner-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && settingsOpen && consent !== null) closeAnalyticsSettings()
      }}
    >
      <h2 id="consent-banner-title">Audience measurement</h2>
      <p>
        With your consent, this site uses Google Analytics on its public and researcher pages to count visits and
        see which pages are used. It sets cookies and sends information about your visit to Google. It never runs
        in studies or for study participants. Declining changes nothing else, and you can change your choice at any
        time with “Cookie settings” at the bottom of the page. Details: <Link to="/privacy">privacy notice</Link>.
      </p>
      {settingsOpen && consent !== null && (
        <p style={{ marginTop: 6 }}>Your current choice: {consent === 'granted' ? 'accepted' : 'declined'}.</p>
      )}
      <div className="consent-banner__actions">
        <button type="button" className="btn" onClick={() => chooseAnalytics('denied')}>Decline</button>
        <button type="button" className="btn" onClick={() => chooseAnalytics('granted')}>Accept</button>
      </div>
    </section>
  )
}

/** The footer's "Cookie settings" (only where the banner could show). */
export function CookieSettingsLink() {
  const { eligible } = useAnalyticsEligibility()
  if (!eligible) return null
  return (
    <button type="button" className="link-button" onClick={openAnalyticsSettings}>Cookie settings</button>
  )
}
