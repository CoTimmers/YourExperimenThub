import { mkdtempSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { normalizePlatformCapabilities, UPLOADS_DISABLED_CODE } from '../../frontend/src/lib/platformCapabilities.ts';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo, mp4Bytes, multipartBody } from './helpers/media.js';
import { TERMS_VERSION } from '../src/modules/account/terms.js';

// The open-source default (API-CONTRACT.md "Capabilities" and "Videos"):
// VIDEO_UPLOADS_ENABLED unset means no uploads. The test setup turns uploads
// on for the other suites; this file removes the variable before the app
// (and its config) is imported.
delete process.env.VIDEO_UPLOADS_ENABLED;
process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'yeh-uploads-disabled-'));

describe('a server with video uploads disabled (the default)', () => {
  let app: FastifyInstance;
  let researcher: TestUser;
  let participant: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let storage: typeof import('../src/lib/storage.js')['storage'];
  let config: typeof import('../src/config.js')['config'];

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    ({ storage } = await import('../src/lib/storage.js'));
    ({ config } = await import('../src/config.js'));
    researcher = await createTestUser({ accountType: 'researcher' });
    participant = await createTestUser({ accountType: 'participant' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    rmSync(process.env.UPLOAD_DIR!, { recursive: true, force: true });
  });

  function upload(headers: Record<string, string> = {}) {
    const { payload, headers: multipart } = multipartBody([
      { name: 'title', value: 'Not accepted here' },
      { name: 'file', filename: 'clip.mp4', contentType: 'video/mp4', data: mp4Bytes(64 * 1024) },
    ]);
    return app.inject({ method: 'POST', url: '/api/v1/videos', headers: { ...headers, ...multipart }, payload });
  }

  it('is off unless the operator enables it', () => {
    expect(config.VIDEO_UPLOADS_ENABLED).toBe(false);
  });

  it('says so in the public capabilities, without authentication', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/capabilities' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ videoUploads: false, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } });
    // The web app reads exactly these fields.
    expect(normalizePlatformCapabilities(response.json())).toEqual(response.json());
  });

  it('refuses every upload with 403 UPLOADS_DISABLED before authentication, capacity checks or the body', async () => {
    const save = vi.spyOn(storage, 'save');
    const freeBytes = vi.spyOn(storage, 'freeBytes');
    for (const headers of [{}, researcher.headers, participant.headers, { authorization: 'Bearer not-a-token' }]) {
      const response = await upload(headers);
      expect(response.statusCode).toBe(403);
      expect(response.json().error).toEqual({ code: UPLOADS_DISABLED_CODE, message: 'Video uploads are disabled on this server' });
    }
    expect(save).not.toHaveBeenCalled();
    expect(freeBytes).not.toHaveBeenCalled();
    expect(await prisma.video.count()).toBe(0);
    expect(await readdir(join(process.env.UPLOAD_DIR!, 'tmp')).catch(() => [] as string[])).toEqual([]);
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: researcher.id }, select: { storageUsedBytes: true } });
    expect(owner.storageUsedBytes).toBe(0n);
  });

  it('keeps stored videos playable and manageable: watch, stream, thumbnail, feed, search, edit, delete', async () => {
    const { id, bytes } = await createTestVideo({ ownerId: researcher.id, title: 'Stored before the switch', withThumb: true });

    const watch = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(watch.statusCode).toBe(200);
    const stream = await app.inject({ method: 'GET', url: watch.json().video.streamUrl, headers: { range: 'bytes=0-15' } });
    expect(stream.statusCode).toBe(206);
    expect(stream.rawPayload.equals(bytes.subarray(0, 16))).toBe(true);
    expect((await app.inject({ method: 'GET', url: watch.json().video.thumbnailUrl })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/videos?sort=latest' })).json().items.map((video: { id: string }) => video.id))
      .toEqual([id]);
    expect((await app.inject({ method: 'GET', url: '/api/v1/videos/search?q=switch' })).json().items).toHaveLength(1);

    // Editing metadata and deleting create no media: owners keep both.
    const renamed = await app.inject({
      method: 'PATCH', url: `/api/v1/videos/${id}`, headers: researcher.headers, payload: { title: 'Renamed', visibility: 'unlisted' },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().video).toMatchObject({ title: 'Renamed', visibility: 'unlisted' });
    expect((await app.inject({ method: 'GET', url: '/api/v1/videos/mine', headers: researcher.headers })).json().items).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/videos/${id}`, headers: researcher.headers })).statusCode).toBe(204);
    expect(await prisma.video.count()).toBe(0);
  });
});
