import type { FastifyInstance } from 'fastify';
import type { User } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { isTest } from '../../config.js';
import { badRequest, notFound, unauthorized } from '../../lib/errors.js';
import { toPublicChannel } from '../../lib/serialize.js';
import { clampLimit, decodeCursor, encodeCursor } from '../../lib/pagination.js';
import { toVideoCard } from '../videos/serialize.js';

// ---------------------------------------------------------------------------
// Shared helpers (also imported by modules/subscriptions and modules/history).
// Card serialization itself lives in modules/videos/serialize.ts (the single
// owner of the API-CONTRACT.md video shapes).
// ---------------------------------------------------------------------------

export const VIDEO_OWNER_SELECT = {
  id: true,
  handle: true,
  displayName: true,
  avatarColor: true,
} as const;

// Recency keysets encode the sort value as an ISO string; reject tampered
// cursors that don't decode to a valid date.
export function cursorDate(v: string | number): Date {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw badRequest('Invalid cursor');
  return d;
}

export const ListQuerySchema = z.object({
  limit: z.coerce.number().optional(),
  cursor: z.string().max(512).optional(),
});

export const HandleParamsSchema = z.object({
  handle: z.string().trim().toLowerCase().min(1).max(64),
});

// ---------------------------------------------------------------------------
// Channel routes
// ---------------------------------------------------------------------------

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

// Contract: mutations are limited to 60/min/user (per replica); off in tests.
const writeLimit = isTest ? {} : { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

export default async function channelRoutes(app: FastifyInstance) {
  app.get('/channels/:handle', { preHandler: [app.optionalAuth] }, async (req) => {
    const { handle } = HandleParamsSchema.parse(req.params);
    const user = await prisma.user.findUnique({ where: { handle } });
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
    const channel = await prisma.user.findUnique({ where: { handle }, select: { id: true } });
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
      include: { owner: { select: VIDEO_OWNER_SELECT } },
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ v: last.publishedAt.toISOString(), id: last.id })
        : null;
    return { items: page.map((v) => toVideoCard(v)), nextCursor };
  });

  app.patch('/channels/me', { ...writeLimit, preHandler: [app.authenticate] }, async (req) => {
    const body = UpdateChannelSchema.parse(req.body);
    const data: { displayName?: string; description?: string } = {};
    if (body.displayName !== undefined) data.displayName = body.displayName;
    if (body.description !== undefined) data.description = body.description;
    const user = await prisma.user
      .update({ where: { id: req.user!.id }, data })
      .catch(() => {
        // Token outlived the account (deleted user).
        throw unauthorized();
      });
    const videoCount = await prisma.video.count({
      where: { ownerId: user.id, visibility: 'public' },
    });
    return { channel: toChannel(user, videoCount, false) };
  });
}
