import type { FastifyInstance } from 'fastify';
import { Prisma, type User } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { syncPlatformVideoCopies } from '../research/platform-video-copies.js';
import { notFound, unauthorized } from '../../lib/errors.js';
import { toPublicChannel } from '../../lib/serialize.js';
import { clampLimit, cursorDate, decodeCursor, encodeCursor } from '../../lib/pagination.js';
import { mutationLimit } from '../../lib/rate-limits.js';
import { HandleParamsSchema, ListQuerySchema } from '../../lib/schemas.js';
import { CARD_OWNER_SELECT, PUBLIC_CHANNEL_ACCOUNT } from '../../lib/videos.js';
import { toVideoCard } from '../videos/serialize.js';

type ChannelUser = Pick<
  User,
  'id' | 'handle' | 'displayName' | 'avatarColor' | 'description' | 'subscriberCount' | 'createdAt'
>;

function toChannel(u: ChannelUser, videoCount: number, isSubscribed: boolean) {
  return {
    ...toPublicChannel(u),
    description: u.description,
    subscriberCount: u.subscriberCount,
    videoCount,
    isSubscribed,
    createdAt: u.createdAt,
  };
}

const UpdateChannelSchema = z.object({
  displayName: z.string().trim().min(1).max(50).optional(),
  description: z.string().max(1000).optional(),
});

export default async function channelRoutes(app: FastifyInstance) {
  app.get('/channels/:handle', { preHandler: [app.optionalAuth] }, async (req) => {
    const { handle } = HandleParamsSchema.parse(req.params);
    const user = await prisma.user.findFirst({ where: { handle, ...PUBLIC_CHANNEL_ACCOUNT } });
    if (!user) throw notFound('Channel not found');
    const [videoCount, sub] = await Promise.all([
      prisma.video.count({ where: { ownerId: user.id, visibility: 'public' } }),
      req.user
        ? prisma.subscription.findUnique({
            where: { subscriberId_channelId: { subscriberId: req.user.id, channelId: user.id } },
            select: { subscriberId: true },
          })
        : Promise.resolve(null),
    ]);
    return { channel: toChannel(user, videoCount, sub !== null) };
  });

  app.get('/channels/:handle/videos', { preHandler: [app.optionalAuth] }, async (req) => {
    const { handle } = HandleParamsSchema.parse(req.params);
    const query = ListQuerySchema.parse(req.query);
    const channel = await prisma.user.findFirst({ where: { handle, ...PUBLIC_CHANNEL_ACCOUNT }, select: { id: true } });
    if (!channel) throw notFound('Channel not found');

    const limit = clampLimit(query.limit);
    const cur = decodeCursor(query.cursor);
    // Channel listings show public videos only (unlisted/private excluded).
    const rows = await prisma.video.findMany({
      where: {
        ownerId: channel.id,
        visibility: 'public',
        ...(cur
          ? {
              OR: [
                { publishedAt: { lt: cursorDate(cur.v) } },
                { publishedAt: cursorDate(cur.v), id: { lt: cur.id } },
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

  app.patch('/channels/me', { ...mutationLimit, preHandler: [app.authenticate] }, async (req) => {
    const body = UpdateChannelSchema.parse(req.body);
    const data: { displayName?: string; description?: string } = {};
    if (body.displayName !== undefined) data.displayName = body.displayName;
    if (body.description !== undefined) data.description = body.description;
    const user = await prisma
      .$transaction(async (tx) => {
        const updated = await tx.user.update({ where: { id: req.user!.id }, data });
        // The display name is the channel name studies copy for this account's videos.
        if (data.displayName !== undefined) await syncPlatformVideoCopies(tx, { ownerId: updated.id });
        return updated;
      }, SHORT_TRANSACTION)
      .catch((err: unknown) => {
        // P2025: the token outlived the account (deleted user). Anything else
        // (e.g. a database outage) must surface as a 500, not a 401.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
          throw unauthorized();
        }
        throw err;
      });
    const videoCount = await prisma.video.count({
      where: { ownerId: user.id, visibility: 'public' },
    });
    return { channel: toChannel(user, videoCount, false) };
  });
}
