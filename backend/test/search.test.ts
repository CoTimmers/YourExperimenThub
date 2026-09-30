import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { escapeLike, searchVideosQuery, type SearchSort } from '../src/modules/videos/search.js';
import { buildTestApp, createTestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';

// Video search runs ILIKE over trigram-indexed columns. These tests pin its
// results to a plain, unindexed lower() LIKE scan (the reference semantics,
// tags compared as their comma-joined text), and prove the trigram and tag
// indexes serve the exact statement the route runs.

type Row = { id: string };

describe('video search', () => {
  let app: FastifyInstance;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  const ids: Record<string, string> = {};
  const day = (n: number) => new Date(Date.UTC(2025, 0, n));

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    const owner = await createTestUser({ accountType: 'researcher', handle: 'plainowner' });
    const channel = await createTestUser({ accountType: 'researcher', handle: 'zetachannel' });
    await prisma.user.update({ where: { id: channel.id }, data: { displayName: 'The Zeta Channel' } });
    const video = async (key: string, options: Parameters<typeof createTestVideo>[0]) => {
      ids[key] = (await createTestVideo(options)).id;
    };
    await video('titleOld', { ownerId: owner.id, title: 'About zeta functions', publishedAt: day(1), viewCount: 5 });
    await video('titleUpper', { ownerId: owner.id, title: 'ZETA in capitals', publishedAt: day(3), viewCount: 1 });
    await video('tag', { ownerId: owner.id, title: 'Tagged', tags: 'math,zeta-series', publishedAt: day(9), viewCount: 50 });
    await video('description', { ownerId: owner.id, title: 'Described', description: 'A long zeta story', publishedAt: day(2) });
    await video('channel', { ownerId: channel.id, title: 'From the channel', publishedAt: day(4), viewCount: 7 });
    await video('private', { ownerId: owner.id, title: 'zeta private', visibility: 'private', publishedAt: day(5) });
    await video('unlisted', { ownerId: owner.id, title: 'zeta unlisted', visibility: 'unlisted', publishedAt: day(6) });
    await video('percent', { ownerId: owner.id, title: '100% pure', publishedAt: day(7) });
    await video('percentLookalike', { ownerId: owner.id, title: '1000 pure', publishedAt: day(8) });
    await video('twoTags', { ownerId: owner.id, title: 'Two tags', tags: 'foo,bar', publishedAt: day(10) });
  });

  afterAll(async () => {
    await app.close();
  });

  const search = async (q: string, sort: SearchSort = 'relevance') => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/search?q=${encodeURIComponent(q)}&sort=${sort}&limit=50`,
    });
    expect(response.statusCode).toBe(200);
    return (response.json().items as Row[]).map((item) => item.id);
  };

  // The reference query: lower() LIKE over the text columns, tags compared as
  // their comma-joined text, no caps. `limit`/`offset` select a window of the
  // complete, uncapped result.
  const referenceSearch = async (q: string, sort: SearchSort, limit = 50, offset = 0) => {
    const pat = `%${escapeLike(q.toLowerCase())}%`;
    const tagsText = Prisma.sql`lower(array_to_string(v."tags", ','))`;
    const orderBy = sort === 'date'
      ? Prisma.sql`v."publishedAt" DESC, v."id" DESC`
      : sort === 'views'
        ? Prisma.sql`v."viewCount" DESC, v."id" DESC`
        : Prisma.sql`"rank" DESC, v."publishedAt" DESC, v."id" DESC`;
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT v."id",
        CASE WHEN lower(v."title") LIKE ${pat} ESCAPE '\\' THEN 3
             WHEN ${tagsText} LIKE ${pat} ESCAPE '\\' THEN 2
             ELSE 1 END AS "rank"
      FROM "Video" v JOIN "User" u ON u."id" = v."ownerId"
      WHERE v."visibility" = 'public'
        AND (lower(v."title") LIKE ${pat} ESCAPE '\\' OR ${tagsText} LIKE ${pat} ESCAPE '\\'
          OR lower(v."description") LIKE ${pat} ESCAPE '\\' OR lower(u."displayName") LIKE ${pat} ESCAPE '\\'
          OR lower(u."handle") LIKE ${pat} ESCAPE '\\')
      ORDER BY ${orderBy}
      LIMIT ${limit} OFFSET ${offset}
    `;
    return rows.map((row) => row.id);
  };

  it('ranks title > tags > description/channel, ties by recency, public only', async () => {
    expect(await search('zeta')).toEqual([
      ids.titleUpper, // title, newer
      ids.titleOld, // title, older
      ids.tag, // tag
      ids.channel, // channel display name / handle, newer
      ids.description, // description, older
    ]);
    expect(await search('ZeTa', 'views')).toEqual([ids.tag, ids.channel, ids.titleOld, ids.titleUpper, ids.description]);
  });

  it('matches LIKE wildcards literally and tags as the comma-joined string they used to be', async () => {
    expect(await search('100% pure')).toEqual([ids.percent]);
    expect(await search('Two_tags')).toEqual([]);
    expect(await search('foo,bar')).toEqual([ids.twoTags]);
    expect(await search('foo,ba')).toEqual([ids.twoTags]);
    expect(await search('zetachannel')).toEqual([ids.channel]);
  });

  it('returns exactly what the reference lower() LIKE scan returns', async () => {
    for (const q of ['zeta', 'ZETA', 'pure', '100% pure', '100%', 'foo,bar', 'foo,ba', 'channel', 'tag', 'zeta-series', 'nothing-at-all']) {
      for (const sort of ['relevance', 'date', 'views'] as const) {
        expect(await search(q, sort), `${q} (${sort})`).toEqual(await referenceSearch(q, sort));
      }
    }
  });

  it('refuses terms without a word of 3 letters or digits (no trigram, a scan of every video)', async () => {
    // Too short, or only short words and punctuation: pg_trgm extracts no
    // usable trigram from "a b", "a-b" or "!!!", so they are refused too.
    for (const q of ['a', '_', 'ab', '  ab  ', '', 'a b', 'a-b', '!!!', '___', 'ab cd ef', '0% p', 'o,b']) {
      const response = await app.inject({ method: 'GET', url: `/api/v1/videos/search?q=${encodeURIComponent(q)}` });
      expect(response.statusCode, JSON.stringify(q)).toBe(400);
      expect(response.json().error, JSON.stringify(q)).toEqual({
        code: 'SEARCH_TERMS_TOO_SHORT',
        message: 'Search terms need at least one word of 3 or more letters or digits',
      });
    }
    // One such word is enough, whatever surrounds it; letters beyond ASCII count.
    for (const q of ['a zeta', 'é-été', '100', 'ab 12c']) {
      const response = await app.inject({ method: 'GET', url: `/api/v1/videos/search?q=${encodeURIComponent(q)}` });
      expect(response.statusCode, JSON.stringify(q)).toBe(200);
    }
  });

  it('pages exactly like the uncapped query when the per-branch caps bind', async () => {
    // 12 matches per relevance class (title, tag, description, channel name),
    // dates interleaved across classes, several view counts tied: with pages
    // of 5 every branch holds more matches than its cap (offset + limit + 1).
    const kappaChannel = await createTestUser({ accountType: 'researcher', handle: 'kappachannel' });
    const plain = await createTestUser({ accountType: 'researcher', handle: 'plainkowner' });
    for (let i = 0; i < 12; i += 1) {
      const day = (offset: number) => new Date(Date.UTC(2024, 0, 1 + i * 4 + offset));
      await createTestVideo({ ownerId: plain.id, title: `Kappa title ${i}`, publishedAt: day(0), viewCount: i % 3 });
      await createTestVideo({ ownerId: plain.id, title: `Tagged ${i}`, tags: `kappa-${i}`, publishedAt: day(1), viewCount: i % 4 });
      await createTestVideo({ ownerId: plain.id, title: `Described ${i}`, description: `about kappa ${i}`, publishedAt: day(2), viewCount: 7 });
      await createTestVideo({ ownerId: kappaChannel.id, title: `Channel clip ${i}`, publishedAt: day(3), viewCount: i });
    }
    for (const sort of ['relevance', 'date', 'views'] as const) {
      const expected = await referenceSearch('kappa', sort, 1000, 0);
      expect(expected.length).toBe(48);
      const pages: string[] = [];
      let cursor: string | null = null;
      do {
        const url: string = `/api/v1/videos/search?q=kappa&sort=${sort}&limit=5${cursor ? `&cursor=${cursor}` : ''}`;
        const response = await app.inject({ method: 'GET', url });
        expect(response.statusCode).toBe(200);
        pages.push(...(response.json().items as Row[]).map((item) => item.id));
        cursor = response.json().nextCursor;
      } while (cursor);
      expect(pages, sort).toEqual(expected);
      // Direct statement check for a window in the middle of the result.
      const window = await prisma.$queryRaw<Row[]>(searchVideosQuery('kappa', sort, 7, 20));
      expect(window.map((row) => row.id), sort).toEqual(expected.slice(20, 28));
    }
  });

  it('serves every search predicate from a trigram index and tag overlap from the GIN index', async () => {
    // A catalog large enough for the planner to prefer the trigram indexes
    // over reading every public video (runs last: it adds unrelated rows).
    await prisma.$executeRawUnsafe(`
      INSERT INTO "User" ("id", "email", "passwordHash", "handle", "displayName", "avatarColor", "accountType")
      SELECT 'bulk-user-' || g, 'bulk' || g || '@example.test', 'x', 'bulk' || g, 'Bulk channel ' || g, '#000000', 'researcher'
      FROM generate_series(1, 20000) AS g
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO "Video" ("id", "ownerId", "title", "description", "tags", "filePath", "mimeType", "fileSize")
      SELECT 'bulk-video-' || g, 'bulk-user-' || (1 + g % 20000), 'Clip ' || g || ' on topic ' || (g % 97),
             'Notes for clip ' || g, ARRAY['topic' || (g % 50), 'series' || (g % 7)], 'videos/none.mp4', 'video/mp4', 1
      FROM generate_series(1, 40000) AS g
    `);
    // Steady state: VACUUM also flushes the GIN pending lists of the fresh rows.
    await prisma.$executeRawUnsafe('VACUUM ANALYZE "User", "Video"');

    const explain = async (statement: Prisma.Sql) => prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      const rows = await tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>`EXPLAIN ${statement}`;
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    });
    const plan = await explain(searchVideosQuery('zeta', 'relevance', 20, 0));
    for (const index of [
      'Video_title_trgm_idx',
      'Video_tags_text_trgm_idx',
      'Video_description_trgm_idx',
      'User_displayName_trgm_idx',
      'User_handle_trgm_idx',
    ]) {
      expect(plan, index).toContain(index);
    }
    expect(plan).not.toMatch(/Seq Scan on "?Video"?/);

    // Related videos: Prisma's `hasSome` is `tags && ARRAY[…]`.
    const related = await explain(
      Prisma.sql`SELECT "id" FROM "Video" WHERE "visibility" = 'public' AND "tags" && ${['zeta-series']}::text[]`,
    );
    expect(related).toContain('Video_tags_idx');
  });
});
