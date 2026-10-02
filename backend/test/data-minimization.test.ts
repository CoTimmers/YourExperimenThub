import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import { createExperiment, videoRow } from './helpers/research.js';

// Data minimization (README.md "Privacy / GDPR"): identifiers the server
// derives cannot be recomputed from what someone knows about a person, and
// logs record no client address or query string.
describe('data minimization', () => {
  let app: FastifyInstance;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let owner: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    owner = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  const plainDigest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 20);

  it('derives open-code and invitation participant ids with a server key, not from the account id or email alone', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' }, { videos: [videoRow('placeholder', 'video-1')] });
    const participant = await createTestUser();
    const joined = await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: {},
    });
    const participantId = joined.json().participantId as string;
    expect(participantId).toMatch(/^p-[0-9a-f]{20}$/);
    expect(participantId).not.toBe(`p-${plainDigest(`${draft.id}:${participant.id}`)}`);
    // Stable: joining again gives the same id.
    const again = await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: {},
    });
    expect(again.json().participantId).toBe(participantId);

    const { draft: invite } = await createExperiment(app, owner, {
      status: 'published', participantMode: 'emailInvites', participantEmails: ['invitee@example.test'],
    }, { videos: [videoRow('placeholder', 'video-1')] });
    await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${invite.id}/invitations/send`, headers: owner.headers, payload: {} });
    const invitation = await prisma.researchExperimentInvitation.findFirstOrThrow({ where: { experimentId: invite.id } });
    expect(invitation.participantId).toMatch(/^invite-[0-9a-f]{20}$/);
    expect(invitation.participantId).not.toBe(`invite-${plainDigest(`${invite.id}:invitee@example.test`)}`);
  });

  it('keys an anonymous viewer\'s de-duplication row, so it cannot be matched against addresses', async () => {
    const { id: videoId } = await createTestVideo({ ownerId: owner.id });
    const viewed = await app.inject({
      method: 'POST', url: `/api/v1/videos/${videoId}/view`, remoteAddress: '203.0.113.7', headers: { 'user-agent': 'TestAgent/1.0' },
    });
    expect(viewed.statusCode).toBe(200);
    const [row] = await prisma.videoView.findMany({ where: { videoId } });
    expect(row!.viewerKey).toMatch(/^a:[0-9a-f]{32}$/);
    const unkeyed = createHash('sha256').update('203.0.113.7|TestAgent/1.0').digest('hex').slice(0, 32);
    expect(row!.viewerKey).not.toBe(`a:${unkeyed}`);
  });

  it('logs requests by method and path only', async () => {
    const { requestLogFields } = await import('../src/lib/logging.js');
    expect(requestLogFields({ method: 'GET', url: '/media/videos/abc/stream?t=secret-token' }))
      .toEqual({ method: 'GET', url: '/media/videos/abc/stream' });
    expect(requestLogFields({ method: 'GET', url: '/api/v1/videos/search?q=my+name' })).toEqual({ method: 'GET', url: '/api/v1/videos/search' });
    expect(Object.keys(requestLogFields({ method: 'POST', url: '/api/v1/auth/login' }))).toEqual(['method', 'url']);
  });
});
