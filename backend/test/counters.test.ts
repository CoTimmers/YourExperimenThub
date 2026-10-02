import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';

describe('denormalized counters', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let alice: TestUser;
  let bob: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    alice = await createTestUser();
    bob = await createTestUser();
  });

  afterAll(async () => {
    await app.close();
  });

  const video = async (id: string, as?: TestUser) =>
    (await app.inject({ method: 'GET', url: `/api/v1/videos/${id}`, headers: as?.headers })).json().video;

  const react = async (id: string, as: TestUser, type: 'like' | 'dislike' | 'none') => {
    const response = await app.inject({
      method: 'PUT', url: `/api/v1/videos/${id}/reaction`, headers: as.headers, payload: { type },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as { myReaction: string; likeCount: number; dislikeCount: number };
  };

  it('moves like/dislike counts only on real state changes', async () => {
    const { id } = await createTestVideo({ ownerId: owner.id });
    expect(await react(id, alice, 'like')).toEqual({ myReaction: 'like', likeCount: 1, dislikeCount: 0 });
    expect(await react(id, alice, 'like')).toEqual({ myReaction: 'like', likeCount: 1, dislikeCount: 0 });
    expect(await react(id, bob, 'dislike')).toEqual({ myReaction: 'dislike', likeCount: 1, dislikeCount: 1 });
    expect(await react(id, alice, 'dislike')).toEqual({ myReaction: 'dislike', likeCount: 0, dislikeCount: 2 });
    expect(await react(id, alice, 'none')).toEqual({ myReaction: 'none', likeCount: 0, dislikeCount: 1 });
    expect(await react(id, alice, 'none')).toEqual({ myReaction: 'none', likeCount: 0, dislikeCount: 1 });
    expect(await video(id, bob)).toMatchObject({ likeCount: 0, dislikeCount: 1, myReaction: 'dislike' });
    expect(await video(id)).toMatchObject({ myReaction: 'none' });
    expect((await app.inject({
      method: 'PUT', url: `/api/v1/videos/${id}/reaction`, headers: alice.headers, payload: { type: 'love' },
    })).statusCode).toBe(400);
  });

  it('keeps commentCount and replyCount in step through create, reply, like and delete', async () => {
    const { id } = await createTestVideo({ ownerId: owner.id });
    const post = async (as: TestUser, text: string, parentId?: string) => {
      const response = await app.inject({
        method: 'POST', url: `/api/v1/videos/${id}/comments`, headers: as.headers, payload: { text, parentId },
      });
      expect(response.statusCode).toBe(201);
      return response.json().comment as { id: string; replyCount: number; likeCount: number };
    };
    const root = await post(alice, 'root');
    expect((await video(id)).commentCount).toBe(1);
    const reply = await post(bob, 'reply', root.id);
    expect((await video(id)).commentCount).toBe(2);
    let top = (await app.inject({ method: 'GET', url: `/api/v1/videos/${id}/comments` })).json().items;
    expect(top).toHaveLength(1);
    expect(top[0]).toMatchObject({ id: root.id, replyCount: 1 });
    // One nesting level only.
    expect((await app.inject({
      method: 'POST', url: `/api/v1/videos/${id}/comments`, headers: alice.headers, payload: { text: 'nested', parentId: reply.id },
    })).statusCode).toBe(400);

    // Likes are idempotent per user.
    const like = (as: TestUser, liked: boolean) =>
      app.inject({ method: 'PUT', url: `/api/v1/comments/${root.id}/like`, headers: as.headers, payload: { liked } });
    expect((await like(bob, true)).json()).toEqual({ myLike: true, likeCount: 1 });
    expect((await like(bob, true)).json()).toEqual({ myLike: true, likeCount: 1 });
    expect((await like(alice, true)).json()).toEqual({ myLike: true, likeCount: 2 });
    expect((await like(bob, false)).json()).toEqual({ myLike: false, likeCount: 1 });
    expect((await like(bob, false)).json()).toEqual({ myLike: false, likeCount: 1 });
    top = (await app.inject({ method: 'GET', url: `/api/v1/videos/${id}/comments`, headers: alice.headers })).json().items;
    expect(top[0]).toMatchObject({ likeCount: 1, myLike: true });

    // Deleting a reply: parent replyCount and video commentCount both drop by one.
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/comments/${reply.id}`, headers: bob.headers })).statusCode).toBe(204);
    expect((await video(id)).commentCount).toBe(1);
    top = (await app.inject({ method: 'GET', url: `/api/v1/videos/${id}/comments` })).json().items;
    expect(top[0].replyCount).toBe(0);

    // Deleting a top-level comment removes its replies and the counter follows.
    await post(bob, 'r1', root.id);
    await post(alice, 'r2', root.id);
    const other = await post(bob, 'another root');
    expect((await video(id)).commentCount).toBe(4);
    // Only the author or the video owner may delete.
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/comments/${root.id}`, headers: bob.headers })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/comments/${root.id}`, headers: owner.headers })).statusCode).toBe(204);
    expect((await video(id)).commentCount).toBe(1);
    expect((await app.inject({ method: 'GET', url: `/api/v1/comments/${root.id}/replies` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/comments/${root.id}`, headers: owner.headers })).statusCode).toBe(404);
    top = (await app.inject({ method: 'GET', url: `/api/v1/videos/${id}/comments` })).json().items;
    expect(top.map((c: { id: string }) => c.id)).toEqual([other.id]);
  });

  it('heals commentCount drift when a top-level comment is deleted', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const { id } = await createTestVideo({ ownerId: owner.id });
    const created = await app.inject({
      method: 'POST', url: `/api/v1/videos/${id}/comments`, headers: alice.headers, payload: { text: 'root' },
    });
    const rootId = created.json().comment.id as string;
    await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/comments`, headers: bob.headers, payload: { text: 'keep' } });
    // Simulate an earlier lost update (e.g. a reply raced a delete).
    await prisma.video.update({ where: { id }, data: { commentCount: 41 } });
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/comments/${rootId}`, headers: alice.headers })).statusCode).toBe(204);
    expect((await video(id)).commentCount).toBe(1);
  });

  it('moves subscriberCount idempotently and refuses self-subscription', async () => {
    const sub = (as: TestUser, handle: string, subscribed: boolean) =>
      app.inject({ method: 'PUT', url: `/api/v1/subscriptions/${handle}`, headers: as.headers, payload: { subscribed } });
    expect((await sub(alice, owner.handle, true)).json()).toEqual({ subscribed: true, subscriberCount: 1 });
    expect((await sub(alice, owner.handle, true)).json()).toEqual({ subscribed: true, subscriberCount: 1 });
    expect((await sub(bob, owner.handle, true)).json()).toEqual({ subscribed: true, subscriberCount: 2 });
    expect((await sub(alice, owner.handle, false)).json()).toEqual({ subscribed: false, subscriberCount: 1 });
    expect((await sub(alice, owner.handle, false)).json()).toEqual({ subscribed: false, subscriberCount: 1 });
    expect((await sub(owner, owner.handle, true)).statusCode).toBe(400);
    expect((await sub(alice, 'no_such_handle', true)).statusCode).toBe(404);
    const channel = (await app.inject({ method: 'GET', url: `/api/v1/channels/${owner.handle}`, headers: bob.headers })).json().channel;
    expect(channel).toMatchObject({ subscriberCount: 1, isSubscribed: true });
    const mine = (await app.inject({ method: 'GET', url: '/api/v1/subscriptions', headers: bob.headers })).json().items;
    expect(mine.map((c: { handle: string }) => c.handle)).toEqual([owner.handle]);
  });

  it('counts views once per viewer per bucket and writes history for signed-in viewers', async () => {
    // View increments are buffered per replica and written by flush()
    // (view-counts.ts); the dedup rows and history are written immediately.
    const { viewCounts } = await import('../src/modules/videos/view-counts.js');
    const { id } = await createTestVideo({ ownerId: owner.id });
    const view = (headers: Record<string, string> = {}) =>
      app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view`, headers });
    const flushedCount = async () => {
      await viewCounts.flush();
      return (await video(id)).viewCount;
    };
    // `counted` tells the client whether this call counted a new view.
    const counted = async (headers: Record<string, string> = {}) => {
      const response = await view(headers);
      expect(response.statusCode).toBe(200);
      return (response.json() as { counted: boolean }).counted;
    };
    expect(await counted({ 'user-agent': 'anon-a' })).toBe(true);
    expect(await counted({ 'user-agent': 'anon-a' })).toBe(false);
    expect(await flushedCount()).toBe(1);
    expect(await counted({ 'user-agent': 'anon-b' })).toBe(true);
    expect(await flushedCount()).toBe(2);
    expect(await counted(alice.headers)).toBe(true);
    expect(await counted(alice.headers)).toBe(false);
    expect(await flushedCount()).toBe(3);
    const history = (await app.inject({ method: 'GET', url: '/api/v1/history', headers: alice.headers })).json().items;
    expect(history.map((v: { id: string }) => v.id)).toContain(id);
    expect(history[0]).toHaveProperty('watchedAt');
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/history', headers: alice.headers })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/api/v1/history', headers: alice.headers })).json().items).toEqual([]);
  });
});
