import type { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { AppError, badRequest, unauthorized } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { accountDeletionLimit, accountExportLimit, accountPreviewLimit, mutationLimit } from '../../lib/rate-limits.js';
import { toOwnUser } from '../../lib/serialize.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { clearRefreshCookie } from '../auth/routes.js';
import { attachmentName, exportStream } from '../research/tables.js';
import { accountDeletionPreview, purgeAccount, requestAccountDeletion } from './deletion.js';
import { personalDataChunks } from './export.js';
import { ACCOUNT_ERROR_CODES, DeleteAccountSchema, UpdateAccountSchema } from './schemas.js';

// The signed-in account's own data (API-CONTRACT.md "Account"): the contact
// consent, the personal-data export, and self-service deletion.

export default async function accountRoutes(app: FastifyInstance) {
  // "May contact me again for future studies" (participants). A withdrawal
  // reaches every study the account joined; a later grant applies to studies
  // joined from then on (a study keeps the consent given when joining).
  app.patch('/account', { ...mutationLimit, preHandler: [app.authenticate] }, async (req) => {
    const body = UpdateAccountSchema.parse(req.body ?? {});
    const userId = req.user!.id;
    if (req.user!.accountType !== 'participant') {
      throw badRequest('Only participant accounts have a contact preference');
    }
    const user = await prisma.$transaction(async (tx) => {
      // The account row first: a concurrent join reads it under a share lock
      // and so either precedes this update or sees the withdrawal.
      const updated = await tx.user.update({
        where: { id: userId },
        data: { contactAgain: body.contactAgain, contactAgainUpdatedAt: new Date() },
      });
      if (!body.contactAgain) {
        await tx.researchExperimentUser.updateMany({
          where: { accountId: userId, contactAgain: true },
          data: { contactAgain: false },
        });
      }
      return updated;
    }, SHORT_TRANSACTION);
    return { user: toOwnUser(user) };
  });

  app.get('/account/export', { ...accountExportLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    const now = new Date();
    reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${attachmentName(['personal-data', now.toISOString().slice(0, 10)], 'json')}"`)
      .header('cache-control', 'no-store');
    return reply.send(exportStream(personalDataChunks(req.user!.id, now)));
  });

  app.get('/account/deletion-preview', { ...accountPreviewLimit, preHandler: [app.authenticate] }, async (req) => {
    const preview = await accountDeletionPreview(req.user!.id);
    if (!preview) throw unauthorized();
    return preview;
  });

  // Re-authenticates with the password, flags the account (no more sign-in,
  // every session revoked) and purges it. A purge that fails part-way is
  // finished by the supervisor (202): the account cannot be used meanwhile.
  app.delete('/account', { ...accountDeletionLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    const body = DeleteAccountSchema.parse(req.body ?? {});
    const userId = req.user!.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true, accountType: true, deletionRequestedAt: true },
    });
    if (!user || user.deletionRequestedAt) throw unauthorized();
    if (user.accountType === 'participant' && !body.choice) {
      throw badRequest('choice: Choose whether your study data is withdrawn or kept anonymized');
    }
    if (user.accountType !== 'participant' && body.choice) {
      throw badRequest('choice: A researcher account\'s studies are deleted with it; send no choice');
    }
    if (!(await bcrypt.compare(body.password, user.passwordHash))) {
      // 403, not 401: the session is fine, the confirmation is not.
      throw new AppError(403, ACCOUNT_ERROR_CODES.invalidPassword, 'The password is incorrect');
    }
    if (!(await requestAccountDeletion(userId, body.choice ?? null))) throw unauthorized();
    clearRefreshCookie(reply);
    try {
      await purgeAccount(userId, req.log);
    } catch (err) {
      req.log.error({ err }, 'account deletion did not finish; the supervisor resumes it');
      return reply.status(202).send({ status: 'pending' });
    }
    return reply.status(204).send();
  });
}
