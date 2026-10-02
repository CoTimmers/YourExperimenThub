import type { Prisma } from '@prisma/client';
import { type AppError, forbidden, unauthorized } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

// A participant write re-checks its binding inside its own transaction
// (API-CONTRACT.md "Account" → "Deletion"). The access check at the start of a
// request reads the binding without a lock, and a participant's events,
// answers and ranking events do not reference the account, so without this a
// request that passed that check before the account was withdrawn or
// anonymized would still insert its row afterwards — under the old,
// linkable participant id, with no participant row left.
//
// Lock order, shared with account deletion (account/deletion.ts): the study
// row, then the participant row. A write takes both in key-share mode (it
// needs the study row in that mode anyway: its insert's foreign key does), and
// withdrawing or anonymizing a participation takes both FOR UPDATE before it
// deletes or re-keys the participant's rows. So a write either commits first
// (the purge then deletes or re-keys its row too) or waits and then finds the
// binding gone, and writes nothing.

export const NOT_BOUND_MESSAGE = 'Request a participant assignment before submitting study data';

/**
 * Locks the study row and the caller's participant row for the rest of the
 * transaction, as long as `participantId` is still bound to `accountId` in the
 * study. False when the binding is gone (withdrawn, anonymized, the study
 * deleted): the caller writes nothing and answers `lostBindingError`.
 */
export async function lockParticipantBinding(
  tx: Prisma.TransactionClient,
  experimentId: string,
  participantId: string,
  accountId: string,
): Promise<boolean> {
  await tx.$executeRaw`SELECT 1 FROM "ResearchExperiment" WHERE "id" = ${experimentId} FOR KEY SHARE`;
  const bound = await tx.$queryRaw<Array<{ bound: number }>>`
    SELECT 1 AS "bound" FROM "ResearchExperimentUser"
    WHERE "experimentId" = ${experimentId} AND "participantId" = ${participantId} AND "accountId" = ${accountId}
    FOR KEY SHARE`;
  return bound.length === 1;
}

/**
 * The answer of a write whose binding disappeared while it ran: `401` when the
 * account is being deleted or is gone (its session is no longer valid, like
 * any later request), else the `403` of an unbound caller.
 */
export async function lostBindingError(accountId: string): Promise<AppError> {
  const account = await prisma.user.findUnique({ where: { id: accountId }, select: { deletionRequestedAt: true } });
  return !account || account.deletionRequestedAt ? unauthorized() : forbidden(NOT_BOUND_MESSAGE);
}
