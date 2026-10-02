import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { requireConfirmedEmail, requireResearcher } from '../../lib/authz.js';
import { isTest } from '../../config.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { decodeCursor, encodeCursor } from '../../lib/pagination.js';
import { prisma } from '../../lib/prisma.js';
import {
  MAX_PYTHON_FILTER_CODE_LENGTH,
  PythonRecommenderClientError,
  validatePythonFilter,
} from './python-filter-client.js';

export const PUBLISHED_ALGORITHM_CONTRACT_VERSION = 'candidate-context-v1' as const;
const publishLimit = isTest
  ? {}
  : { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } };
const MAX_PUBLICATIONS_PER_RESEARCHER = 50;
const MAX_VERSIONS_PER_PUBLICATION = 100;

export const PublishedAlgorithmSnapshotSchema = z.object({
  publicationId: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(160),
  version: z.number().int().min(1).max(1_000_000),
  authorDisplayName: z.string().trim().min(1).max(160),
  description: z.string().max(5_000),
  source: z.string().max(MAX_PYTHON_FILTER_CODE_LENGTH),
  contractVersion: z.literal(PUBLISHED_ALGORITHM_CONTRACT_VERSION),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export type PublishedAlgorithmSnapshot = z.infer<typeof PublishedAlgorithmSnapshotSchema>;

export const PublishAlgorithmSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(5_000).default(''),
  source: z.string().min(1).max(MAX_PYTHON_FILTER_CODE_LENGTH),
}).strict();

const IdParam = z.object({ id: z.string().trim().min(1).max(120) });
const DetailQuery = z.object({
  version: z.coerce.number().int().min(1).max(1_000_000).optional(),
});
const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(500).optional(),
});

type PublicationWithLatest = Awaited<ReturnType<typeof loadPublications>>[number];

function checksum(source: string): string {
  return createHash('sha256').update(source, 'utf8').digest('hex');
}

function isPrismaConflict(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2002');
}

async function validatePublishedSource(source: string): Promise<void> {
  try {
    const result = await validatePythonFilter({ stage: 'algorithm', source, samples: [] });
    if (!result.valid) throw badRequest(result.error ?? 'Invalid Python recommender algorithm');
  } catch (error) {
    if (error instanceof AppError) throw error;
    const reason = error instanceof PythonRecommenderClientError
      ? error.message
      : 'The Python recommender service could not validate the source';
    throw new AppError(503, 'PYTHON_RECOMMENDER_UNAVAILABLE', reason);
  }
}

function versionToSnapshot(version: {
  publicationId: string;
  name: string;
  version: number;
  authorDisplayName: string;
  description: string;
  source: string;
  contractVersion: string;
  checksum: string;
}): PublishedAlgorithmSnapshot {
  return {
    publicationId: version.publicationId,
    name: version.name,
    version: version.version,
    authorDisplayName: version.authorDisplayName,
    description: version.description,
    source: version.source,
    contractVersion: PUBLISHED_ALGORITHM_CONTRACT_VERSION,
    checksum: version.checksum,
  };
}

function publicSummary(publication: PublicationWithLatest, requesterId?: string) {
  const latest = publication.versions[0]!;
  return {
    id: publication.id,
    name: latest.name,
    description: latest.description,
    version: latest.version,
    authorDisplayName: latest.authorDisplayName,
    ownedByMe: publication.ownerId === requesterId,
    isOwner: publication.ownerId === requesterId,
    contractVersion: PUBLISHED_ALGORITHM_CONTRACT_VERSION,
    createdAt: publication.createdAt.toISOString(),
    updatedAt: publication.updatedAt.toISOString(),
  };
}

function publicDetail(publication: {
  id: string;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
}, version: Parameters<typeof versionToSnapshot>[0], requesterId?: string) {
  const snapshot = versionToSnapshot(version);
  return {
    id: publication.id,
    name: snapshot.name,
    description: snapshot.description,
    version: snapshot.version,
    authorDisplayName: snapshot.authorDisplayName,
    ownedByMe: publication.ownerId === requesterId,
    isOwner: publication.ownerId === requesterId,
    contractVersion: snapshot.contractVersion,
    createdAt: publication.createdAt.toISOString(),
    updatedAt: publication.updatedAt.toISOString(),
    source: snapshot.source,
    checksum: snapshot.checksum,
  };
}

