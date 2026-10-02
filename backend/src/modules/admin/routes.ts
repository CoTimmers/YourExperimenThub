import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError, notFound, rateLimited } from '../../lib/errors.js';
import { clampLimit, cursorDate, decodeCursor, encodeCursor } from '../../lib/pagination.js';
import { lockRowForUpdate, prisma } from '../../lib/prisma.js';
import { adminActionLimit, adminReadLimit } from '../../lib/rate-limits.js';
import { IdParam, ListQuerySchema } from '../../lib/schemas.js';
import { purgeFlaggedAccount } from '../account/routes.js';
import { accountEmailsAvailable, sendAccountLink } from '../auth/account-emails.js';
import { AUTH_ERROR_CODES } from '../auth/schemas.js';
import { forgetExperimentCaches } from '../research/experiment-caches.js';
import { deleteExecutorSandboxes } from '../research/executor-client.js';
import { IdParam as ExperimentIdParam } from '../research/schemas.js';
import { deleteVideo } from '../videos/deletion.js';
import {
  ADMIN_USER_SELECT,
  adminTargetOrThrow,
  adminUserPayload,
  confirmAccountEmail,
  flagAccountForAdminDeletion,
  suspendAccount,
  unsuspendAccount,
} from './accounts.js';

/*
 * Minimal administration (API-CONTRACT.md "Administration"): accounts,
 * videos and studies — list and search, then the few actions a platform
 * operator needs (suspend, confirm an address, send a password reset link,
 * delete an account; remove a video; archive a study). Every route answers
 * exactly like an unknown route (`404 NOT_FOUND` "Route not found") unless the
 * caller is a signed-in administrator, before anything else is read. Every
 * action writes one audit line: the action, the administrator's id and the
 * target's id — no address, name or title.
 */

const AdminListQuery = ListQuerySchema.extend({
  q: z.string().trim().max(100).default(''),
});

type AuditTarget = 'user' | 'video' | 'study';

function audit(req: FastifyRequest, action: string, targetType: AuditTarget, targetId: string): void {
  req.log.info({ event: 'admin_action', action, adminId: req.user!.id, targetType, targetId }, 'admin action');
}

/** Keyset of the administration lists: newest first, `(createdAt, id)` descending. */
function afterCursor(raw: string | undefined) {
  const cursor = decodeCursor(raw);
  if (!cursor) return {};
  const createdAt = cursorDate(cursor.v);
  return { OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: cursor.id } }] };
}

function pageOf<Row extends { id: string; createdAt: Date }, Item>(rows: Row[], limit: number, toItem: (row: Row) => Item) {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(toItem),
    nextCursor: rows.length > limit && last ? encodeCursor({ v: last.createdAt.toISOString(), id: last.id }) : null,
  };
}

const contains = (q: string) => ({ contains: q, mode: 'insensitive' as const });

const VIDEO_SELECT = {
  id: true,
  title: true,
  visibility: true,
  durationSec: true,
  fileSize: true,
  viewCount: true,
  createdAt: true,
  owner: { select: { id: true, handle: true } },
} satisfies Prisma.VideoSelect;

function videoPayload(video: Prisma.VideoGetPayload<{ select: typeof VIDEO_SELECT }>) {
  return {
    id: video.id,
    title: video.title,
    visibility: video.visibility,
    durationSec: video.durationSec,
    fileSize: video.fileSize,
    viewCount: video.viewCount,
    createdAt: video.createdAt.toISOString(),
    owner: video.owner,
  };
}

const STUDY_SELECT = {
  id: true,
  code: true,
  name: true,
  status: true,
  participantMode: true,
  participantCount: true,
  shareData: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: { id: true, handle: true } },
} satisfies Prisma.ResearchExperimentSelect;

function studyPayload(study: Prisma.ResearchExperimentGetPayload<{ select: typeof STUDY_SELECT }>) {
  return {
    id: study.id,
    code: study.code,
    name: study.name,
    status: study.status,
    participantMode: study.participantMode,
    participantCount: study.participantCount,
    shareData: study.shareData,
    createdAt: study.createdAt.toISOString(),
    updatedAt: study.updatedAt.toISOString(),
    owner: study.owner,
  };
}

