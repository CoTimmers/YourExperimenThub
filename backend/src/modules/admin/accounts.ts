import type { Prisma } from '@prisma/client';
import { conflict, notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { flagAccountForDeletion } from '../account/deletion.js';

/*
 * Administrators (API-CONTRACT.md "Administration"). `User.isAdmin` is set
 * and cleared by the operator only (`node dist/cli/admin.js`), never through
 * the web; an administrator keeps their account type. Whatever an
 * administrator does to an account goes through here: suspending (no more
 * sign-in, refresh or token use; every session revoked through authVersion),
 * lifting a suspension, and deleting the account with the self-service purge.
 * An administrator never acts on their own account, and the platform never
 * loses its last active administrator to another administrator's action.
 */

/** What the administration pages show of an account (no password hash, no token, no consent). */
export const ADMIN_USER_SELECT = {
  id: true,
  email: true,
  handle: true,
  displayName: true,
  accountType: true,
  isAdmin: true,
  emailVerifiedAt: true,
  suspendedAt: true,
  createdAt: true,
  _count: { select: { researchExperiments: true, videos: true } },
} satisfies Prisma.UserSelect;

export type AdminUserRow = Prisma.UserGetPayload<{ select: typeof ADMIN_USER_SELECT }>;

export function adminUserPayload(user: AdminUserRow) {
  return {
    id: user.id,
    email: user.email,
    handle: user.handle,
    displayName: user.displayName,
    accountType: user.accountType,
    isAdmin: user.isAdmin,
    emailVerified: user.emailVerifiedAt !== null,
    suspendedAt: user.suspendedAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
    studies: user._count.researchExperiments,
    videos: user._count.videos,
  };
}

/** An account an administrator can act on: it exists and is not being deleted. */
export async function adminTargetOrThrow(id: string): Promise<AdminUserRow> {
  const user = await prisma.user.findFirst({ where: { id, deletionRequestedAt: null }, select: ADMIN_USER_SELECT });
  if (!user) throw notFound('Account not found');
  return user;
}

function refuseSelf(actorId: string, targetId: string, what: string): void {
  if (actorId === targetId) throw conflict(`You cannot ${what} your own account`);
}

/**
 * Locks the active administrators (FOR UPDATE, in id order) and checks that
 * the acting one is still among them. Two administrators suspending or
 * deleting each other at the same moment then serialize: the second finds
 * itself suspended and stops, so at least one administrator always remains.
 * The answer is the 404 every non-administrator gets.
 */
async function assertActorStillAdmin(tx: Prisma.TransactionClient, actorId: string, targetId: string): Promise<void> {
  const active = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "User"
    WHERE "isAdmin" AND "suspendedAt" IS NULL AND "deletionRequestedAt" IS NULL
    ORDER BY "id" FOR UPDATE`;
  if (!active.some((row) => row.id === actorId)) throw notFound('Route not found');
  if (!active.some((row) => row.id !== targetId)) throw conflict('The platform would have no administrator left');
}

/**
 * Suspends an account: it can no longer sign in, refresh a session or use a
 * token (authVersion moves on, the refresh tokens are deleted). False when it
 * was suspended already.
 */
export async function suspendAccount(actorId: string, targetId: string): Promise<boolean> {
  refuseSelf(actorId, targetId, 'suspend');
  return prisma.$transaction(async (tx) => {
    await assertActorStillAdmin(tx, actorId, targetId);
    const suspended = await tx.user.updateMany({
      where: { id: targetId, deletionRequestedAt: null, suspendedAt: null },
      data: { suspendedAt: new Date(), authVersion: { increment: 1 } },
    });
    if (suspended.count === 0) {
      const exists = await tx.user.findFirst({ where: { id: targetId, deletionRequestedAt: null }, select: { id: true } });
      if (!exists) throw notFound('Account not found');
      return false;
    }
    await tx.refreshToken.deleteMany({ where: { userId: targetId } });
    return true;
  }, SHORT_TRANSACTION);
}

/** Lifts a suspension (the person signs in again). False when the account was not suspended. */
export async function unsuspendAccount(targetId: string): Promise<boolean> {
  const lifted = await prisma.user.updateMany({
    where: { id: targetId, deletionRequestedAt: null, suspendedAt: { not: null } },
    data: { suspendedAt: null },
  });
  if (lifted.count === 0) await adminTargetOrThrow(targetId);
  return lifted.count === 1;
}

/** Marks the address confirmed (a support case). False when it was confirmed already. */
export async function confirmAccountEmail(targetId: string): Promise<boolean> {
  const confirmed = await prisma.user.updateMany({
    where: { id: targetId, deletionRequestedAt: null, emailVerifiedAt: null },
    data: { emailVerifiedAt: new Date() },
  });
  if (confirmed.count === 0) await adminTargetOrThrow(targetId);
  return confirmed.count === 1;
}

/**
 * Flags an account for deletion like `DELETE /account` (no more sign-in,
 * sessions revoked, journal entry); a participant's study data is withdrawn.
 * The caller then purges it (account/routes.ts `purgeFlaggedAccount`).
 */
export async function flagAccountForAdminDeletion(actorId: string, targetId: string): Promise<void> {
  refuseSelf(actorId, targetId, 'delete');
  await prisma.$transaction(async (tx) => {
    await assertActorStillAdmin(tx, actorId, targetId);
    const target = await tx.user.findFirst({ where: { id: targetId, deletionRequestedAt: null }, select: { accountType: true } });
    if (!target) throw notFound('Account not found');
    const flagged = await flagAccountForDeletion(tx, targetId, target.accountType === 'participant' ? 'withdraw' : null);
    if (!flagged) throw notFound('Account not found');
  }, SHORT_TRANSACTION);
}

// ---- the operator's command (cli/admin.ts) -------------------------------------

export type AdminRoleChange = 'granted' | 'revoked' | 'unchanged' | 'missing';

/** Grants or revokes the administrator role by email address. */
export async function setAdministrator(email: string, isAdmin: boolean): Promise<AdminRoleChange> {
  const user = await prisma.user.findFirst({
    where: { email: email.trim().toLowerCase(), deletionRequestedAt: null },
    select: { id: true, isAdmin: true },
  });
  if (!user) return 'missing';
  if (user.isAdmin === isAdmin) return 'unchanged';
  await prisma.user.update({ where: { id: user.id }, data: { isAdmin } });
  return isAdmin ? 'granted' : 'revoked';
}

/** Every administrator account (the operator's `list`). */
export function listAdministrators() {
  return prisma.user.findMany({
    where: { isAdmin: true, deletionRequestedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, email: true, handle: true, accountType: true, suspendedAt: true },
  });
}
