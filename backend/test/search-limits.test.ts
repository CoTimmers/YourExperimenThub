import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';

// Search runs under a statement timeout (SEARCH_TIMEOUT_MS) and forced custom
// plans, both transaction-local. One pooled connection makes "does the setting
// leak to the next query on that connection?" observable.
process.env.SEARCH_TIMEOUT_MS = '300';
process.env.DATABASE_POOL_SIZE = '1';

describe('search statement limits', () => {
  let app: FastifyInstance;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  // A second session, outside the application's pool, that blocks searches.
  let blocker: PrismaClient;

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    blocker = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    const owner = await createTestUser({ accountType: 'researcher' });
    await createTestVideo({ ownerId: owner.id, title: 'Timeout probe video' });
  });

  afterAll(async () => {
    await blocker.$disconnect();
    await app.close();
  });

  const searchProbe = () => app.inject({ method: 'GET', url: '/api/v1/videos/search?q=probe' });
  const sessionSettings = async () => {
    const [row] = await prisma.$queryRaw<Array<{ timeout: string; plans: string }>>`
      SELECT current_setting('statement_timeout') AS "timeout", current_setting('plan_cache_mode') AS "plans"
    `;
    return row;
  };

  it('answers normally within the timeout', async () => {
    const response = await searchProbe();
    expect(response.statusCode).toBe(200);
    expect(response.json().items).toHaveLength(1);
  });

  it('cancels a search that exceeds SEARCH_TIMEOUT_MS with 503 SEARCH_TIMEOUT', async () => {
    // An exclusive lock makes the search wait; statement_timeout counts lock
    // waits, so PostgreSQL cancels it after 300 ms.
    const started = Date.now();
    const response = await blocker.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE "Video" IN ACCESS EXCLUSIVE MODE`;
      return searchProbe();
    }, { timeout: 20_000 });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toEqual({
      code: 'SEARCH_TIMEOUT',
      message: 'Search took too long; try a more specific query',
    });
    expect(Date.now() - started).toBeLessThan(10_000);
    // The lock is gone with the blocker's transaction: search works again.
    expect((await searchProbe()).statusCode).toBe(200);
  });

  it('keeps its settings local to the search transaction', async () => {
    expect((await searchProbe()).statusCode).toBe(200);
    // Same (only) pooled connection, next statement: server defaults again.
    expect(await sessionSettings()).toEqual({ timeout: '0', plans: 'auto' });
  });
});
