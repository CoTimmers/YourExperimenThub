import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockRowForUpdate, prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { newId } from '../../lib/ids.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import {
  clampLimit,
  cursorDate,
  cursorNumber,
  decodeCursor,
  encodeCursor,
} from '../../lib/pagination.js';
import { mutationLimit } from '../../lib/rate-limits.js';
import { IdParam, ListQuerySchema } from '../../lib/schemas.js';
import { loadVisibleVideo } from '../../lib/videos.js';
import { commentAuthorInclude, toComment } from './serialize.js';

const TextSchema = z.string().trim().min(1, 'Comment text required').max(2000);

const CreateSchema = z.object({
  text: TextSchema,
  parentId: z.string().min(1).max(100).nullish(),
});

const CommentListQuerySchema = ListQuerySchema.extend({
  sort: z.enum(['top', 'new']).default('top'),
});

// Same convention applied through a comment: a comment on a private video is a
// 404 for everyone but the video owner.
async function loadVisibleComment(commentId: string, userId: string | undefined) {
  const comment = await prisma.comment.findUnique({
    where: { id: commentId },
    include: { video: { select: { ownerId: true, visibility: true } } },
  });
  if (!comment || (comment.video.visibility === 'private' && comment.video.ownerId !== userId)) {
    throw notFound('Comment not found');
  }
  return comment;
}

// One query for the whole page's like state (never per-row).
async function likedSet(userId: string | undefined, commentIds: string[]): Promise<Set<string>> {
  if (!userId || commentIds.length === 0) return new Set();
  const likes = await prisma.commentLike.findMany({
    where: { userId, commentId: { in: commentIds } },
    select: { commentId: true },
  });
  return new Set(likes.map((l) => l.commentId));
}

const isRecordNotFound = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025';

