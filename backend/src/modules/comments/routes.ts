import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { newId } from '../../lib/ids.js';
import { isTest } from '../../config.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import { clampLimit, decodeCursor, encodeCursor } from '../../lib/pagination.js';
import { commentAuthorInclude, toComment } from './serialize.js';

const IdParam = z.object({ id: z.string().min(1).max(100) });

const TextSchema = z.string().trim().min(1, 'Comment text required').max(2000);

const CreateSchema = z.object({
  text: TextSchema,
  parentId: z.string().min(1).max(100).nullish(),
});

const ListQuerySchema = z.object({
  sort: z.enum(['top', 'new']).default('top'),
  limit: z.string().optional(),
  cursor: z.string().optional(),
});

const RepliesQuerySchema = z.object({
  limit: z.string().optional(),
  cursor: z.string().optional(),
});

// Contract: mutations are limited to 60/min/user (per replica); disabled under test.
const mutLimit = isTest ? {} : { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

// Cursor sort values arrive as `string | number`; coerce per keyset and reject
// cursors that don't fit the requested sort.
function cursorNumber(v: string | number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw badRequest('Invalid cursor');
  return n;
}

function cursorDate(v: string | number): Date {
  const d = new Date(typeof v === 'number' ? v : String(v));
  if (Number.isNaN(d.getTime())) throw badRequest('Invalid cursor');
  return d;
}

// Visibility convention (API-CONTRACT.md): private videos 404 for everyone but
// the owner — existence is never revealed. Unlisted allows comment access by
// direct link.
async function loadVisibleVideo(videoId: string, userId: string | undefined) {
  const video = await prisma.video.findUnique({
    where: { id: videoId },
    select: { id: true, ownerId: true, visibility: true },
  });
  if (!video || (video.visibility === 'private' && video.ownerId !== userId)) {
    throw notFound('Video not found');
  }
  return video;
}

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

export default async function commentRoutes(app: FastifyInstance) {
  // Top-level comments of a video; sort=top (likeCount,id) | new (createdAt,id), both desc.
  app.get('/videos/:id/comments', { preHandler: [app.optionalAuth] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const query = ListQuerySchema.parse(req.query);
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
    const query = RepliesQuerySchema.parse(req.query);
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
    { ...mutLimit, preHandler: [app.authenticate] },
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
      });
      return reply.status(201).send({ comment: toComment(created, false) });
    },
  );

  // Edit own comment (author only); marks it edited.
  app.patch('/comments/:id', { ...mutLimit, preHandler: [app.authenticate] }, async (req) => {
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
    { ...mutLimit, preHandler: [app.authenticate] },
    async (req, reply) => {
      const { id } = IdParam.parse(req.params);
      const comment = await loadVisibleComment(id, req.user!.id);
      const isAuthor = comment.authorId === req.user!.id;
      const isVideoOwner = comment.video.ownerId === req.user!.id;
      if (!isAuthor && !isVideoOwner) {
        throw forbidden('Only the author or the video owner can delete a comment');
      }

      if (comment.parentId === null) {
        // Replies are removed by FK cascade; the video counter loses them too.
        await prisma.$transaction([
          prisma.comment.delete({ where: { id } }),
          prisma.video.update({
            where: { id: comment.videoId },
            data: { commentCount: { decrement: 1 + comment.replyCount } },
          }),
        ]);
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
      return reply.status(204).send();
    },
  );

  // Idempotent like toggle; counter moves only on an actual state change.
  app.put('/comments/:id/like', { ...mutLimit, preHandler: [app.authenticate] }, async (req) => {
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
      });
      if (updated) likeCount = updated.likeCount;
    }
    return { myLike: liked, likeCount };
  });
}
