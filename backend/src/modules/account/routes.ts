import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { AppError, badRequest, unauthorized } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { accountDeletionLimit, accountExportLimit, accountPreviewLimit, mutationLimit } from '../../lib/rate-limits.js';
import { toOwnUser } from '../../lib/serialize.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { assertReauthAllowed, recordReauthFailure, resetReauthFailures } from '../auth/reauth.js';
import { clearRefreshCookie } from '../auth/routes.js';
import { attachmentName, exportStream } from '../research/tables.js';
import { accountDeletionPreview, purgeAccount, requestAccountDeletion } from './deletion.js';
import { personalDataChunks } from './export.js';
import { ACCOUNT_ERROR_CODES, AcceptTermsSchema, DeleteAccountSchema, UpdateAccountSchema } from './schemas.js';
import { termsVersionInForce } from './terms-in-force.js';
import { termsChanged } from './terms.js';

// The signed-in account's own data (API-CONTRACT.md "Account"): the contact
// consent, the personal-data export, and self-service deletion.

/**
 * How long `DELETE /account` waits for the purge before answering `202` and
 * letting it finish in the background (a researcher with large studies would
 * otherwise outlast the proxy's read timeout). Tests shorten it.
 */
export const accountDeletionTiming = { inlineMs: 10_000 };

/** Purges still running after their request answered 202 (awaited when the app closes). */
const backgroundPurges = new Set<Promise<unknown>>();

/** Test hook: waits for the purges that outlived their request. */
export async function settleBackgroundAccountPurges(): Promise<void> {
  while (backgroundPurges.size > 0) await Promise.allSettled([...backgroundPurges]);
}

/**
 * Purges an account flagged by `requestAccountDeletion`, waiting at most
 * accountDeletionTiming.inlineMs: `deleted` when it finished in time,
 * `pending` when it goes on in the background (a purge that fails part-way is
 * finished by the deletion supervisor). `DELETE /account` and the
 * administrators' deletion (modules/admin) answer 204 / 202 from it.
 */
export async function purgeFlaggedAccount(userId: string, logger: FastifyBaseLogger): Promise<'deleted' | 'pending'> {
  const purge = purgeAccount(userId, logger).then(
    () => true,
    (err: unknown) => {
      logger.error({ err }, 'account deletion did not finish; the supervisor resumes it');
      return false;
    },
  );
  let timer: NodeJS.Timeout | undefined;
  const finished = accountDeletionTiming.inlineMs > 0 && await Promise.race([
    purge,
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), accountDeletionTiming.inlineMs);
    }),
  ]);
  clearTimeout(timer);
  if (finished) return 'deleted';
  backgroundPurges.add(purge);
  void purge.finally(() => backgroundPurges.delete(purge));
  return 'pending';
}

export default async function accountRoutes(app: FastifyInstance) {
  // A purge interrupted by the shutdown would be resumed by the supervisor;
  // letting it finish is simpler for everyone.
  app.addHook('onClose', async () => {
    await settleBackgroundAccountPurges();
  });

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

  // Accepting the Terms of Use in force (API-CONTRACT.md "Terms of Use"): the
  // only state-changing request, besides deleting the account, of an account
  // that has not accepted them. Records the version and the time.
  app.post('/account/terms', { ...mutationLimit, preHandler: [app.authenticate] }, async (req) => {
    const body = AcceptTermsSchema.parse(req.body ?? {});
    const inForce = termsVersionInForce();
    if (body.version !== inForce) throw termsChanged();
    const current = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!current || current.deletionRequestedAt) throw unauthorized();
    // Accepting the same version again keeps the first acceptance time.
    const user = current.termsVersion === inForce
      ? current
      : await prisma.user.update({
          where: { id: current.id },
          data: { termsVersion: inForce, termsAcceptedAt: new Date() },
        });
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

  // Re-authenticates with the password (wrong passwords are counted per
  // account: auth/reauth.ts), flags the account (no more sign-in, every
  // session revoked) and purges it: `204` when the purge finished within
  // accountDeletionTiming.inlineMs, else `202` — the purge goes on in the
  // background, and a purge that fails part-way is finished by the
  // supervisor. The account cannot be used meanwhile.
  app.delete('/account', { ...accountDeletionLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    const body = DeleteAccountSchema.parse(req.body ?? {});
    const userId = req.user!.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true, accountType: true, deletionRequestedAt: true, reauthLockedUntil: true },
    });
    if (!user || user.deletionRequestedAt) throw unauthorized();
    if (user.accountType === 'participant' && !body.choice) {
      throw badRequest('choice: Choose whether your study data is withdrawn or kept anonymized');
    }
    if (user.accountType !== 'participant' && body.choice) {
      throw badRequest('choice: A researcher account\'s studies are deleted with it; send no choice');
    }
    assertReauthAllowed(user);
    if (!(await bcrypt.compare(body.password, user.passwordHash))) {
      await recordReauthFailure(userId);
      // 403, not 401: the session is fine, the confirmation is not.
      throw new AppError(403, ACCOUNT_ERROR_CODES.invalidPassword, 'The password is incorrect');
    }
    await resetReauthFailures(userId);
    if (!(await requestAccountDeletion(userId, body.choice ?? null))) throw unauthorized();
    clearRefreshCookie(reply);
    if (await purgeFlaggedAccount(userId, req.log) === 'deleted') return reply.status(204).send();
    return reply.status(202).send({ status: 'pending' });
  });
}
