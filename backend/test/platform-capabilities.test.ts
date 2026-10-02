import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizePlatformCapabilities, UPLOADS_DISABLED_CODE } from '../../frontend/src/lib/platformCapabilities.ts';
import { normalizeResearchCapabilities } from '../../frontend/src/lib/researchCapabilities.ts';
import { TERMS_VERSION } from '../src/modules/account/terms.js';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';

// Uploads enabled (the test setup's VIDEO_UPLOADS_ENABLED=true, what an
// operator sets to accept them). The web app's capability readers must take
// exactly the fields the server sends (drift test), and the builder's
// "Videos on this platform" source follows `platformVideos`.
describe('platform and research capabilities', () => {
  let app: FastifyInstance;
  let researcher: TestUser;
  let other: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    researcher = await createTestUser({ accountType: 'researcher' });
    other = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  const researchCapabilities = async (user: TestUser) => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/research/capabilities', headers: user.headers });
    expect(response.statusCode).toBe(200);
    return response.json() as Record<string, unknown>;
  };

  it('publishes the upload switch and the web app reads exactly these fields', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/capabilities' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ videoUploads: true, accountEmails: true, emailVerificationRequired: true, privacy: { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: 30, logRetentionDays: null }, recaptchaSiteKey: '', gaMeasurementId: '', terms: { version: TERMS_VERSION, governingLaw: '', jurisdiction: '' } });
    expect(normalizePlatformCapabilities(response.json())).toEqual(response.json());
    const { UPLOADS_DISABLED_CODE: backendCode } = await import('../src/lib/errors.js');
    expect(UPLOADS_DISABLED_CODE).toBe(backendCode);
  });

  it('keeps the research capabilities and the web app reader in step', async () => {
    const body = await researchCapabilities(researcher);
    expect(Object.keys(normalizeResearchCapabilities(body)).sort()).toEqual(Object.keys(body).sort());
    expect(normalizeResearchCapabilities(body)).toEqual(body);
  });

  it('reports a usable platform video: anyone\'s public video or the caller\'s own unlisted one, never a private one', async () => {
    await prisma.video.deleteMany();
    expect((await researchCapabilities(researcher)).platformVideos).toBe(false);

    // Someone else's unlisted and private videos cannot be picked by this researcher.
    await createTestVideo({ ownerId: other.id, visibility: 'unlisted' });
    const privateVideo = await createTestVideo({ ownerId: other.id, visibility: 'private' });
    expect((await researchCapabilities(researcher)).platformVideos).toBe(false);
    // Their owner has an unlisted video to use.
    expect((await researchCapabilities(other)).platformVideos).toBe(true);

    // A public video is usable by every researcher.
    await prisma.video.update({ where: { id: privateVideo.id }, data: { visibility: 'public' } });
    expect((await researchCapabilities(researcher)).platformVideos).toBe(true);
  });
});
