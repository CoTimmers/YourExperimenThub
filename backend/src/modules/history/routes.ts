import type { FastifyInstance } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { isTest } from '../../config.js';
import { clampLimit, decodeCursor, encodeCursor } from '../../lib/pagination.js';
import { toVideoCard } from '../videos/serialize.js';
import { cursorDate, ListQuerySchema, VIDEO_OWNER_SELECT } from '../channels/routes.js';

// Contract: mutations are limited to 60/min/user (per replica); off in tests.
const writeLimit = isTest ? {} : { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

export default async function historyRoutes(app: FastifyInstance) {
  // Watch history, most recent first: (watchedAt, videoId) desc keyset over
  // the WatchHistory rows. History rows are written solely by
  // POST /videos/:id/view (single history write path).
  app.get('/history', { preHandler: [app.authenticate] }, async (req) => {
    const query = ListQuerySchema.parse(req.query);
    const me = req.user!.id;
    const limit = clampLimit(query.limit);
    const cur = decodeCursor(query.cursor);

    const rows = await prisma.watchHistory.findMany({
      where: {
        userId: me,
        // Visibility convention: silently drop rows whose video went private
        // and is not mine. Unlisted stays — watching it was direct-link
        // access. Deleted videos cascade their history rows away.
        video: { OR: [{ visibility: { not: 'private' } }, { ownerId: me }] },
        ...(cur
          ? {
              OR: [
                { watchedAt: { lt: cursorDate(cur.v) } },
                { watchedAt: cursorDate(cur.v), videoId: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ watchedAt: 'desc' }, { videoId: 'desc' }],
      take: limit + 1,
      include: { video: { include: { owner: { select: VIDEO_OWNER_SELECT } } } },
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ v: last.watchedAt.toISOString(), id: last.videoId })
        : null;
    return {
      // Private-and-mine cards get a ?t= media token on the thumbnail URL —
      // toVideoCard mints it from ownerId, which the visibility filter above
      // guarantees is the requesting user for any private row.
      items: page.map((h) => ({ ...toVideoCard(h.video), watchedAt: h.watchedAt })),
      nextCursor,
    };
  });

  app.delete('/history', { ...writeLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    await prisma.watchHistory.deleteMany({ where: { userId: req.user!.id } });
    return reply.status(204).send();
  });
}