export default async function adminRoutes(app: FastifyInstance) {
  // Before the body is read and before any validation: anyone but a signed-in
  // administrator who accepted the Terms of Use in force gets the not-found
  // answer of an unknown route — reads included (a stale-terms account counts
  // as anonymous for the actions already: plugins/auth.ts `optionalAuth`).
  app.addHook('onRequest', app.optionalAuth);
  app.addHook('onRequest', async (req) => {
    if (!req.user?.isAdmin || !req.user.termsAccepted) throw notFound('Route not found');
  });

  // ---- accounts ----------------------------------------------------------------

  app.get('/admin/users', adminReadLimit, async (req) => {
    const query = AdminListQuery.parse(req.query);
    const limit = clampLimit(query.limit);
    const rows = await prisma.user.findMany({
      where: {
        deletionRequestedAt: null,
        AND: [
          query.q ? { OR: [{ email: contains(query.q) }, { handle: contains(query.q) }] } : {},
          afterCursor(query.cursor),
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: ADMIN_USER_SELECT,
    });
    return pageOf(rows, limit, adminUserPayload);
  });

  app.post('/admin/users/:id/suspend', adminActionLimit, async (req) => {
    const { id } = IdParam.parse(req.params);
    if (await suspendAccount(req.user!.id, id)) audit(req, 'user.suspend', 'user', id);
    return { user: adminUserPayload(await adminTargetOrThrow(id)) };
  });

  app.post('/admin/users/:id/unsuspend', adminActionLimit, async (req) => {
    const { id } = IdParam.parse(req.params);
    if (await unsuspendAccount(id)) audit(req, 'user.unsuspend', 'user', id);
    return { user: adminUserPayload(await adminTargetOrThrow(id)) };
  });

  // A support case: the person proved their address another way.
  app.post('/admin/users/:id/verify-email', adminActionLimit, async (req) => {
    const { id } = IdParam.parse(req.params);
    if (await confirmAccountEmail(id)) audit(req, 'user.verify_email', 'user', id);
    return { user: adminUserPayload(await adminTargetOrThrow(id)) };
  });

  // Emails a password reset link (in English) through the usual path: one-time,
  // 1 hour, at most 3 an hour per account.
  app.post('/admin/users/:id/password-reset', adminActionLimit, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const user = await adminTargetOrThrow(id);
    if (!accountEmailsAvailable()) {
      throw new AppError(503, AUTH_ERROR_CODES.emailDeliveryUnavailable, 'This server cannot send email. Issue a link with the operator command instead (OPERATIONS.md "Email").');
    }
    const sent = await sendAccountLink({ userId: user.id, email: user.email, purpose: 'password_reset', language: 'en' }, req.log);
    if (sent.status === 'gone') throw notFound('Account not found');
    if (sent.status === 'throttled') {
      throw rateLimited('This account received 3 links of this kind in the last hour. Try again later.', sent.retryAfterSeconds);
    }
    audit(req, 'user.password_reset', 'user', id);
    return reply.status(202).send({ status: 'sent' });
  });

  // The self-service deletion's purge; a participant's study data is withdrawn.
  app.delete('/admin/users/:id', adminActionLimit, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    await flagAccountForAdminDeletion(req.user!.id, id);
    audit(req, 'user.delete', 'user', id);
    if (await purgeFlaggedAccount(id, req.log) === 'deleted') return reply.status(204).send();
    return reply.status(202).send({ status: 'pending' });
  });

  // ---- videos ------------------------------------------------------------------

  app.get('/admin/videos', adminReadLimit, async (req) => {
    const query = AdminListQuery.parse(req.query);
    const limit = clampLimit(query.limit);
    const rows = await prisma.video.findMany({
      where: {
        AND: [
          query.q ? { OR: [{ title: contains(query.q) }, { owner: { handle: contains(query.q) } }] } : {},
          afterCursor(query.cursor),
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: VIDEO_SELECT,
    });
    return pageOf(rows, limit, videoPayload);
  });

  // Moderation: the owner's deletion path (media files, rows, study copies).
  app.delete('/admin/videos/:id', adminActionLimit, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    if (!(await deleteVideo(id, req.log))) throw notFound('Video not found');
    audit(req, 'video.remove', 'video', id);
    return reply.status(204).send();
  });

  // ---- studies -----------------------------------------------------------------

  app.get('/admin/studies', adminReadLimit, async (req) => {
    const query = AdminListQuery.parse(req.query);
    const limit = clampLimit(query.limit);
    const rows = await prisma.researchExperiment.findMany({
      where: {
        AND: [
          query.q
            ? { OR: [{ name: contains(query.q) }, { code: contains(query.q) }, { owner: { handle: contains(query.q) } }] }
            : {},
          afterCursor(query.cursor),
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: STUDY_SELECT,
    });
    return pageOf(rows, limit, studyPayload);
  });

  // Unpublishes a study: archived, and no longer a shared dataset. Its data
  // stays; the owner can still read, export, edit or delete it — and publish
  // it again: moderating an abusive owner is suspending the account first,
  // then archiving (OPERATIONS.md "Administrators").
  app.post('/admin/studies/:id/archive', adminActionLimit, async (req) => {
    const { id } = ExperimentIdParam.parse(req.params);
    const archived = await prisma.$transaction(async (tx) => {
      await lockRowForUpdate(tx, 'ResearchExperiment', id);
      const study = await tx.researchExperiment.findUnique({ where: { id }, select: { status: true, shareData: true, customAlgorithmMode: true } });
      if (!study) throw notFound('Study not found');
      if (study.status === 'archived' && !study.shareData) return null;
      await tx.researchExperiment.update({
        where: { id },
        data: { status: 'archived', shareData: false, updatedAt: new Date(), syncVersion: { increment: 1 } },
      });
      return study;
    }, { maxWait: 5_000, timeout: 15_000 });
    if (archived) {
      forgetExperimentCaches(id);
      if (archived.customAlgorithmMode === 'project') void deleteExecutorSandboxes(id, req.log);
      audit(req, 'study.archive', 'study', id);
    }
    const study = await prisma.researchExperiment.findUniqueOrThrow({ where: { id }, select: STUDY_SELECT });
    return { study: studyPayload(study) };
  });
}
