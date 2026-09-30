import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo, cursorOf } from './helpers/media.js';

describe('opaque cursors', () => {
  let app: FastifyInstance;
  let user: TestUser;
  let videoId: string;
  let commentId: string;

  beforeAll(async () => {
    app = await buildTestApp();
    user = await createTestUser({ accountType: 'researcher' });
    videoId = (await createTestVideo({ ownerId: user.id })).id;
    const created = await app.inject({
      method: 'POST', url: `/api/v1/videos/${videoId}/comments`, headers: user.headers, payload: { text: 'root' },
    });
    commentId = created.json().comment.id;
  });

  afterAll(async () => {
    await app.close();
  });

  async function expectInvalidCursor(url: string) {
    const response = await app.inject({ method: 'GET', url, headers: user.headers });
    expect(response.statusCode, url).toBe(400);
    expect(response.json().error, url).toEqual({ code: 'VALIDATION', message: 'Invalid cursor' });
  }

  it('rejects crafted numeric cursors with 400 instead of a Prisma 500', async () => {
    const fractional = cursorOf({ v: 1.5, id: 'x' });
    const huge = cursorOf({ v: 1e12, id: 'x' });
    const text = cursorOf({ v: 'abc', id: 'x' });
    for (const cursor of [fractional, huge, text]) {
      await expectInvalidCursor(`/api/v1/videos?sort=popular&cursor=${cursor}`);
      await expectInvalidCursor(`/api/v1/videos/${videoId}/comments?sort=top&cursor=${cursor}`);
      await expectInvalidCursor(`/api/v1/videos/search?q=abc&cursor=${cursor}`);
      await expectInvalidCursor(`/api/v1/videos?sort=recommended&cursor=${cursor}`);
    }
    await expectInvalidCursor(`/api/v1/videos?sort=recommended&cursor=${cursorOf({ v: -1, id: 'x' })}`);
    await expectInvalidCursor(`/api/v1/videos?sort=recommended&cursor=${cursorOf({ v: 1001, id: 'x' })}`);
    await expectInvalidCursor(`/api/v1/videos/search?q=abc&cursor=${cursorOf({ v: 1001, id: 'x' })}`);
  });

  it('rejects malformed date cursors on every recency keyset', async () => {
    const bad = cursorOf({ v: 'not-a-date', id: 'x' });
    for (const url of [
      `/api/v1/videos?sort=latest&cursor=${bad}`,
      `/api/v1/videos/${videoId}/comments?sort=new&cursor=${bad}`,
      `/api/v1/comments/${commentId}/replies?cursor=${bad}`,
      `/api/v1/channels/${user.handle}/videos?cursor=${bad}`,
      `/api/v1/videos/liked?cursor=${bad}`,
      `/api/v1/videos/mine?cursor=${bad}`,
      `/api/v1/history?cursor=${bad}`,
      `/api/v1/subscriptions?cursor=${bad}`,
      `/api/v1/subscriptions/feed?cursor=${bad}`,
    ]) {
      await expectInvalidCursor(url);
    }
  });

  it('rejects cursors that are not base64url JSON objects with v and id', async () => {
    await expectInvalidCursor('/api/v1/videos?cursor=!!!not-base64!!!');
    await expectInvalidCursor(`/api/v1/videos?cursor=${Buffer.from('[1,2]').toString('base64url')}`);
    await expectInvalidCursor(`/api/v1/videos?cursor=${cursorOf({ v: 1 })}`);
    await expectInvalidCursor(`/api/v1/videos?cursor=${cursorOf({ v: { nested: true }, id: 'x' })}`);
  });

  it('pages through keysets without duplicates, including ties on the sort value', async () => {
    const owner = await createTestUser({ accountType: 'researcher' });
    const ids = new Set<string>();
    for (let i = 0; i < 5; i += 1) {
      ids.add((await createTestVideo({ ownerId: owner.id, viewCount: 7, title: `tie ${i}` })).id);
    }
    for (const sort of ['latest', 'popular']) {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const url: string = `/api/v1/channels/${owner.handle}/videos?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const feedUrl: string = `/api/v1/videos?sort=${sort}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const response = await app.inject({ method: 'GET', url: sort === 'latest' ? url : feedUrl });
        expect(response.statusCode).toBe(200);
        const body = response.json() as { items: Array<{ id: string }>; nextCursor: string | null };
        seen.push(...body.items.map((v) => v.id));
        cursor = body.nextCursor;
        pages += 1;
      } while (cursor && pages < 100);
      expect(new Set(seen).size).toBe(seen.length);
      for (const id of ids) expect(seen).toContain(id);
    }
  });

  it('clamps limit to the contract range', async () => {
    const owner = await createTestUser({ accountType: 'researcher' });
    for (let i = 0; i < 3; i += 1) await createTestVideo({ ownerId: owner.id });
    const huge = await app.inject({ method: 'GET', url: `/api/v1/channels/${owner.handle}/videos?limit=999` });
    expect(huge.statusCode).toBe(200);
    expect(huge.json().items).toHaveLength(3);
    const one = await app.inject({ method: 'GET', url: `/api/v1/channels/${owner.handle}/videos?limit=1` });
    expect(one.json().items).toHaveLength(1);
    expect(one.json().nextCursor).toBeTypeOf('string');
    const junk = await app.inject({ method: 'GET', url: `/api/v1/channels/${owner.handle}/videos?limit=abc` });
    expect(junk.statusCode).toBe(400);
    expect(junk.json().error.code).toBe('VALIDATION');
  });
});
