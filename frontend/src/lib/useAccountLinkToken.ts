import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { accountLinkToken } from './accountLinks.ts'

/**
 * The token of a password reset or email confirmation link
 * (`/reset-password#<token>`, `/verify-email#<token>`), read from the URL
 * fragment, which is then removed from the address bar (a replace
 * navigation: no history entry keeps it). A second link opened in the same
 * tab only changes the fragment (no page load): its token replaces the first
 * one — pages key their content on it. Null when no usable token arrived.
 */
export function useAccountLinkToken(): string | null {
  const location = useLocation()
  const navigate = useNavigate()
  const fromHash = accountLinkToken(location.hash)
  const [token, setToken] = useState(fromHash)
  const hasHash = location.hash !== ''
  // A passive effect, so a router that subscribes to its history in a layout
  // effect (MemoryRouter, BrowserRouter) is listening already.
  useEffect(() => {
    if (!hasHash) return
    if (fromHash) setToken(fromHash)
    navigate({ pathname: location.pathname, search: location.search, hash: '' }, { replace: true })
  }, [fromHash, hasHash, location.pathname, location.search, navigate])
  return token
}
