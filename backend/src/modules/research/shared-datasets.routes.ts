import type { FastifyInstance } from 'fastify';
import { requireResearcher } from '../../lib/authz.js';
import { notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import {
  IdParam,
  PageQuery,
  SHARED_RESEARCH_TABLES,
  SharedExportQuery,
  SharedTableParams,
  TablePageQuery,
  type SharedResearchTable,
} from './schemas.js';
import {
  algorithmRowPayload,
  feedbackQuestionPayload,
  publicDatabaseExperimentPayload,
  sharedVideoSummary,
  toSharedExperiment,
  videoSummarySelect,
} from './serializers.js';
import {
  SHARED_TABLE_COLUMNS,
  attachmentName,
  countTable,
  csvChunks,
  exportFileTimestamp,
  exportStream,
  jsonArrayChunks,
  readTablePage,
  sharedRowSerializer,
  studyExportMeta,
  studyJsonChunks,
  tableRows,
} from './tables.js';
import { pageOf, sharedDatasetExportLimit, sharedDatasetReadLimit, updatedAtCursorWhere } from './helpers.js';

// Anonymized datasets of published experiments that opted in (contract C15).
// Researcher accounts only; every payload is an explicit allow-list with
// stable keyed pseudonyms, and tables are paged or streamed like the owner's.

const sharedWhere = (id: string) => ({ id, shareData: true, status: 'published' as const });

async function sharedExperimentOrThrow(id: string) {
  const row = await prisma.researchExperiment.findFirst({
    where: sharedWhere(id),
    omit: { importedInteractions: true, metadata: true, userIds: true },
  });
  if (!row) throw notFound('Shared dataset not found');
  return row;
}

export default async function sharedDatasetsRoutes(app: FastifyInstance) {
  app.get('/research/shared-datasets', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const query = PageQuery.parse(req.query ?? {});
    const rows = await prisma.researchExperiment.findMany({
      where: { shareData: true, status: 'published', ...updatedAtCursorWhere(query.cursor) },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: {
        id: true,
        name: true,
        datasetName: true,
        videoFormat: true,
        participantCount: true,
        updatedAt: true,
        createdAt: true,
        owner: { select: { displayName: true } },
        _count: { select: { videos: true, users: true, interactions: true, algorithmRows: true } },
      },
    });
    const page = pageOf(rows, query.limit);
    return {
      // The study code is a participant credential for open studies: never listed.
      items: page.items.map((row) => ({
        id: row.id,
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

  app.get('/research/shared-datasets/:id/database', { ...sharedDatasetReadLimit, preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const row = await sharedExperimentOrThrow(id);
    const [videos, algorithms, questions, counts] = await Promise.all([
      prisma.researchExperimentVideo.findMany({
        where: { experimentId: id },
        orderBy: [{ position: 'asc' }, { videoId: 'asc' }],
        select: videoSummarySelect,
      }),
      prisma.researchExperimentAlgorithm.findMany({ where: { experimentId: id }, orderBy: { algorithmId: 'asc' } }),
      prisma.researchExperimentFeedbackQuestion.findMany({
        where: { experimentId: id },
        orderBy: [{ position: 'asc' }, { questionId: 'asc' }],
      }),
      Promise.all(['videos', 'users', 'interactions', 'questionnaireResponses'].map((table) =>
        countTable(table as SharedResearchTable, id))),
    ]);
    return {
      experiment: toSharedExperiment(row),
      database: {
        // The study code is a participant credential: never shared.
        experiment: publicDatabaseExperimentPayload(row, { includeCode: false }),
        videos: videos.map(sharedVideoSummary),
        algorithms: algorithms.map(algorithmRowPayload),
        feedbackQuestions: questions.map(feedbackQuestionPayload),
      },
      counts: {
        videos: counts[0]!,
        users: counts[1]!,
        interactions: counts[2]!,
        questionnaireResponses: counts[3]!,
      },
    };
  });

  app.get('/research/shared-datasets/:id/tables/:table', { ...sharedDatasetReadLimit, preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id, table } = SharedTableParams.parse(req.params);
    const query = TablePageQuery.parse(req.query ?? {});
    const row = await sharedExperimentOrThrow(id);
    return readTablePage(table, { experimentId: id, dataEpoch: row.dataEpoch, scope: 'shared' }, {
      limit: query.limit,
      ...(query.cursor ? { cursor: query.cursor } : {}),
      serialize: sharedRowSerializer(table, row),
      filter: { source: query.source },
    });
  });

  app.get('/research/shared-datasets/:id/export', { ...sharedDatasetExportLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const query = SharedExportQuery.parse(req.query ?? {});
    const row = await sharedExperimentOrThrow(id);
    const table = query.table;
    const generatedAt = new Date();
    const stamp = exportFileTimestamp(generatedAt);
    let chunks: AsyncIterable<string>;
    let filename: string;
    if (table) {
      const shared = { experimentId: id, dataEpoch: row.dataEpoch };
      const batches = tableRows(table, id, sharedRowSerializer(table, row), { source: query.source }, undefined, shared);
      chunks = query.format === 'csv' ? csvChunks(SHARED_TABLE_COLUMNS[table], batches) : jsonArrayChunks(batches);
      filename = attachmentName(['shared', id, table, ...(query.source ? [query.source] : []), stamp], query.format);
    } else {
      chunks = studyJsonChunks(
        studyExportMeta('shared', row, generatedAt),
        toSharedExperiment(row),
        SHARED_RESEARCH_TABLES.map((name) => ({
          name,
          batches: () => tableRows(name, id, sharedRowSerializer(name, row), {}, undefined, { experimentId: id, dataEpoch: row.dataEpoch }),
        })),
      );
      filename = attachmentName(['shared', id, stamp], 'json');
    }
    reply
      .header('content-type', query.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${filename}"`)
      .header('cache-control', 'no-store');
    return reply.send(exportStream(chunks));
  });
}
