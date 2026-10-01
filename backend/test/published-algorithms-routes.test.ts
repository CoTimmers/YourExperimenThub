import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface VersionRow {
  publicationId: string;
  version: number;
  name: string;
  description: string;
  authorDisplayName: string;
  source: string;
  checksum: string;
  contractVersion: string;
  createdAt: Date;
}

interface PublicationRow {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  contractVersion: string;
  latestVersion: number;
  published: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const state = vi.hoisted(() => ({
  publications: new Map<string, PublicationRow>(),
  versions: [] as VersionRow[],
  validate: vi.fn(async () => ({ valid: true, results: [] })),
}));

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  publishedRecommenderAlgorithm: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  publishedRecommenderAlgorithmVersion: { create: vi.fn() },
  $transaction: vi.fn(),
}));

vi.mock('../src/lib/prisma.js', () => ({ prisma: prismaMock }));
vi.mock('../src/modules/research/python-filter-client.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/modules/research/python-filter-client.js')>();
  return { ...original, validatePythonFilter: state.validate };
});

import errorPlugin from '../src/plugins/errors.js';
import publishedAlgorithmRoutes from '../src/modules/research/published-algorithms.js';

function versionsFor(publicationId: string): VersionRow[] {
  return state.versions
    .filter((version) => version.publicationId === publicationId)
    .sort((left, right) => right.version - left.version);
}

async function testApp() {
  const app = Fastify({ logger: false });
  await app.register(errorPlugin);
  app.decorate('authenticate', async (req) => {
    const type = req.headers['x-test-account'];
    if (type !== 'researcher' && type !== 'participant') throw new Error('test authentication required');
    req.user = { id: `${type}-1`, handle: type, accountType: type, authVersion: 0, emailVerified: true, isAdmin: false, termsAccepted: true };
  });
  app.decorate('optionalAuth', async (req) => {
    const type = req.headers['x-test-account'];
    if (type === 'researcher' || type === 'participant') {
      req.user = { id: `${type}-1`, handle: type, accountType: type, authVersion: 0, emailVerified: true, isAdmin: false, termsAccepted: true };
    }
  });
  await app.register(publishedAlgorithmRoutes, { prefix: '/api/v1' });
  return app;
}

beforeEach(() => {
  state.publications.clear();
  state.versions.length = 0;
  state.validate.mockClear();
  prismaMock.user.findUnique.mockResolvedValue({ displayName: 'Researcher One' });
  prismaMock.publishedRecommenderAlgorithm.count.mockImplementation(async ({ where }: any) =>
    [...state.publications.values()].filter((row) => row.ownerId === where.ownerId).length);
  prismaMock.publishedRecommenderAlgorithm.findUnique.mockImplementation(async ({ where, include }: any) => {
    const row = state.publications.get(where.id) ?? null;
    if (!row || !include) return row;
    const versions = versionsFor(row.id).filter((version) =>
      include.versions.where?.version ? version.version === include.versions.where.version : true);
    return { ...row, versions: versions.slice(0, include.versions.take ?? versions.length) };
  });
  prismaMock.publishedRecommenderAlgorithm.findUniqueOrThrow.mockImplementation(async ({ where }: any) => {
    const row = state.publications.get(where.id);
    if (!row) throw new Error('missing publication');
    return row;
  });
  prismaMock.publishedRecommenderAlgorithm.findMany.mockImplementation(async ({ take }: any) =>
    [...state.publications.values()]
      .filter((row) => row.published)
      .slice(0, take)
      .map((row) => ({ ...row, versions: versionsFor(row.id).slice(0, 1) })));
  prismaMock.publishedRecommenderAlgorithm.findFirst.mockImplementation(async ({ where, include }: any) => {
    const row = state.publications.get(where.id);
    if (!row || (where.published && !row.published)) return null;
    const versions = versionsFor(row.id).filter((version) =>
      include.versions.where?.version ? version.version === include.versions.where.version : true);
    return { ...row, versions: versions.slice(0, 1) };
  });
  prismaMock.publishedRecommenderAlgorithm.create.mockImplementation(async ({ data }: any) => {
    const now = new Date('2026-08-18T10:00:00.000Z');
    const row: PublicationRow = {
      id: data.id,
      ownerId: data.ownerId,
      name: data.name,
      description: data.description,
      contractVersion: data.contractVersion,
      latestVersion: 1,
      published: true,
      createdAt: now,
      updatedAt: now,
    };
    const version: VersionRow = {
      publicationId: row.id,
      version: 1,
      ...data.versions.create,
      createdAt: now,
    };
    state.publications.set(row.id, row);
    state.versions.push(version);
    return { ...row, versions: [version] };
  });
  prismaMock.publishedRecommenderAlgorithm.updateMany.mockImplementation(async ({ where, data }: any) => {
    const row = state.publications.get(where.id);
    if (!row || row.ownerId !== where.ownerId) return { count: 0 };
    if (where.latestVersion !== undefined && row.latestVersion !== where.latestVersion) return { count: 0 };
    if (where.published !== undefined && row.published !== where.published) return { count: 0 };
    Object.assign(row, data, { updatedAt: new Date('2026-08-18T11:00:00.000Z') });
    return { count: 1 };
  });
  prismaMock.publishedRecommenderAlgorithmVersion.create.mockImplementation(async ({ data }: any) => {
    const row: VersionRow = { ...data, createdAt: new Date('2026-08-18T11:00:00.000Z') };
    state.versions.push(row);
    return row;
  });
  prismaMock.$transaction.mockImplementation(async (callback: any) => callback(prismaMock));
});

