import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';

describe('visibility convention', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let other: TestUser;
  let privateId: string;
  let unlistedId: string;
  let publicId: string;
  const marker = `zebra${Date.now()}`;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    other = await createTestUser();
    privateId = (await createTestVideo({
      ownerId: owner.id, visibility: 'private', withThumb: true, title: `${marker} private`, tags: 'art,secret',
    })).id;
    unlistedId = (await createTestVideo({
      ownerId: owner.id, visibility: 'unlisted', title: `${marker} unlisted`, tags: 'art',
    })).id;
    publicId = (await createTestVideo({
      ownerId: owner.id, visibility: 'public', withThumb: true, title: `${marker} public`, tags: 'art',
    })).id;
  });

  afterAll(async () => {
    await app.close();
  });

  const get = (url: string, user?: TestUser) =>
    app.inject({ method: 'GET', url, headers: user?.headers });

  it('GET /videos/:id: private is 404 for non-owners and anonymous, 200 for the owner', async () => {
    expect((await get(`/api/v1/videos/${privateId}`, owner)).statusCode).toBe(200);
    const asOther = await get(`/api/v1/videos/${privateId}`, other);
    expect(asOther.statusCode).toBe(404);
    expect(asOther.json().error.code).toBe('NOT_FOUND');
    expect((await get(`/api/v1/videos/${privateId}`)).statusCode).toBe(404);
    // Unlisted and public are reachable by direct link.
    expect((await get(`/api/v1/videos/${unlistedId}`)).statusCode).toBe(200);
    expect((await get(`/api/v1/videos/${publicId}`)).statusCode).toBe(200);
  });

  it('per-video endpoints answer 404 on a private video for non-owners', async () => {
    expect((await get(`/api/v1/videos/${privateId}/comments`, other)).statusCode).toBe(404);
    expect((await get(`/api/v1/videos/${privateId}/comments`)).statusCode).toBe(404);
    expect((await get(`/api/v1/videos/${privateId}/related`, other)).statusCode).toBe(404);
    expect((await app.inject({
      method: 'POST', url: `/api/v1/videos/${privateId}/comments`, headers: other.headers, payload: { text: 'hi' },
    })).statusCode).toBe(404);
    expect((await app.inject({
      method: 'PUT', url: `/api/v1/videos/${privateId}/reaction`, headers: other.headers, payload: { type: 'like' },
    })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/v1/videos/${privateId}/view`, headers: other.headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/v1/videos/${privateId}/view` })).statusCode).toBe(404);
    expect((await app.inject({
      method: 'PATCH', url: `/api/v1/videos/${privateId}`, headers: other.headers, payload: { title: 'mine now' },
    })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/videos/${privateId}`, headers: other.headers })).statusCode).toBe(404);
    // Visible but not mine → 403 (ownership), not 404.
    expect((await app.inject({
      method: 'PATCH', url: `/api/v1/videos/${publicId}`, headers: other.headers, payload: { title: 'mine now' },
    })).statusCode).toBe(403);
    // The owner can use them all.
    expect((await get(`/api/v1/videos/${privateId}/comments`, owner)).statusCode).toBe(200);
    expect((await get(`/api/v1/videos/${privateId}/related`, owner)).statusCode).toBe(200);
  });

  it('media stream/thumb of a private video need the owner bearer or its media token', async () => {
    for (const path of ['stream', 'thumb']) {
      expect((await get(`/media/videos/${privateId}/${path}`)).statusCode).toBe(404);
      expect((await get(`/media/videos/${privateId}/${path}`, other)).statusCode).toBe(404);
      expect((await get(`/media/videos/${privateId}/${path}`, owner)).statusCode).toBe(200);
      expect((await get(`/media/videos/${privateId}/${path}?t=not-a-token`)).statusCode).toBe(404);
    }
    const video = (await get(`/api/v1/videos/${privateId}`, owner)).json().video;
    expect(video.streamUrl).toMatch(/\?t=/);
    expect(video.thumbnailUrl).toMatch(/\?t=/);
    expect((await get(video.streamUrl)).statusCode).toBe(200);
    expect((await get(video.thumbnailUrl)).statusCode).toBe(200);
    // A token minted for one video never opens another private one.
    const second = await createTestVideo({ ownerId: owner.id, visibility: 'private' });
    const token = new URL(video.streamUrl, 'http://x').searchParams.get('t')!;
    expect((await get(`/media/videos/${second.id}/stream?t=${token}`)).statusCode).toBe(404);
    // Public media carries no token and needs none.
    const pub = (await get(`/api/v1/videos/${publicId}`)).json().video;
    expect(pub.streamUrl).not.toContain('?t=');
    expect((await get(pub.streamUrl)).statusCode).toBe(200);
  });

  it('comments on a private video are hidden through /comments/:id too', async () => {
    const created = await app.inject({
      method: 'POST', url: `/api/v1/videos/${privateId}/comments`, headers: owner.headers, payload: { text: 'owner note' },
    });
    expect(created.statusCode).toBe(201);
    const commentId = created.json().comment.id;
    expect((await get(`/api/v1/comments/${commentId}/replies`, other)).statusCode).toBe(404);
    expect((await app.inject({
      method: 'PUT', url: `/api/v1/comments/${commentId}/like`, headers: other.headers, payload: { liked: true },
    })).statusCode).toBe(404);
    expect((await get(`/api/v1/comments/${commentId}/replies`, owner)).statusCode).toBe(200);
  });

  it('lists only ever surface public videos (feeds, search, channel, related)', async () => {
    const ids = (items: Array<{ id: string }>) => items.map((v) => v.id);
    for (const url of ['/api/v1/videos?sort=latest&limit=50', '/api/v1/videos?sort=popular&limit=50', '/api/v1/videos?sort=recommended&limit=50']) {
      const feed = ids((await get(url, other)).json().items);
      expect(feed).toContain(publicId);
      expect(feed).not.toContain(privateId);
      expect(feed).not.toContain(unlistedId);
    }
    const search = ids((await get(`/api/v1/videos/search?q=${marker}`, owner)).json().items);
    expect(search).toEqual([publicId]);
    const channel = ids((await get(`/api/v1/channels/${owner.handle}/videos`, owner)).json().items);
    expect(channel).toEqual([publicId]);
    const related = ids((await get(`/api/v1/videos/${publicId}/related`, owner)).json().items);
    expect(related).not.toContain(privateId);
    expect(related).not.toContain(unlistedId);
    // The studio list is the owner's and shows every visibility.
    const mine = ids((await get('/api/v1/videos/mine?limit=50', owner)).json().items);
    expect(mine).toEqual(expect.arrayContaining([publicId, privateId, unlistedId]));
    expect((await get(`/api/v1/channels/${owner.handle}`)).json().channel.videoCount).toBe(1);
  });

  it('liked and history lists drop videos that went private and are not mine', async () => {
    const { id } = await createTestVideo({ ownerId: owner.id, visibility: 'public' });
    expect((await app.inject({
      method: 'PUT', url: `/api/v1/videos/${id}/reaction`, headers: other.headers, payload: { type: 'like' },
    })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view`, headers: other.headers })).statusCode).toBe(200);
    expect((await get('/api/v1/videos/liked', other)).json().items.map((v: { id: string }) => v.id)).toContain(id);
    expect((await get('/api/v1/history', other)).json().items.map((v: { id: string }) => v.id)).toContain(id);

    expect((await app.inject({
      method: 'PATCH', url: `/api/v1/videos/${id}`, headers: owner.headers, payload: { visibility: 'private' },
    })).statusCode).toBe(200);
    expect((await get('/api/v1/videos/liked', other)).json().items.map((v: { id: string }) => v.id)).not.toContain(id);
    expect((await get('/api/v1/history', other)).json().items.map((v: { id: string }) => v.id)).not.toContain(id);
  });

  it('related videos match whole tags, never substrings', async () => {
    const tagOwner = await createTestUser();
    const source = await createTestVideo({ ownerId: tagOwner.id, tags: 'art', title: 'source' });
    const exact = await createTestVideo({ ownerId: other.id, tags: 'painting,art', title: 'exact' });
    const substring = await createTestVideo({ ownerId: other.id, tags: 'smart,party', title: 'substring' });
    const related = (await get(`/api/v1/videos/${source.id}/related`)).json().items.map((v: { id: string }) => v.id);
    expect(related).toContain(exact.id);
    expect(related).not.toContain(substring.id);
    expect(related).not.toContain(source.id);
  });
});
