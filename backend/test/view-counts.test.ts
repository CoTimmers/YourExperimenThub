import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';

// View counters are buffered per replica (modules/videos/view-counts.ts): the
// dedup row and the watch history are written by the request, the viewCount
// increment by the next flush — periodic in production, on app close, or
// explicitly here.
describe('buffered view counts', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let viewCounts: typeof import('../src/modules/videos/view-counts.js')['viewCounts'];

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    ({ prisma } = await import('../src/lib/prisma.js'));
    ({ viewCounts } = await import('../src/modules/videos/view-counts.js'));
  });

  afterAll(async () => {
    await app.close();
  });

  const view = (target: FastifyInstance, id: string, viewer: string) =>
    target.inject({ method: 'POST', url: `/api/v1/videos/${id}/view`, headers: { 'user-agent': viewer } });
  const storedCount = async (id: string) =>
    (await prisma.video.findUniqueOrThrow({ where: { id }, select: { viewCount: true } })).viewCount;

  it('writes nothing to the video row until a flush, then the exact per-video totals', async () => {
    const a = await createTestVideo({ ownerId: owner.id, viewCount: 10 });
    const b = await createTestVideo({ ownerId: owner.id });
    const answers = [];
    for (const viewer of ['v1', 'v2', 'v3', 'v1']) answers.push((await view(app, a.id, viewer)).json());
    expect(answers).toEqual([{ counted: true }, { counted: true }, { counted: true }, { counted: false }]);
    for (const viewer of ['v1', 'v2']) expect((await view(app, b.id, viewer)).json()).toEqual({ counted: true });

    // Dedup rows are immediate (one per viewer and bucket) ...
    expect(await prisma.videoView.count({ where: { videoId: a.id } })).toBe(3);
    // ... the counters are not.
    expect(await storedCount(a.id)).toBe(10);
    expect(await storedCount(b.id)).toBe(0);
    expect(viewCounts.pendingVideos).toBe(2);

    await viewCounts.flush();
    expect(viewCounts.pendingVideos).toBe(0);
    expect(await storedCount(a.id)).toBe(13);
    expect(await storedCount(b.id)).toBe(2);
    // A repeat within the 6 h bucket still counts nothing.
    await view(app, a.id, 'v2');
    await viewCounts.flush();
    expect(await storedCount(a.id)).toBe(13);
  });

  it('loses and duplicates nothing when views and flushes interleave', async () => {
    const { id } = await createTestVideo({ ownerId: owner.id });
    const requests = Array.from({ length: 60 }, (_, i) => view(app, id, `concurrent-${i}`));
    const flushes = Array.from({ length: 6 }, () => viewCounts.flush());
    const responses = await Promise.all(requests);
    await Promise.all(flushes);
    expect(responses.every((response) => response.statusCode === 200 && response.json().counted === true)).toBe(true);
    await viewCounts.flush();
    expect(await storedCount(id)).toBe(60);
  });

  it('keeps the increments of a failed flush for the next one', async () => {
    const { id } = await createTestVideo({ ownerId: owner.id });
    await view(app, id, 'retry-a');
    await view(app, id, 'retry-b');
    const spy = vi.spyOn(prisma, '$executeRaw').mockRejectedValueOnce(new Error('database unavailable'));
    try {
      await expect(viewCounts.flush()).rejects.toThrow('database unavailable');
    } finally {
      spy.mockRestore();
    }
    expect(await storedCount(id)).toBe(0);
    await view(app, id, 'retry-c');
    await viewCounts.flush();
    expect(await storedCount(id)).toBe(3);
  });

  it('ignores videos deleted before the flush and writes large batches in chunks', async () => {
    const kept = await createTestVideo({ ownerId: owner.id });
    const removed = await createTestVideo({ ownerId: owner.id });
    await view(app, kept.id, 'x');
    await view(app, removed.id, 'x');
    await prisma.video.delete({ where: { id: removed.id } });
    // 2 500 ids that match no row: three UPDATE statements, no error.
    for (let i = 0; i < 2_500; i += 1) viewCounts.add(`missing-${i}`);
    await viewCounts.flush();
    expect(viewCounts.pendingVideos).toBe(0);
    expect(await storedCount(kept.id)).toBe(1);
  });

  it('answers 404 for a video that disappears between the check and the dedup insert', async () => {
    const { id } = await createTestVideo({ ownerId: owner.id });
    const spy = vi.spyOn(prisma.videoView, 'createMany').mockImplementationOnce((async () => {
      await prisma.video.delete({ where: { id } });
      return prisma.videoView.createMany({ data: [{ videoId: id, viewerKey: 'gone', bucket: 1 }] });
    }) as never);
    try {
      const response = await view(app, id, 'late');
      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('NOT_FOUND');
    } finally {
      spy.mockRestore();
    }
  });

  it('flushes on app close (the graceful-shutdown path of server.ts)', async () => {
    const second = await buildTestApp();
    const { id } = await createTestVideo({ ownerId: owner.id });
    await Promise.all([view(second, id, 'close-1'), view(second, id, 'close-2'), view(second, id, 'close-3')]);
    expect(await storedCount(id)).toBe(0);
    await second.close();
    expect(await storedCount(id)).toBe(3);
  });

  it('flushes periodically once started', async () => {
    const { ViewCountBuffer } = await import('../src/modules/videos/view-counts.js');
    const { id } = await createTestVideo({ ownerId: owner.id });
    const buffer = new ViewCountBuffer();
    buffer.add(id, 5);
    buffer.start(1_000, app.log);
    try {
      await vi.waitFor(async () => expect(await storedCount(id)).toBe(5), { timeout: 5_000, interval: 100 });
    } finally {
      buffer.stop();
    }
  });
});
