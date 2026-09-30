import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser } from './helpers/integration.js';
import { mp4Bytes, multipartBody } from './helpers/media.js';

// Operators may open uploads to participant accounts explicitly.
process.env.ALLOW_PARTICIPANT_UPLOADS = 'true';
process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'yeh-upload-participants-'));

describe('ALLOW_PARTICIPANT_UPLOADS=true', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
    rmSync(process.env.UPLOAD_DIR!, { recursive: true, force: true });
  });

  it('lets participant accounts upload', async () => {
    const participant = await createTestUser({ accountType: 'participant' });
    const { payload, headers } = multipartBody([
      { name: 'title', value: 'Participant clip' },
      { name: 'file', filename: 'clip.mp4', contentType: 'video/mp4', data: mp4Bytes(64 * 1024) },
    ]);
    const response = await app.inject({
      method: 'POST', url: '/api/v1/videos', headers: { ...participant.headers, ...headers }, payload,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().video.channel.id).toBe(participant.id);
  });
});
