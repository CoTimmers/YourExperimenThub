import type { ReactNode } from 'react'
import { useAuth } from '../context/useAuth.ts'
import Spinner from './Spinner.tsx'

/**
 * The administration pages: platform administrators only (`user.isAdmin`,
 * granted by the operator). Everyone else — signed in or not — gets
 * `fallback` (the "Page not found" of an unknown address, like the API's
 * answer to a non-administrator).
 */
export default function AdminGate({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const { user, ready } = useAuth()
  if (!ready) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }
  return user?.isAdmin ? children : fallback
}
