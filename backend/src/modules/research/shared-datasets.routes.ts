import type { FastifyInstance } from 'fastify';
import { notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { IdParam, PageQuery } from './schemas.js';
import { anonymizeDatabase, includeDatabase, toDatabase, toPublicSharedExperiment } from './serializers.js';
import { pageOf, updatedAtCursorWhere } from './helpers.js';

// Public, anonymized datasets of published experiments that opted in.

export default async function sharedDatasetsRoutes(app: FastifyInstance) {
  app.get('/research/shared-datasets', async (req) => {
    const query = PageQuery.parse(req.query ?? {});
    const rows = await prisma.researchExperiment.findMany({
      where: { shareData: true, status: 'published', ...updatedAtCursorWhere(query.cursor) },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      include: {
        owner: { select: { displayName: true } },
        _count: { select: { videos: true, users: true, interactions: true, algorithmRows: true } },
      },
    });
    const page = pageOf(rows, query.limit);
    return {
      items: page.items.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        ownerDisplayName: row.owner.displayName,
        datasetName: row.datasetName,
        videoFormat: row.videoFormat,
        participantCount: row.participantCount,
        videoCount: row._count.videos,
        userCount: row._count.users,
        interactionCount: row._count.interactions,
        algorithmCount: row._count.algorithmRows,
        updatedAt: row.updatedAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: page.nextCursor,
    };
  });
  app.get('/research/shared-datasets/:id/database', async (req) => {
    const { id } = IdParam.parse(req.params);
    const row = await prisma.researchExperiment.findFirst({
      where: { id, shareData: true, status: 'published' },
      include: includeDatabase,
    });
    if (!row) throw notFound('Shared dataset not found');
    return { experiment: toPublicSharedExperiment(row), database: anonymizeDatabase(toDatabase(row)) };
  });
}
