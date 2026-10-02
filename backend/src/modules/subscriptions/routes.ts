import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { clampLimit, cursorDate, decodeCursor, encodeCursor } from '../../lib/pagination.js';
import { mutationLimit } from '../../lib/rate-limits.js';
import { HandleParamsSchema, ListQuerySchema } from '../../lib/schemas.js';
import { CARD_OWNER_SELECT, PUBLIC_CHANNEL_ACCOUNT } from '../../lib/videos.js';
import { toVideoCard } from '../videos/serialize.js';

const SubscribeSchema = z.object({ subscribed: z.boolean() });

export default async function subscriptionRoutes(app: FastifyInstance) {
  // PUT is idempotent set-to-desired-state; the counter moves only when the
  // subscription row actually changes, atomically in the same transaction
  // (event row first, counter update last — never read-modify-write).
  app.put('/subscriptions/:handle', { ...mutationLimit, preHandler: [app.authenticate] }, async (req) => {
    const { handle } = HandleParamsSchema.parse(req.params);
    const { subscribed: wanted } = SubscribeSchema.parse(req.body);
    const me = req.user!.id;

    // Participant accounts have no channel to subscribe to.
    const target = await prisma.user.findFirst({
      where: { handle, ...PUBLIC_CHANNEL_ACCOUNT },
      select: { id: true, subscriberCount: true },
    });
    if (!target) throw notFound('Channel not found');
    if (target.id === me) throw badRequest('Cannot subscribe to your own channel');

    const key = { subscriberId: me, channelId: target.id };

    if (wanted) {
      let updated: { subscriberCount: number } | null = null;
      try {
        updated = await prisma.$transaction(async (tx) => {
          const existing = await tx.subscription.findUnique({
            where: { subscriberId_channelId: key },
            select: { subscriberId: true },
          });
          if (existing) return null; // already subscribed — no state change, no counter touch
          await tx.subscription.create({ data: key });
          return tx.user.update({
            where: { id: target.id },
            data: { subscriberCount: { increment: 1 } },
            select: { subscriberCount: true },
          });
        }, SHORT_TRANSACTION);
      } catch (err) {
        // Unique violation → concurrent duplicate subscribe: the other request
        // won; treat as already-subscribed, counter untouched.
        if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
          throw err;
        }
      }
      return { subscribed: true, subscriberCount: updated?.subscriberCount ?? target.subscriberCount };
    }

    const updated = await prisma.$transaction(async (tx) => {
      const removed = await tx.subscription.deleteMany({ where: key });
      if (removed.count === 0) return null; // was not subscribed — no counter touch
      return tx.user.update({
        where: { id: target.id },
        data: { subscriberCount: { decrement: 1 } },
        select: { subscriberCount: true },
      });
    }, SHORT_TRANSACTION);
    return { subscribed: false, subscriberCount: updated?.subscriberCount ?? target.subscriberCount };
  });

  // Channels I subscribe to, newest subscription first: (createdAt, channelId)
  // desc keyset over the Subscription rows themselves. Only researcher channels
  // can be subscribed to (PUT above).
  app.get('/subscriptions', { preHandler: [app.authenticate] }, async (req) => {
    const query = ListQuerySchema.parse(req.query);
    const limit = clampLimit(query.limit);
    const cur = decodeCursor(query.cursor);

    const rows = await prisma.subscription.findMany({
      where: {
        subscriberId: req.user!.id,
        ...(cur
          ? {
              OR: [
                { createdAt: { lt: cursorDate(cur.v) } },
                { createdAt: cursorDate(cur.v), channelId: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { channelId: 'desc' }],
      take: limit + 1,
      include: {
        channel: {
          select: { id: true, handle: true, displayName: true, avatarColor: true, subscriberCount: true },
        },
      },
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ v: last.createdAt.toISOString(), id: last.channelId })
        : null;
    return { items: page.map((s) => s.channel), nextCursor };
  });

  // Latest public videos from subscribed channels, `latest` keyset.
  app.get('/subscriptions/feed', { preHandler: [app.authenticate] }, async (req) => {
    const query = ListQuerySchema.parse(req.query);
    const limit = clampLimit(query.limit);
    const cur = decodeCursor(query.cursor);
    // Validate the cursor before the empty-subscriptions shortcut below.
    const before = cur ? cursorDate(cur.v) : null;

    const subs = await prisma.subscription.findMany({
      where: { subscriberId: req.user!.id },
      select: { channelId: true },
    });
    if (subs.length === 0) return { items: [], nextCursor: null };

    const rows = await prisma.video.findMany({
      where: {
        ownerId: { in: subs.map((s) => s.channelId) },
        visibility: 'public',
        ...(cur && before
          ? {
              OR: [
                { publishedAt: { lt: before } },
                { publishedAt: before, id: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: { owner: { select: CARD_OWNER_SELECT } },
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ v: last.publishedAt.toISOString(), id: last.id })
        : null;
    return { items: page.map((v) => toVideoCard(v)), nextCursor };
  });
}
