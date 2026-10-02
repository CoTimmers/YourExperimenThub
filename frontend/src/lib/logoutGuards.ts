/*
 * Pages that would lose something on sign-out register a guard here (the
 * experiment builder with unsaved edits). `AuthContext.logout` asks for
 * confirmation when a guard reports a reason, and tells the guards once the
 * sign-out is confirmed so they let the page go without their own prompt.
 */

export interface LogoutGuard {
  /** Why signing out now loses something, or null. */
  reason: () => string | null
  /** The user confirmed the sign-out: stop blocking the navigation it causes. */
  onConfirmed?: () => void
}

const guards = new Set<LogoutGuard>()

export function registerLogoutGuard(guard: LogoutGuard): () => void {
  guards.add(guard)
  return () => {
    guards.delete(guard)
  }
}

export function logoutGuardReasons(): string[] {
  const reasons: string[] = []
  for (const guard of guards) {
    const reason = guard.reason()
    if (reason) reasons.push(reason)
  }
  return reasons
}

export function confirmLogoutGuards(): void {
  for (const guard of guards) guard.onConfirmed?.()
}