export default async function commentRoutes(app: FastifyInstance) {
  // Top-level comments of a video; sort=top (likeCount,id) | new (createdAt,id), both desc.
  app.get('/videos/:id/comments', { preHandler: [app.optionalAuth] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const query = CommentListQuerySchema.parse(req.query);
    await loadVisibleVideo(id, req.user?.id);

    const limit = clampLimit(query.limit);
    const cursor = decodeCursor(query.cursor);

    const where: Prisma.CommentWhereInput = { videoId: id, parentId: null };
    let orderBy: Prisma.CommentOrderByWithRelationInput[];
    if (query.sort === 'top') {
      orderBy = [{ likeCount: 'desc' }, { id: 'desc' }];
      if (cursor) {
        const v = cursorNumber(cursor.v);
        where.OR = [{ likeCount: { lt: v } }, { likeCount: v, id: { lt: cursor.id } }];
      }
    } else {
      orderBy = [{ createdAt: 'desc' }, { id: 'desc' }];
      if (cursor) {
        const d = cursorDate(cursor.v);
        where.OR = [{ createdAt: { lt: d } }, { createdAt: d, id: { lt: cursor.id } }];
      }
    }

    const rows = await prisma.comment.findMany({
      where,
      orderBy,
      take: limit + 1,
      include: commentAuthorInclude,
    });
    const page = rows.slice(0, limit);
    const liked = await likedSet(req.user?.id, page.map((c) => c.id));
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor(
            query.sort === 'top'
              ? { v: last.likeCount, id: last.id }
              : { v: last.createdAt.toISOString(), id: last.id },
          )
        : null;
    return { items: page.map((c) => toComment(c, liked.has(c.id))), nextCursor };
  });

  // Replies of a top-level comment, oldest first: (createdAt,id) ASC keyset.
  app.get('/comments/:id/replies', { preHandler: [app.optionalAuth] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const query = ListQuerySchema.parse(req.query);
    await loadVisibleComment(id, req.user?.id); // parent must exist + its video visible

    const limit = clampLimit(query.limit);
    const cursor = decodeCursor(query.cursor);

    const where: Prisma.CommentWhereInput = { parentId: id };
    if (cursor) {
      const d = cursorDate(cursor.v);
      where.OR = [{ createdAt: { gt: d } }, { createdAt: d, id: { gt: cursor.id } }];
    }

    const rows = await prisma.comment.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      include: commentAuthorInclude,
    });
    const page = rows.slice(0, limit);
    const liked = await likedSet(req.user?.id, page.map((c) => c.id));
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ v: last.createdAt.toISOString(), id: last.id })
        : null;
    return { items: page.map((c) => toComment(c, liked.has(c.id))), nextCursor };
  });

  // Create a comment or a reply (one nesting level).
  app.post(
    '/videos/:id/comments',
    { ...mutationLimit, preHandler: [app.authenticate] },
    async (req, reply) => {
      const { id } = IdParam.parse(req.params);
      const body = CreateSchema.parse(req.body);
      await loadVisibleVideo(id, req.user!.id);

      const parentId = body.parentId ?? null;
      if (parentId) {
        const parent = await prisma.comment.findUnique({
          where: { id: parentId },
          select: { videoId: true, parentId: true },
        });
        if (!parent || parent.videoId !== id || parent.parentId !== null) {
          throw badRequest('parentId must be a top-level comment on this video');
        }
      }

      // Event row first, counters last, one transaction (never read-modify-write).
      const created = await prisma.$transaction(async (tx) => {
        const c = await tx.comment.create({
          data: { id: newId(), videoId: id, authorId: req.user!.id, parentId, text: body.text },
          include: commentAuthorInclude,
        });
        if (parentId) {
          await tx.comment.update({
            where: { id: parentId },
            data: { replyCount: { increment: 1 } },
          });
        }
        await tx.video.update({ where: { id }, data: { commentCount: { increment: 1 } } });
        return c;
      }, SHORT_TRANSACTION);
      return reply.status(201).send({ comment: toComment(created, false) });
    },
  );

  // Edit own comment (author only); marks it edited.
  app.patch('/comments/:id', { ...mutationLimit, preHandler: [app.authenticate] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const { text } = z.object({ text: TextSchema }).parse(req.body);
    const existing = await loadVisibleComment(id, req.user!.id);
    if (existing.authorId !== req.user!.id) throw forbidden('Only the author can edit a comment');

    const updated = await prisma.comment.update({
      where: { id },
      data: { text, edited: true },
      include: commentAuthorInclude,
    });
    const myLike = Boolean(
      await prisma.commentLike.findUnique({
        where: { userId_commentId: { userId: req.user!.id, commentId: id } },
        select: { userId: true },
      }),
    );
    return { comment: toComment(updated, myLike) };
  });

  // Delete: comment author or the owner of the comment's video.
  app.delete(
    '/comments/:id',
    { ...mutationLimit, preHandler: [app.authenticate] },
    async (req, reply) => {
      const { id } = IdParam.parse(req.params);
      const comment = await loadVisibleComment(id, req.user!.id);
      const isAuthor = comment.authorId === req.user!.id;
      const isVideoOwner = comment.video.ownerId === req.user!.id;
      if (!isAuthor && !isVideoOwner) {
        throw forbidden('Only the author or the video owner can delete a comment');
      }

      try {
        if (comment.parentId === null) {
          // Replies go with the parent (FK cascade). Their number is not read
          // ahead of time: a reply posted while this request is in flight
          // would leave the counter off by one forever. Instead the video's
          // counter is recomputed from the surviving rows inside the same
          // transaction, which also heals any earlier drift. The video row is
          // locked first: every comment create increments that row, so under
          // READ COMMITTED each concurrent create is either committed before
          // the recount (and counted by it) or still waiting on the lock (and
          // increments after us) — none is lost.
          await prisma.$transaction(async (tx) => {
            await lockRowForUpdate(tx, 'Video', comment.videoId);
            await tx.comment.delete({ where: { id } });
            await tx.$executeRaw`
              UPDATE "Video"
              SET "commentCount" = (SELECT COUNT(*) FROM "Comment" WHERE "videoId" = ${comment.videoId})
              WHERE "id" = ${comment.videoId}
            `;
          }, SHORT_TRANSACTION);
        } else {
          await prisma.$transaction([
            prisma.comment.delete({ where: { id } }),
            prisma.comment.update({
              where: { id: comment.parentId },
              data: { replyCount: { decrement: 1 } },
            }),
            prisma.video.update({
              where: { id: comment.videoId },
              data: { commentCount: { decrement: 1 } },
            }),
          ]);
        }
      } catch (err) {
        // Lost a race with another delete (own or cascading parent delete).
        if (isRecordNotFound(err)) throw notFound('Comment not found');
        throw err;
      }
      return reply.status(204).send();
    },
  );

  // Idempotent like toggle; counter moves only on an actual state change.
  app.put('/comments/:id/like', { ...mutationLimit, preHandler: [app.authenticate] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const { liked } = z.object({ liked: z.boolean() }).parse(req.body);
    const userId = req.user!.id;
    const comment = await loadVisibleComment(id, userId);

    let likeCount = comment.likeCount;
    if (liked) {
      try {
        const [, updated] = await prisma.$transaction([
          prisma.commentLike.create({ data: { userId, commentId: id } }),
          prisma.comment.update({ where: { id }, data: { likeCount: { increment: 1 } } }),
        ]);
        likeCount = updated.likeCount;
      } catch (err) {
        // Unique violation → already liked (concurrent or repeated PUT): no
        // state change, keep the current count.
        if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
          throw err;
        }
      }
    } else {
      const updated = await prisma.$transaction(async (tx) => {
        const deleted = await tx.commentLike.deleteMany({ where: { userId, commentId: id } });
        if (deleted.count === 0) return null; // was not liked — nothing to decrement
        return tx.comment.update({ where: { id }, data: { likeCount: { decrement: 1 } } });
      }, SHORT_TRANSACTION);
      if (updated) likeCount = updated.likeCount;
    }
    return { myLike: liked, likeCount };
  });
}
