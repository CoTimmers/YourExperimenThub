import { rateLimited } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

// Password re-authentication of a signed-in account (`DELETE /account`,
// `PATCH /auth/password`, API-CONTRACT.md "Account"). The per-user and
// per-IP rate limits alone would let a stolen session try thousands of
// passwords a day (and a correct guess deletes the account), so wrong
// passwords are also counted per account: after REAUTH_FREE_FAILURES in a row,
// each further failure refuses every attempt for 1, 2, 4… minutes (at most
// REAUTH_MAX_LOCK_MS) with `429 RATE_LIMITED`, without checking the password
// (no oracle while locked). A correct password resets the count. Sign-in is
// not counted here (an anonymous caller could otherwise lock anyone out).

export const REAUTH_FREE_FAILURES = 5;
export const REAUTH_BASE_LOCK_MS = 60_000;
export const REAUTH_MAX_LOCK_MS = 60 * 60_000;

/** The lock after the `failures`-th consecutive wrong password (0 while free). */
export function reauthLockMs(failures: number): number {
  if (failures < REAUTH_FREE_FAILURES) return 0;
  return Math.min(REAUTH_MAX_LOCK_MS, REAUTH_BASE_LOCK_MS * 2 ** Math.min(failures - REAUTH_FREE_FAILURES, 20));
}

/** Refuses the attempt while the account is locked (`429`, `retry-after` in seconds). */
export function assertReauthAllowed(account: { reauthLockedUntil: Date | null }, now = new Date()): void {
  const until = account.reauthLockedUntil;
  if (until && until.getTime() > now.getTime()) {
    throw rateLimited(
      'Too many incorrect passwords. Wait a few minutes before trying again.',
      (until.getTime() - now.getTime()) / 1000,
    );
  }
}

/** Counts one wrong password and, past the free attempts, locks the account for a while. */
export async function recordReauthFailure(userId: string, now = new Date()): Promise<void> {
  const [counted] = await prisma.$queryRaw<Array<{ reauthFailures: number }>>`
    UPDATE "User" SET "reauthFailures" = "reauthFailures" + 1 WHERE "id" = ${userId} RETURNING "reauthFailures"`;
  const lockMs = counted ? reauthLockMs(counted.reauthFailures) : 0;
  if (lockMs > 0) {
    await prisma.user.updateMany({ where: { id: userId }, data: { reauthLockedUntil: new Date(now.getTime() + lockMs) } });
  }
}

/** A correct password: the count starts over. */
export async function resetReauthFailures(userId: string): Promise<void> {
  await prisma.user.updateMany({
    where: { id: userId, OR: [{ reauthFailures: { gt: 0 } }, { reauthLockedUntil: { not: null } }] },
    data: { reauthFailures: 0, reauthLockedUntil: null },
  });
}