describe('published algorithm registry routes', () => {
  it('publishes immutable validated versions and exposes only the safe DTO', async () => {
    const app = await testApp();
    const sourceV1 = 'def score_candidate(candidate, context):\n    return candidate["popularity"]';
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/research/published-algorithms',
      headers: { 'x-test-account': 'researcher' },
      payload: { name: 'Community popularity', description: 'A transparent baseline.', source: sourceV1 },
    });
    expect(created.statusCode).toBe(201);
    const first = created.json().algorithm;
    expect(first).toMatchObject({ version: 1, ownedByMe: true, isOwner: true, source: sourceV1 });
    expect(first).not.toHaveProperty('ownerId');
    expect(first).not.toHaveProperty('email');
    expect(first.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(state.validate).toHaveBeenCalledWith({ stage: 'algorithm', source: sourceV1, samples: [] });

    const sourceV2 = 'def score_candidate(candidate, context):\n    return candidate["freshness"]';
    const updated = await app.inject({
      method: 'POST',
      url: '/api/v1/research/published-algorithms',
      headers: { 'x-test-account': 'researcher' },
      payload: { id: first.id, name: 'Community freshness', description: 'Version two.', source: sourceV2 },
    });
    expect(updated.statusCode).toBe(201);
    expect(updated.json().algorithm).toMatchObject({ id: first.id, version: 2, source: sourceV2 });

    const oldVersion = await app.inject({
      method: 'GET',
      url: `/api/v1/research/published-algorithms/${first.id}?version=1`,
    });
    expect(oldVersion.statusCode).toBe(200);
    expect(oldVersion.json().algorithm).toMatchObject({ version: 1, source: sourceV1, ownedByMe: false });
    await app.close();
  });

  it('enforces researcher ownership and unpublishes without deleting versions', async () => {
    const app = await testApp();
    const participantAttempt = await app.inject({
      method: 'POST',
      url: '/api/v1/research/published-algorithms',
      headers: { 'x-test-account': 'participant' },
      payload: {
        name: 'Not allowed',
        description: '',
        source: 'def score_candidate(candidate, context):\n    return 0.0',
      },
    });
    expect(participantAttempt.statusCode).toBe(403);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/research/published-algorithms',
      headers: { 'x-test-account': 'researcher' },
      payload: {
        name: 'Owned baseline',
        description: '',
        source: 'def score_candidate(candidate, context):\n    return 1.0',
      },
    });
    const id = created.json().algorithm.id as string;
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/v1/research/published-algorithms/${id}`,
      headers: { 'x-test-account': 'researcher' },
    });
    expect(removed.statusCode).toBe(204);
    expect(state.versions).toHaveLength(1);
    const hidden = await app.inject({ method: 'GET', url: `/api/v1/research/published-algorithms/${id}` });
    expect(hidden.statusCode).toBe(404);
    await app.close();
  });
});
