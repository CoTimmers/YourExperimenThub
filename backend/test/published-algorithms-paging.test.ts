import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';

// The published-algorithm catalog is paged like every other listing (it used
// to answer the first `limit` publications with `nextCursor: null`, so older
// ones could never be listed — REVIEW-3 nit).

describe('published algorithm catalog paging', () => {
  let app: FastifyInstance;
  let author: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    author = await createTestUser({ accountType: 'researcher' });
    const { prisma } = await import('../src/lib/prisma.js');
    for (let index = 0; index < 5; index += 1) {
      const id = `published-paging-${index}`;
      await prisma.publishedRecommenderAlgorithm.create({
        data: {
          id,
          ownerId: author.id,
          name: `Algorithm ${index}`,
          description: '',
          // Two share a timestamp: the id breaks the tie. Pages follow the
          // immutable createdAt, whatever updatedAt says.
          createdAt: new Date(Date.UTC(2026, 0, index === 4 ? 3 : 1 + index)),
          updatedAt: new Date(Date.UTC(2026, 5, 10 - index)),
          versions: {
            create: {
              version: 1, name: `Algorithm ${index}`, description: '', authorDisplayName: 'Author',
              source: 'def score_candidate(candidate, context):\n    return 1', checksum: 'a'.repeat(64),
            },
          },
        },
      });
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('follows nextCursor through every publication, newest first, without gaps or repeats', async () => {
    const ids: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/research/published-algorithms?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      });
      expect(response.statusCode, response.body).toBe(200);
      const page = response.json() as { items: Array<{ id: string }>; nextCursor: string | null };
      expect(page.items.length).toBeLessThanOrEqual(2);
      ids.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(ids).toEqual([
      'published-paging-4', 'published-paging-2', 'published-paging-3', 'published-paging-1', 'published-paging-0',
    ].sort((left, right) => {
      const day = (id: string) => (id.endsWith('4') ? 3 : Number(id.at(-1)) + 1);
      return day(right) - day(left) || (left < right ? 1 : -1);
    }));
    expect(pages).toBe(3);
    const bad = await app.inject({ method: 'GET', url: '/api/v1/research/published-algorithms?cursor=not-a-cursor' });
    expect(bad.statusCode).toBe(400);
  });
});