/**
 * One keyset page of the catalog, newest first on the immutable
 * `(createdAt, id)` (an update never moves a publication across pages); one
 * extra row tells whether more follow.
 */
async function loadPublications(limit: number, rawCursor?: string) {
  const cursor = decodeCursor(rawCursor);
  const after = cursor ? new Date(cursor.v) : null;
  if (after && Number.isNaN(after.getTime())) throw badRequest('Invalid cursor');
  return prisma.publishedRecommenderAlgorithm.findMany({
    where: {
      published: true,
      ...(after && cursor ? { OR: [{ createdAt: { lt: after } }, { createdAt: after, id: { lt: cursor.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    include: {
      versions: { orderBy: { version: 'desc' }, take: 1 },
    },
  });
}

/**
 * The stored snapshots (jsonb array). Rows written before a snapshot field
 * existed fail the strict schema and read as no snapshots, as before.
 */
export function parsePublishedAlgorithmSnapshots(stored: Prisma.JsonValue): PublishedAlgorithmSnapshot[] {
  const result = z.array(PublishedAlgorithmSnapshotSchema).max(20).safeParse(stored);
  return result.success ? result.data : [];
}

export function publishedAlgorithmArmId(publicationId: string): string {
  return `published:${publicationId}`;
}

/** Resolve every client reference to the immutable server record. Client source,
 * author, checksum, name and description are never trusted. An unpublished
 * version may only survive an edit when it is already the experiment snapshot. */
export async function resolvePublishedAlgorithmSnapshots(
  requested: readonly PublishedAlgorithmSnapshot[],
  existingStored: Prisma.JsonValue = [],
): Promise<PublishedAlgorithmSnapshot[]> {
  const existing = new Map<string, PublishedAlgorithmSnapshot>(
    parsePublishedAlgorithmSnapshots(existingStored)
      .map((snapshot) => [`${snapshot.publicationId}:${snapshot.version}`, snapshot] as const),
  );
  const seen = new Set<string>();
  const resolved: PublishedAlgorithmSnapshot[] = [];
  for (const reference of requested) {
    if (seen.has(reference.publicationId)) {
      throw badRequest('Each published algorithm can only be selected once per experiment');
    }
    seen.add(reference.publicationId);
    const publication = await prisma.publishedRecommenderAlgorithm.findUnique({
      where: { id: reference.publicationId },
      include: {
        versions: { where: { version: reference.version }, take: 1 },
      },
    });
    const version = publication?.versions[0];
    if (!publication || !version) throw badRequest('A selected published algorithm version no longer exists');
    const key = `${publication.id}:${version.version}`;
    if (!publication.published && !existing.has(key)) {
      throw badRequest('A selected published algorithm is no longer public');
    }
    resolved.push(versionToSnapshot(version));
  }
  return resolved;
}

export default async function publishedAlgorithmRoutes(app: FastifyInstance) {
  app.get('/research/published-algorithms', { preHandler: [app.optionalAuth] }, async (req) => {
    const { limit, cursor } = ListQuery.parse(req.query ?? {});
    const rows = await loadPublications(limit, cursor);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => publicSummary(row, req.user?.id)),
      nextCursor: rows.length > limit && last ? encodeCursor({ v: last.createdAt.toISOString(), id: last.id }) : null,
    };
  });

  app.get('/research/published-algorithms/:id', { preHandler: [app.optionalAuth] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const { version } = DetailQuery.parse(req.query ?? {});
    const publication = await prisma.publishedRecommenderAlgorithm.findFirst({
      where: { id, published: true },
      include: {
        versions: {
          ...(version ? { where: { version } } : {}),
          orderBy: { version: 'desc' },
          take: 1,
        },
      },
    });
    const selected = publication?.versions[0];
    if (!publication || !selected) throw notFound('Published algorithm not found');
    return { algorithm: publicDetail(publication, selected, req.user?.id) };
  });

  app.post(
    '/research/published-algorithms',
    { ...publishLimit, preHandler: [app.authenticate], bodyLimit: 256 * 1024 },
    async (req, reply) => {
      requireResearcher(req);
      // A public listing: a confirmed address, like publishing a study.
      requireConfirmedEmail(req);
      const body = PublishAlgorithmSchema.parse(req.body);
      const existing = body.id
        ? await prisma.publishedRecommenderAlgorithm.findUnique({ where: { id: body.id } })
        : null;
      if (body.id && (!existing || existing.ownerId !== req.user!.id)) {
        throw notFound('Published algorithm not found');
      }
      if (existing && existing.latestVersion >= MAX_VERSIONS_PER_PUBLICATION) {
        throw conflict(`A publication supports at most ${MAX_VERSIONS_PER_PUBLICATION} immutable versions`);
      }
      if (!existing) {
        const publicationCount = await prisma.publishedRecommenderAlgorithm.count({
          where: { ownerId: req.user!.id },
        });
        if (publicationCount >= MAX_PUBLICATIONS_PER_RESEARCHER) {
          throw conflict(`A researcher may publish at most ${MAX_PUBLICATIONS_PER_RESEARCHER} algorithms`);
        }
      }
      await validatePublishedSource(body.source);
      const author = await prisma.user.findUnique({
        where: { id: req.user!.id },
        select: { displayName: true },
      });
      if (!author) throw notFound('Researcher account not found');

      if (!existing) {
        const id = `published-${randomUUID()}`;
        const created = await prisma.publishedRecommenderAlgorithm.create({
          data: {
            id,
            ownerId: req.user!.id,
            name: body.name,
            description: body.description,
            contractVersion: PUBLISHED_ALGORITHM_CONTRACT_VERSION,
            latestVersion: 1,
            published: true,
            versions: {
              create: {
                version: 1,
                name: body.name,
                description: body.description,
                authorDisplayName: author.displayName,
                source: body.source,
                checksum: checksum(body.source),
                contractVersion: PUBLISHED_ALGORITHM_CONTRACT_VERSION,
              },
            },
          },
          include: { versions: true },
        });
        return reply.status(201).send({ algorithm: publicDetail(created, created.versions[0]!, req.user!.id) });
      }

      const nextVersion = existing.latestVersion + 1;
      try {
        const updated = await prisma.$transaction(async (tx) => {
          const claimed = await tx.publishedRecommenderAlgorithm.updateMany({
            where: {
              id: existing.id,
              ownerId: req.user!.id,
              latestVersion: existing.latestVersion,
            },
            data: {
              name: body.name,
              description: body.description,
              latestVersion: nextVersion,
              published: true,
            },
          });
          if (claimed.count !== 1) throw conflict('A newer algorithm version was published; refresh and try again');
          const version = await tx.publishedRecommenderAlgorithmVersion.create({
            data: {
              publicationId: existing.id,
              version: nextVersion,
              name: body.name,
              description: body.description,
              authorDisplayName: author.displayName,
              source: body.source,
              checksum: checksum(body.source),
              contractVersion: PUBLISHED_ALGORITHM_CONTRACT_VERSION,
            },
          });
          const publication = await tx.publishedRecommenderAlgorithm.findUniqueOrThrow({
            where: { id: existing.id },
          });
          return { publication, version };
        }, { maxWait: 5_000, timeout: 15_000 });
        return reply.status(201).send({ algorithm: publicDetail(updated.publication, updated.version, req.user!.id) });
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (isPrismaConflict(error)) throw conflict('A newer algorithm version was published; refresh and try again');
        throw error;
      }
    },
  );

  app.delete(
    '/research/published-algorithms/:id',
    { preHandler: [app.authenticate] },
    async (req, reply) => {
      requireResearcher(req);
      const { id } = IdParam.parse(req.params);
      const result = await prisma.publishedRecommenderAlgorithm.updateMany({
        where: { id, ownerId: req.user!.id, published: true },
        data: { published: false },
      });
      if (result.count !== 1) throw notFound('Published algorithm not found');
      return reply.status(204).send();
    },
  );
}
