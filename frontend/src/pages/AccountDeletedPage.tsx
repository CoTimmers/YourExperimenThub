import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import EmptyState from '../components/EmptyState.tsx'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import { useAuth } from '../context/useAuth.ts'
import { languageFromSearch, useParticipantDictionary, useStudyLanguage } from '../lib/i18n/participant.ts'

/**
 * Shown after `DELETE /account`, in the page's `?lang=`. Arriving from the
 * account page (`state.accountDeleted`), it ends the already revoked session
 * on this device (`forgetDeletedAccount`: every research key, queued answers
 * included, and the other tabs) — from here, a public page, so no sign-in
 * gate can send the browser to the login page meanwhile.
 */
export default function AccountDeletedPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const { forgetDeletedAccount } = useAuth()
  const language = languageFromSearch(location.search)
  const dictionary = useParticipantDictionary(language)
  useStudyLanguage(language)
  const state = location.state as { accountDeleted?: unknown; researcher?: unknown } | null
  const deletedHere = state?.accountDeleted === true
  // Researcher texts are English (the researcher workspace's language).
  const [researcher] = useState(state?.researcher === true)
  const here = location.pathname + location.search
  const forgotten = useRef(false)
  useEffect(() => {
    if (!deletedHere || forgotten.current) return
    forgotten.current = true
    void forgetDeletedAccount().finally(() => navigate(here, { replace: true, state: null }))
  }, [deletedHere, forgetDeletedAccount, here, navigate])

  if (!dictionary) return <ParticipantLoading />
  // 202 from the server: the account is closed, the purge finishes in the background.
  const pending = new URLSearchParams(location.search).get('pending') === '1'
  return (
    <EmptyState
      title={dictionary.account.deletedTitle}
      message={pending
        ? dictionary.account.deletedPending
        : researcher
          ? 'Your account, your studies with their data, your uploads and your environments have been removed.'
          : dictionary.account.deletedMessage}
      action={<Link to="/" className="btn btn-primary">{dictionary.account.home}</Link>}
    />
  )
}
