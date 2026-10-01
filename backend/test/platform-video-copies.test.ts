import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import { createExperiment, experimentDatabase, experimentDraft, putExperiment, videoRow } from './helpers/research.js';
import { bearer } from './helpers/session.js';

// Platform video rows copy the catalog's details (platform-video-copies.ts,
// API-CONTRACT.md "Video ids"): never the client's, blanked while the video is
// deleted or private — in the participant payload, the owner's tables, the
// shared dataset and the stored rows — and refreshed by every catalog change.
// A study adds platform videos only under the picker's rules (R5).

const PASSWORD = 'password123';

type VideoView = {
  videoId: string; title: string; description: string; tags: string; channelTitle: string; thumbnailUrl: string; playable: boolean;
};

describe('platform video copies', () => {
  let app: FastifyInstance;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let payloads: typeof import('../src/modules/research/study-payload.js');

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    payloads = await import('../src/modules/research/study-payload.js');
  });
  afterAll(async () => {
    await app.close();
  });

  const platformRow = (videoId: string, position = 1, overrides: Record<string, unknown> = {}) =>
    videoRow('placeholder', videoId, {
      source: 'platform', sourceId: videoId, url: `/watch/${videoId}`, title: 'Client label', description: 'Client text',
      channelTitle: 'Client channel', tags: 'client', thumbnailUrl: '', enrichmentStatus: 'pending', enrichedAt: '', position, ...overrides,
    });

  /** The anonymous participant payload's row of `videoId` (the probe window is ended first). */
  async function payloadRow(code: string, videoId: string): Promise<VideoView> {
    payloads.expireStudyPayloadProbes();
    const response = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${code}` });
    expect(response.statusCode, response.body).toBe(200);
    return (response.json().database.videos as VideoView[]).find((row) => row.videoId === videoId)!;
  }

  async function tableRow(user: TestUser, path: string, videoId: string): Promise<VideoView> {
    const response = await app.inject({ method: 'GET', url: `/api/v1/research/${path}/tables/videos?limit=100`, headers: user.headers });
    expect(response.statusCode, response.body).toBe(200);
    return (response.json().items as VideoView[]).find((row) => row.videoId === videoId)!;
  }

  const blank = { title: '', description: '', tags: '', channelTitle: '', thumbnailUrl: '' };

  it('copies the catalog\'s details, never the client\'s, and keeps only ids in the stored selection', async () => {
    const channel = await createTestUser({ accountType: 'researcher' });
    const owner = await createTestUser({ accountType: 'researcher' });
    const { id } = await createTestVideo({ ownerId: channel.id, title: 'Stimulus A', description: 'About A', tags: 'art,music', withThumb: true });
    const { draft } = await createExperiment(app, owner, {
      status: 'published', datasetMode: 'platform', videoIds: `${id} | Client label\n# a comment`,
    }, { videos: [platformRow(id)] });

    const stored = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id }, select: { videoIds: true } });
    expect(stored.videoIds).toBe(id);
    expect(await prisma.researchExperimentVideo.findUniqueOrThrow({ where: { experimentId_videoId: { experimentId: draft.id, videoId: id } } }))
      .toMatchObject({
        title: 'Stimulus A', description: 'About A', tags: 'art|music', channelTitle: `Test ${channel.handle}`,
        thumbnailUrl: `/media/videos/${id}/thumb`,
      });
    const read = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    expect(read.json().experiment.videoIds).toBe(id);
  });

  it('blanks the details while a video is private or deleted, and follows edits and the channel name (public → private → public)', async () => {
    const channel = await createTestUser({ accountType: 'researcher' });
    const owner = await createTestUser({ accountType: 'researcher' });
    const colleague = await createTestUser({ accountType: 'researcher' });
    const { id } = await createTestVideo({
      ownerId: channel.id, title: 'My family holiday', description: 'Personal description', tags: 'private-tag', withThumb: true,
    });
    const { draft } = await createExperiment(app, owner, { status: 'published', datasetMode: 'platform', videoIds: id, shareData: true }, {
      videos: [platformRow(id)],
    });
    const shown = {
      title: 'My family holiday', description: 'Personal description', tags: 'private-tag', channelTitle: `Test ${channel.handle}`,
      thumbnailUrl: `/media/videos/${id}/thumb`,
    };
    expect(await payloadRow(draft.code, id)).toMatchObject({ ...shown, playable: true });

    // The channel makes the video private: gone from every study view.
    const hide = await app.inject({ method: 'PATCH', url: `/api/v1/videos/${id}`, headers: channel.headers, payload: { visibility: 'private' } });
    expect(hide.statusCode, hide.body).toBe(200);
    expect(await payloadRow(draft.code, id)).toMatchObject({ ...blank, playable: false });
    expect(await tableRow(owner, `experiments/${draft.id}`, id)).toMatchObject(blank);
    expect(await tableRow(colleague, `shared-datasets/${draft.id}`, id)).toMatchObject(blank);
    const exported = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/export?format=json&table=videos`, headers: owner.headers });
    expect(exported.body).not.toContain('Personal description');
    // A re-enrichment does not bring them back.
    const enriched = await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/videos/enrich`, headers: owner.headers, payload: { force: true },
    });
    expect(enriched.statusCode, enriched.body).toBe(200);
    expect(await payloadRow(draft.code, id)).toMatchObject({ ...blank, playable: false });
    const dump = JSON.stringify(await prisma.researchExperimentVideo.findMany({ where: { videoId: id } }));
    for (const trace of ['My family holiday', 'Personal description', 'private-tag', `Test ${channel.handle}`]) expect(dump).not.toContain(trace);

    // Public again, renamed; then the channel renames itself.
    const show = await app.inject({
      method: 'PATCH', url: `/api/v1/videos/${id}`, headers: channel.headers, payload: { visibility: 'public', title: 'Renamed' },
    });
    expect(show.statusCode, show.body).toBe(200);
    expect(await payloadRow(draft.code, id)).toMatchObject({ ...shown, title: 'Renamed', playable: true });
    const renamed = await app.inject({ method: 'PATCH', url: '/api/v1/channels/me', headers: channel.headers, payload: { displayName: 'New Channel' } });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(await payloadRow(draft.code, id)).toMatchObject({ channelTitle: 'New Channel' });
    expect(await tableRow(colleague, `shared-datasets/${draft.id}`, id)).toMatchObject({ title: 'Renamed', channelTitle: 'New Channel' });

    // Deleted: the study keeps its row, without any detail.
    const removed = await app.inject({ method: 'DELETE', url: `/api/v1/videos/${id}`, headers: channel.headers });
    expect(removed.statusCode).toBe(204);
    expect(await payloadRow(draft.code, id)).toMatchObject({ ...blank, playable: false });
  });

  it('blanks the details of every video of an account that is deleted', async () => {
    const channel = await createTestUser({ accountType: 'researcher' });
    const owner = await createTestUser({ accountType: 'researcher' });
    const { id } = await createTestVideo({ ownerId: channel.id, title: 'My family holiday', description: 'Personal description' });
    const { draft } = await createExperiment(app, owner, { status: 'published', datasetMode: 'platform', videoIds: id }, {
      videos: [platformRow(id)],
    });
    expect(await payloadRow(draft.code, id)).toMatchObject({ title: 'My family holiday', channelTitle: `Test ${channel.handle}` });
    const deleted = await app.inject({ method: 'DELETE', url: '/api/v1/account', headers: bearer(channel.accessToken), payload: { password: PASSWORD } });
    expect(deleted.statusCode, deleted.body).toBe(204);
    expect(await prisma.user.findUnique({ where: { id: channel.id } })).toBeNull();
    expect(await payloadRow(draft.code, id)).toMatchObject({ ...blank, playable: false });
    const dump = JSON.stringify(await prisma.researchExperimentVideo.findMany({ where: { videoId: id } }));
    for (const trace of ['My family holiday', 'Personal description', `Test ${channel.handle}`]) expect(dump).not.toContain(trace);
  });

  it('adds platform videos under the picker\'s rules only: public ones, or the owner\'s own uploads that are not private (R5)', async () => {
    const owner = await createTestUser({ accountType: 'researcher' });
    const other = await createTestUser({ accountType: 'researcher' });
    const othersPublic = await createTestVideo({ ownerId: other.id });
    const othersUnlisted = await createTestVideo({ ownerId: other.id, visibility: 'unlisted', title: 'Unlisted of someone else' });
    const othersPrivate = await createTestVideo({ ownerId: other.id, visibility: 'private' });
    const ownUnlisted = await createTestVideo({ ownerId: owner.id, visibility: 'unlisted' });
    const ownPrivate = await createTestVideo({ ownerId: owner.id, visibility: 'private' });
    const unknown = '00000000-0000-4000-8000-000000000001';

    for (const refused of [othersUnlisted.id, othersPrivate.id, ownPrivate.id, unknown]) {
      for (const datasetMode of ['platform', 'existing'] as const) {
        const draft = experimentDraft({ datasetMode, videoIds: datasetMode === 'platform' ? `${othersPublic.id}\n${refused}` : '' });
        const response = await putExperiment(app, owner, draft, experimentDatabase(draft, {
          videos: [platformRow(othersPublic.id, 1), platformRow(refused, 2)],
        }));
        expect(response.statusCode, `${datasetMode} ${refused}`).toBe(400);
        expect(response.json().error.message).toContain(`not available: ${refused}`);
        expect(response.json().error.message).not.toContain(othersPublic.id);
        expect(await prisma.researchExperiment.findUnique({ where: { id: draft.id } })).toBeNull();
      }
    }
    // Other accounts' unlisted titles never reached a study.
    expect(JSON.stringify(await prisma.researchExperimentVideo.findMany())).not.toContain('Unlisted of someone else');

    const { draft } = await createExperiment(app, owner, {
      status: 'published', datasetMode: 'platform', videoIds: `${othersPublic.id}\n${ownUnlisted.id}`,
    }, { videos: [platformRow(othersPublic.id, 1), platformRow(ownUnlisted.id, 2)] });
    // A video the study already has stays whatever it became; a new one follows the rules.
    await prisma.video.update({ where: { id: othersPublic.id }, data: { visibility: 'unlisted' } });
    const kept = await putExperiment(app, owner, { ...draft, name: 'Renamed study' }, experimentDatabase(draft, {
      videos: [platformRow(othersPublic.id, 1), platformRow(ownUnlisted.id, 2)],
    }));
    expect(kept.statusCode, kept.body).toBe(200);
    // An `existing` study (a dataset copy) carries platform rows under the same rules.
    const { draft: copy } = await createExperiment(app, owner, { datasetMode: 'existing' }, { videos: [platformRow(ownUnlisted.id, 1)] });
    const copied = await prisma.researchExperimentVideo.findUniqueOrThrow({
      where: { experimentId_videoId: { experimentId: copy.id, videoId: ownUnlisted.id } },
    });
    expect(copied).toMatchObject({ source: 'platform', title: ownUnlisted.video.title, channelTitle: `Test ${owner.handle}` });
  });

  it('copies a shared dataset that contains its author\'s unlisted videos, but never a private one', async () => {
    const author = await createTestUser({ accountType: 'researcher' });
    const copier = await createTestUser({ accountType: 'researcher' });
    const unlisted = await createTestVideo({ ownerId: author.id, visibility: 'unlisted', title: 'Shared unlisted stimulus' });
    const { draft: source } = await createExperiment(app, author, {
      status: 'published', datasetMode: 'platform', videoIds: unlisted.id,
    }, { videos: [platformRow(unlisted.id, 1)] });
    const copy = () => {
      const draft = experimentDraft({ datasetMode: 'existing' });
      return putExperiment(app, copier, draft, experimentDatabase(draft, { videos: [platformRow(unlisted.id, 1)] }));
    };

    // Not shared yet: someone else's unlisted video stays out of reach.
    expect((await copy()).statusCode).toBe(400);
    await prisma.researchExperiment.update({ where: { id: source.id }, data: { shareData: true } });
    const copied = await copy();
    expect(copied.statusCode, copied.body).toBe(200);
    // Made private afterwards: no new copy can take it.
    await prisma.video.update({ where: { id: unlisted.id }, data: { visibility: 'private' } });
    expect((await copy()).statusCode).toBe(400);
  });
});
