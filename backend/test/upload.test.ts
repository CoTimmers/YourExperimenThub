import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import {
  heicBytes,
  matroskaBytes,
  mp4Bytes,
  multipartBody,
  quickTimeBytes,
  webmBytes,
  type MultipartPart,
} from './helpers/media.js';

// Small limits so the suite can exceed them with tiny payloads. Read at config
// load, i.e. when the app is built.
process.env.MAX_UPLOAD_MB = '1';
process.env.USER_QUOTA_MB = '1';

const KB = 1024;

describe('video upload validation (no ffmpeg installed)', () => {
  let app: FastifyInstance;
  let user: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    user = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  function upload(
    owner: TestUser,
    file: { name?: string; filename: string; contentType: string; data: Buffer } | null,
    fields: Record<string, string> = { title: 'Test upload' },
  ) {
    const parts: MultipartPart[] = Object.entries(fields).map(([name, value]) => ({ name, value }));
    if (file) parts.push({ name: file.name ?? 'file', filename: file.filename, contentType: file.contentType, data: file.data });
    const { payload, headers } = multipartBody(parts);
    return app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { ...owner.headers, ...headers },
      payload,
    });
  }

  async function tempFiles(): Promise<string[]> {
    return readdir(join(process.env.UPLOAD_DIR!, 'tmp')).catch(() => []);
  }

  it('stores a valid mp4 without ffmpeg (duration 0, no thumbnail) and streams it back', async () => {
    const data = mp4Bytes(300 * KB);
    const response = await upload(user, { filename: 'clip.mp4', contentType: 'video/mp4', data }, {
      title: '  My clip  ',
      description: 'desc',
      tags: 'Art, art ,Music',
      visibility: 'unlisted',
    });
    expect(response.statusCode).toBe(201);
    const video = response.json().video;
    expect(video).toMatchObject({
      title: 'My clip',
      description: 'desc',
      tags: ['art', 'music'],
      visibility: 'unlisted',
      durationSec: 0,
      thumbnailUrl: null,
      myReaction: 'none',
    });
    expect(video.channel.id).toBe(user.id);
    const stream = await app.inject({ method: 'GET', url: video.streamUrl });
    expect(stream.statusCode).toBe(200);
    expect(stream.headers['content-type']).toBe('video/mp4');
    expect(stream.rawPayload.equals(data)).toBe(true);
    expect(await tempFiles()).toEqual([]);
  });

  it('stores a valid webm with its own content type', async () => {
    const response = await upload(user, { filename: 'clip.webm', contentType: 'video/webm', data: webmBytes(50 * KB) });
    expect(response.statusCode).toBe(201);
    const stream = await app.inject({ method: 'GET', url: response.json().video.streamUrl });
    expect(stream.headers['content-type']).toBe('video/webm');
  });

  it('rejects files whose bytes do not match the declared type', async () => {
    const cases = [
      { filename: 'x.mp4', contentType: 'video/mp4', data: Buffer.from('definitely not a video file'.repeat(40)) },
      { filename: 'x.mp4', contentType: 'video/mp4', data: heicBytes(20 * KB) },
      { filename: 'x.mp4', contentType: 'video/mp4', data: quickTimeBytes(20 * KB) },
      { filename: 'x.webm', contentType: 'video/webm', data: matroskaBytes(20 * KB) },
      { filename: 'x.webm', contentType: 'video/webm', data: mp4Bytes(20 * KB) },
      { filename: 'x.mp4', contentType: 'video/mp4', data: webmBytes(20 * KB) },
    ];
    for (const file of cases) {
      const response = await upload(user, file);
      expect(response.statusCode, file.filename).toBe(400);
      expect(response.json().error).toEqual({ code: 'VALIDATION', message: 'File content does not match its declared type' });
    }
    expect(await tempFiles()).toEqual([]);
  });

  it('rejects wrong extensions, declared types, missing file and invalid fields', async () => {
    const mp4 = mp4Bytes(20 * KB);
    expect((await upload(user, { filename: 'x.mov', contentType: 'video/mp4', data: mp4 })).statusCode).toBe(400);
    expect((await upload(user, { filename: 'x.mp4', contentType: 'application/octet-stream', data: mp4 })).statusCode).toBe(400);
    expect((await upload(user, { name: 'video', filename: 'x.mp4', contentType: 'video/mp4', data: mp4 })).statusCode).toBe(400);
    expect((await upload(user, null)).statusCode).toBe(400);
    const untitled = await upload(user, { filename: 'x.mp4', contentType: 'video/mp4', data: mp4 }, {});
    expect(untitled.statusCode).toBe(400);
    expect(untitled.json().error.code).toBe('VALIDATION');
    const tooManyTags = await upload(user, { filename: 'x.mp4', contentType: 'video/mp4', data: mp4 }, {
      title: 't', tags: 'a,b,c,d,e,f,g,h,i,j,k',
    });
    expect(tooManyTags.statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/v1/videos', payload: {} })).statusCode).toBe(401);
    expect(await tempFiles()).toEqual([]);
  });

  it('answers 413 when the file exceeds MAX_UPLOAD_MB and leaves nothing behind', async () => {
    const response = await upload(user, { filename: 'big.mp4', contentType: 'video/mp4', data: mp4Bytes(1024 * KB + 1) });
    expect(response.statusCode).toBe(413);
    expect(response.json().error).toEqual({ code: 'PAYLOAD_TOO_LARGE', message: 'File exceeds the 1 MB upload limit' });
    expect(await tempFiles()).toEqual([]);
  });

  it('enforces the per-user storage quota and releases it on delete', async () => {
    const heavy = await createTestUser({ accountType: 'researcher' });
    const first = await upload(heavy, { filename: 'a.mp4', contentType: 'video/mp4', data: mp4Bytes(600 * KB) });
    expect(first.statusCode).toBe(201);
    const second = await upload(heavy, { filename: 'b.mp4', contentType: 'video/mp4', data: mp4Bytes(600 * KB) });
    expect(second.statusCode).toBe(413);
    expect(second.json().error.code).toBe('QUOTA_EXCEEDED');
    // Another user's quota is separate.
    expect((await upload(user, { filename: 'c.mp4', contentType: 'video/mp4', data: mp4Bytes(300 * KB) })).statusCode).toBe(201);

    const removed = await app.inject({ method: 'DELETE', url: `/api/v1/videos/${first.json().video.id}`, headers: heavy.headers });
    expect(removed.statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: first.json().video.streamUrl })).statusCode).toBe(404);
    const third = await upload(heavy, { filename: 'd.mp4', contentType: 'video/mp4', data: mp4Bytes(600 * KB) });
    expect(third.statusCode).toBe(201);
    expect(await tempFiles()).toEqual([]);
  });
});
