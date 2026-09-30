import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo, mp4Bytes, multipartBody } from './helpers/media.js';
import { createExperiment } from './helpers/research.js';

// PostgreSQL runs transactions at READ COMMITTED: a read-then-write sequence
// sees only rows committed when each statement starts. These races silently
// corrupted denormalized counters until the writes were made conditional or
// serialized on a row lock (see lockRowForUpdate in src/lib/prisma.ts).
describe('denormalized state under concurrent requests', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let alice: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    alice = await createTestUser();
  });

  afterAll(async () => {
    await app.close();
  });

  it('keeps like/dislike counts equal to the reaction rows when one user races changes', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    for (let round = 0; round < 3; round += 1) {
      const { id } = await createTestVideo({ ownerId: owner.id });
      const react = (type: string) =>
        app.inject({ method: 'PUT', url: `/api/v1/videos/${id}/reaction`, headers: alice.headers, payload: { type } });
      expect((await react('like')).statusCode).toBe(200);
      const responses = await Promise.all(
        ['dislike', 'dislike', 'none', 'like', 'dislike', 'dislike', 'none', 'dislike'].map(react),
      );
      expect(responses.map((response) => response.statusCode)).toEqual(Array(8).fill(200));
      const video = await prisma.video.findUniqueOrThrow({ where: { id } });
      const rows = await prisma.videoReaction.findMany({ where: { videoId: id } });
      expect({ likeCount: video.likeCount, dislikeCount: video.dislikeCount }).toEqual({
        likeCount: rows.filter((row) => row.type === 'like').length,
        dislikeCount: rows.filter((row) => row.type === 'dislike').length,
      });
    }
  });

  it('keeps commentCount exact when a top-level delete races new comments', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    for (let round = 0; round < 3; round += 1) {
      const { id } = await createTestVideo({ ownerId: owner.id });
      const post = () =>
        app.inject({ method: 'POST', url: `/api/v1/videos/${id}/comments`, headers: alice.headers, payload: { text: 'hi' } });
      const root = (await post()).json().comment.id as string;
      const responses = await Promise.all([
        app.inject({ method: 'DELETE', url: `/api/v1/comments/${root}`, headers: alice.headers }),
        ...Array.from({ length: 6 }, post),
      ]);
      expect(responses.map((response) => response.statusCode)).toEqual([204, ...Array(6).fill(201)]);
      const video = await prisma.video.findUniqueOrThrow({ where: { id } });
      expect(video.commentCount).toBe(await prisma.comment.count({ where: { videoId: id } }));
    }
  });

  it('counts every participant when many join an experiment at once', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const { draft } = await createExperiment(app, owner, { status: 'published' });
    const participants = await Promise.all(Array.from({ length: 8 }, () => createTestUser()));
    // Each account joins twice at once: the counter must still count accounts.
    const responses = await Promise.all([...participants, ...participants].map((participant, index) => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/assignment`,
      headers: participant.headers,
      payload: { externalId: `panel-${index % participants.length}`, profile: '', contactAgain: false },
    })));
    expect(responses.map((response) => response.statusCode)).toEqual(Array(16).fill(200));
    const experiment = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } });
    expect(experiment.participantCount).toBe(8);
    expect(await prisma.researchExperimentUser.count({ where: { experimentId: draft.id } })).toBe(8);
  });
});

// PostgreSQL rejects U+0000 in text values (SQLite stored it); the API answers
// 400 VALIDATION before any query instead of a 500 from the database.
describe('NUL characters in client input', () => {
  let app: FastifyInstance;
  let user: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    user = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  const expectNulRejected = (response: { statusCode: number; json: () => unknown }) => {
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: { code: 'VALIDATION', message: 'Text must not contain NUL (U+0000) characters' } });
  };

  it('rejects NUL in JSON bodies, query strings and path parameters', async () => {
    const { id } = await createTestVideo({ ownerId: user.id });
    expectNulRejected(await app.inject({
      method: 'POST', url: `/api/v1/videos/${id}/comments`, headers: user.headers, payload: { text: 'a\u0000b' },
    }));
    expectNulRejected(await app.inject({ method: 'GET', url: '/api/v1/videos/search?q=a%00b' }));
    expectNulRejected(await app.inject({ method: 'GET', url: '/api/v1/videos/a%00b' }));
    // Still fine without it.
    expect((await app.inject({
      method: 'POST', url: `/api/v1/videos/${id}/comments`, headers: user.headers, payload: { text: 'a b' },
    })).statusCode).toBe(201);
  });

  it('rejects NUL in multipart upload fields', async () => {
    const { payload, headers } = multipartBody([
      { name: 'title', value: 'clip\u0000' },
      { name: 'file', filename: 'clip.mp4', contentType: 'video/mp4', data: mp4Bytes(8 * 1024) },
    ]);
    expectNulRejected(await app.inject({
      method: 'POST', url: '/api/v1/videos', headers: { ...user.headers, ...headers }, payload,
    }));
  });
});
