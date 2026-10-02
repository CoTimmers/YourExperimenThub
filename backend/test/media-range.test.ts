import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser } from './helpers/integration.js';
import { createTestVideo, mp4Bytes } from './helpers/media.js';

describe('media streaming with Range requests', () => {
  let app: FastifyInstance;
  let videoId: string;
  let noThumbId: string;
  const bytes = mp4Bytes(2048);

  beforeAll(async () => {
    app = await buildTestApp();
    const owner = await createTestUser();
    videoId = (await createTestVideo({ ownerId: owner.id, bytes, withThumb: true })).id;
    noThumbId = (await createTestVideo({ ownerId: owner.id, bytes })).id;
  });

  afterAll(async () => {
    await app.close();
  });

  const stream = (range?: string) =>
    app.inject({ method: 'GET', url: `/media/videos/${videoId}/stream`, headers: range ? { range } : {} });

  it('serves the whole file with 200 when no Range is sent', async () => {
    const response = await stream();
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('video/mp4');
    expect(response.headers['accept-ranges']).toBe('bytes');
    expect(Number(response.headers['content-length'])).toBe(bytes.length);
    expect(response.rawPayload.equals(bytes)).toBe(true);
  });

  it('answers 206 with the exact slice for open, closed and suffix ranges', async () => {
    const closed = await stream('bytes=0-99');
    expect(closed.statusCode).toBe(206);
    expect(closed.headers['content-range']).toBe(`bytes 0-99/${bytes.length}`);
    expect(Number(closed.headers['content-length'])).toBe(100);
    expect(closed.rawPayload.equals(bytes.subarray(0, 100))).toBe(true);

    const open = await stream('bytes=2000-');
    expect(open.statusCode).toBe(206);
    expect(open.headers['content-range']).toBe(`bytes 2000-2047/${bytes.length}`);
    expect(open.rawPayload.equals(bytes.subarray(2000))).toBe(true);

    const suffix = await stream('bytes=-100');
    expect(suffix.statusCode).toBe(206);
    expect(suffix.headers['content-range']).toBe(`bytes 1948-2047/${bytes.length}`);
    expect(suffix.rawPayload.equals(bytes.subarray(1948))).toBe(true);

    // An end past EOF is clamped.
    const clamped = await stream('bytes=2040-9999');
    expect(clamped.statusCode).toBe(206);
    expect(clamped.headers['content-range']).toBe(`bytes 2040-2047/${bytes.length}`);
  });

  it('answers 416 for unsatisfiable or malformed ranges', async () => {
    for (const range of ['bytes=5000-', 'bytes=abc', 'bytes=10-5', 'bytes=-0', 'bytes=', 'bytes=0-10,20-30']) {
      const response = await stream(range);
      expect(response.statusCode, range).toBe(416);
      expect(response.headers['content-range']).toBe(`bytes */${bytes.length}`);
    }
  });

  it('serves thumbnails and 404s when there is none', async () => {
    const thumb = await app.inject({ method: 'GET', url: `/media/videos/${videoId}/thumb` });
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/jpeg');
    const none = await app.inject({ method: 'GET', url: `/media/videos/${noThumbId}/thumb` });
    expect(none.statusCode).toBe(404);
    const missing = await app.inject({ method: 'GET', url: '/media/videos/does-not-exist/stream' });
    expect(missing.statusCode).toBe(404);
  });
});
