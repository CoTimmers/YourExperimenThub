import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { mp4Bytes, multipartBody } from './helpers/media.js';

// Who may upload, and the platform-wide storage limits (API-CONTRACT.md
// "Videos"): researcher accounts only (ALLOW_PARTICIPANT_UPLOADS unset),
// MEDIA_TOTAL_MAX_GB across all users (default 50) and a MEDIA_MIN_FREE_GB
// floor on the media filesystem (default 5), both 507 STORAGE_FULL.
process.env.MAX_UPLOAD_MB = '1';
process.env.USER_QUOTA_MB = '1';
// A private media root: the spool-directory assertions and the sweep must not
// see (or delete) files of other test files running in parallel.
process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'yeh-upload-policy-'));

const KB = 1024;
const GIB = 1024n ** 3n;

describe('upload policy and platform storage limits', () => {
  let app: FastifyInstance;
  let researcher: TestUser;
  let participant: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let storage: typeof import('../src/lib/storage.js')['storage'];
  let filler: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    ({ storage } = await import('../src/lib/storage.js'));
    researcher = await createTestUser({ accountType: 'researcher' });
    participant = await createTestUser({ accountType: 'participant' });
    // Holds "other people's" accounted bytes for the platform-cap cases.
    filler = await createTestUser({ accountType: 'researcher' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await prisma.user.update({ where: { id: filler.id }, data: { storageUsedBytes: 0n } });
  });

  afterAll(async () => {
    await app.close();
    rmSync(process.env.UPLOAD_DIR!, { recursive: true, force: true });
  });

  function upload(owner: TestUser, bytes = 300 * KB) {
    const { payload, headers } = multipartBody([
      { name: 'title', value: 'Policy upload' },
      { name: 'file', filename: 'clip.mp4', contentType: 'video/mp4', data: mp4Bytes(bytes) },
    ]);
    return app.inject({ method: 'POST', url: '/api/v1/videos', headers: { ...owner.headers, ...headers }, payload });
  }

  const tempFiles = async () => readdir(join(process.env.UPLOAD_DIR!, 'tmp')).catch(() => [] as string[]);
  const usedBytes = async (user: TestUser) =>
    (await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { storageUsedBytes: true } })).storageUsedBytes;
  const videosOf = (user: TestUser) => prisma.video.count({ where: { ownerId: user.id } });

  it('refuses participant uploads with 403 before reading the file', async () => {
    const response = await upload(participant);
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toEqual({ code: 'FORBIDDEN', message: 'Only researcher accounts can upload videos' });
    expect(await videosOf(participant)).toBe(0);
    expect(await usedBytes(participant)).toBe(0n);
    expect(await tempFiles()).toEqual([]);
  });

  it('accepts researcher uploads', async () => {
    const response = await upload(researcher);
    expect(response.statusCode).toBe(201);
    expect(response.json().video.channel.id).toBe(researcher.id);
    // Leave the researcher's quota empty for the following cases.
    expect((await app.inject({
      method: 'DELETE', url: `/api/v1/videos/${response.json().video.id}`, headers: researcher.headers,
    })).statusCode).toBe(204);
  });

  it('answers 507 STORAGE_FULL before spooling when the platform cap is already reached', async () => {
    await prisma.user.update({ where: { id: filler.id }, data: { storageUsedBytes: 50n * GIB } });
    const response = await upload(researcher);
    expect(response.statusCode).toBe(507);
    expect(response.json().error).toEqual({
      code: 'STORAGE_FULL',
      message: 'Media storage is full; uploads are temporarily disabled',
    });
    expect(await usedBytes(researcher)).toBe(0n);
    expect(await tempFiles()).toEqual([]);
  });

  it('never overbooks the platform cap with concurrent uploads (atomic reservation)', async () => {
    // 1 MiB left under the 50 GiB cap: each 600 KiB upload fits alone (so both
    // pass the early check) but not both together.
    await prisma.user.update({ where: { id: filler.id }, data: { storageUsedBytes: 50n * GIB - 1024n * 1024n } });
    const second = await createTestUser({ accountType: 'researcher' });
    // Hold both requests at their early capacity check until both got there,
    // so both pass it and only the locked reservation can tell them apart.
    let arrivals = 0;
    let release!: () => void;
    const bothArrived = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(storage, 'freeBytes').mockImplementation(async () => {
      if (arrivals < 2) {
        arrivals += 1;
        if (arrivals === 2) release();
        await bothArrived;
      }
      return 100 * 1024 ** 3;
    });
    const responses = await Promise.all([upload(researcher, 600 * KB), upload(second, 600 * KB)]);
    const statuses = responses.map((response) => response.statusCode).sort();
    expect(statuses).toEqual([201, 507]);
    const loser = responses.find((response) => response.statusCode === 507)!;
    expect(loser.json().error.code).toBe('STORAGE_FULL');
    // Only the winner's bytes are accounted; the loser's reservation was rolled back.
    const accounted = (await usedBytes(researcher)) + (await usedBytes(second));
    expect(accounted).toBe(BigInt(mp4Bytes(600 * KB).length));
    expect((await videosOf(researcher)) + (await videosOf(second))).toBe(1);
    expect(await tempFiles()).toEqual([]);
    // Clean up the winner's video so later cases start from an empty quota.
    const winner = responses.find((response) => response.statusCode === 201)!.json().video;
    const owner = winner.channel.id === researcher.id ? researcher : second;
    await app.inject({ method: 'DELETE', url: `/api/v1/videos/${winner.id}`, headers: owner.headers });
  });

  it('answers 507 when the media filesystem is below its free-space floor (early check)', async () => {
    const free = vi.spyOn(storage, 'freeBytes').mockResolvedValue(4 * 1024 ** 3); // 4 GiB < 5 GiB floor
    const response = await upload(researcher);
    expect(response.statusCode).toBe(507);
    expect(response.json().error.code).toBe('STORAGE_FULL');
    expect(free).toHaveBeenCalledTimes(1);
    expect(await tempFiles()).toEqual([]);
    expect(await usedBytes(researcher)).toBe(0n);
  });

  it('re-checks the floor once the file is spooled and cleans up after a late 507', async () => {
    const free = vi.spyOn(storage, 'freeBytes')
      .mockResolvedValueOnce(100 * 1024 ** 3) // before the body: plenty
      .mockResolvedValueOnce(5 * 1024 ** 3 - 1); // after spooling: 1 byte under the floor
    const response = await upload(researcher);
    expect(response.statusCode).toBe(507);
    expect(free).toHaveBeenCalledTimes(2);
    expect(await tempFiles()).toEqual([]);
    expect(await usedBytes(researcher)).toBe(0n);
    expect(await videosOf(researcher)).toBe(0);
  });

  it('reports free space and sweeps only stale upload spool files', async () => {
    expect(await storage.freeBytes()).toBeGreaterThan(0);
    const tmp = join(process.env.UPLOAD_DIR!, 'tmp');
    await mkdir(tmp, { recursive: true });
    const stale = join(tmp, 'abandoned.mp4');
    const fresh = join(tmp, 'in-progress.mp4');
    await writeFile(stale, 'x');
    await writeFile(fresh, 'y');
    const sevenHoursAgo = new Date(Date.now() - 7 * 3600 * 1000);
    await utimes(stale, sevenHoursAgo, sevenHoursAgo);

    expect(await storage.sweep('tmp', 6 * 3600 * 1000)).toBe(1);
    expect(await tempFiles()).toEqual(['in-progress.mp4']);
    expect((await stat(fresh)).isFile()).toBe(true);
    expect(await storage.sweep('tmp', 0)).toBe(1);
    expect(await tempFiles()).toEqual([]);
    expect(await storage.sweep('no-such-prefix', 0)).toBe(0);
  });
});
