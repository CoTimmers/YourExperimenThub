import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import { experimentDraft, jsonResponse, type ExperimentDraft } from './helpers/research.js';

type Summary = {
  scanned: number;
  enriched: number;
  partial: number;
  skipped: number;
  failed: number;
  remaining: number;
};

describe('research video enrichment', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let enrichment: typeof import('../src/modules/research/enrichment.js');

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    ({ prisma } = await import('../src/lib/prisma.js'));
    enrichment = await import('../src/modules/research/enrichment.js');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await app.close();
  });

  const youtubeTestId = (index: number) => `vid${String(index).padStart(8, '0')}`;

  function stubOembed() {
    const fetchMock = vi.fn(async (url: string) => {
      const videoId = new URL(new URL(url).searchParams.get('url')!).searchParams.get('v');
      return jsonResponse({ title: `Title ${videoId}`, author_name: `Channel ${videoId}`, thumbnail_url: '' });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  /**
   * Inserts the experiment and its pending YouTube rows directly: the PUT route
   * starts a background enrichment batch after every save, which would race
   * the batches these tests measure.
   */
  async function pendingExperiment(videoCount: number): Promise<ExperimentDraft> {
    const draft = experimentDraft();
    const now = new Date();
    await prisma.researchExperiment.create({
      data: {
        id: draft.id,
        ownerId: owner.id,
        code: draft.code,
        name: draft.name,
        status: 'draft',
        datasetMode: 'videoIds',
        datasetName: 'Dataset',
        videoFormat: 'long',
        createdAt: now,
        updatedAt: now,
      },
    });
    await prisma.researchExperimentVideo.createMany({
      // Canonical YouTube rows: the bare 11-character id is videoId and sourceId.
      data: Array.from({ length: videoCount }, (_, index) => ({
        experimentId: draft.id,
        videoId: youtubeTestId(index),
        source: 'youtube',
        sourceId: youtubeTestId(index),
        title: '',
        url: `https://www.youtube.com/watch?v=${youtubeTestId(index)}`,
        thumbnailUrl: '',
        datasetName: 'Dataset',
        position: index,
        playable: true,
        enrichmentStatus: 'pending',
      })),
    });
    return draft;
  }

  function enrich(id: string, body: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${id}/videos/enrich`,
      headers: owner.headers,
      payload: body,
    });
  }

  it('processes bounded batches, reports remaining, and force re-marks every video', async () => {
    const fetchMock = stubOembed();
    const draft = await pendingExperiment(30);

    const first = await enrich(draft.id, { limit: 10 });
    expect(first.statusCode).toBe(200);
    const firstSummary = first.json().summary as Summary;
    expect(firstSummary).toMatchObject({ scanned: 10, partial: 10, failed: 0, remaining: 20 });
    expect(fetchMock).toHaveBeenCalledTimes(10);
    // Contract C15: the answer carries only the rows this batch updated.
    const updated = first.json().videos as Array<{ enrichmentStatus: string; metadataJson: string }>;
    expect(first.json()).not.toHaveProperty('database');
    expect(updated).toHaveLength(10);
    expect(updated.every((video) => video.enrichmentStatus === 'partial' && typeof video.metadataJson === 'string')).toBe(true);

    const tooLarge = await enrich(draft.id, { limit: 26 });
    expect(tooLarge.statusCode).toBe(400);

    let remaining = firstSummary.remaining;
    let rounds = 0;
    while (remaining > 0 && rounds < 5) {
      const response = await enrich(draft.id, { limit: 10 });
      const summary = response.json().summary as Summary;
      expect(summary.scanned).toBeGreaterThan(0);
      remaining = summary.remaining;
      rounds += 1;
    }
    expect(remaining).toBe(0);
    expect(rounds).toBe(2);
    const statuses = await prisma.researchExperimentVideo.groupBy({
      by: ['enrichmentStatus'],
      where: { experimentId: draft.id },
      _count: true,
    });
    expect(statuses).toEqual([{ enrichmentStatus: 'partial', _count: 30 }]);
    const enrichedRow = await prisma.researchExperimentVideo.findFirstOrThrow({ where: { experimentId: draft.id } });
    expect(enrichedRow.title).toMatch(/^Title vid/);
    expect(enrichedRow.enrichmentClaimId).toBe('');

    const idle = await enrich(draft.id, {});
    expect(idle.json().summary).toMatchObject({ scanned: 0, remaining: 0 });

    const forced = await enrich(draft.id, { force: true, limit: 25 });
    expect(forced.json().summary).toMatchObject({ scanned: 25, remaining: 5 });
    const again = await enrich(draft.id, { limit: 25 });
    expect(again.json().summary).toMatchObject({ scanned: 5, remaining: 0 });
  });

  it('claims rows so concurrent workers never enrich the same video, and recovers stale claims', async () => {
    const fetchMock = stubOembed();
    const draft = await pendingExperiment(6);
    await prisma.researchExperimentVideo.update({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: youtubeTestId(0) } },
      data: { enrichmentStatus: 'enriching', enrichmentClaimId: 'other-replica', enrichmentClaimedAt: new Date() },
    });
    await prisma.researchExperimentVideo.update({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: youtubeTestId(1) } },
      data: {
        enrichmentStatus: 'enriching',
        enrichmentClaimId: 'dead-replica',
        enrichmentClaimedAt: new Date(Date.now() - enrichment.ENRICHMENT_CLAIM_STALE_MS - 1_000),
      },
    });

    const [a, b] = await Promise.all([
      enrichment.enrichResearchExperimentVideos(draft.id, { limit: 25, inFlightWaitMs: 0 }),
      enrichment.enrichResearchExperimentVideos(draft.id, { limit: 25, inFlightWaitMs: 0 }),
    ]);
    // Five claimable rows (four pending + one stale claim); the live claim is
    // untouched and still counts as outstanding once both batches are done.
    expect(a.scanned + b.scanned).toBe(5);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const after = await enrichment.enrichResearchExperimentVideos(draft.id, { limit: 25, inFlightWaitMs: 0 });
    expect(after).toMatchObject({ scanned: 0, remaining: 1 });
    const live = await prisma.researchExperimentVideo.findUniqueOrThrow({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: youtubeTestId(0) } },
    });
    expect(live).toMatchObject({ enrichmentStatus: 'enriching', enrichmentClaimId: 'other-replica' });
    const recovered = await prisma.researchExperimentVideo.findUniqueOrThrow({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: youtubeTestId(1) } },
    });
    expect(recovered).toMatchObject({ enrichmentStatus: 'partial', enrichmentClaimId: '' });
  });

  it('waits for batches held by another claimant instead of reporting nothing to do', async () => {
    stubOembed();
    const draft = await pendingExperiment(2);
    await prisma.researchExperimentVideo.updateMany({
      where: { experimentId: draft.id },
      data: { enrichmentStatus: 'enriching', enrichmentClaimId: 'save-batch', enrichmentClaimedAt: new Date() },
    });
    // The other claimant (e.g. the batch started by a save) finishes while the
    // call waits for it: triggered from inside the wait (its first poll), not
    // by a wall-clock timer that could fire before the request even started.
    let finished = false;
    enrichment.enrichmentWaitHooks.onPoll = async (experimentId) => {
      if (experimentId !== draft.id || finished) return;
      finished = true;
      await prisma.researchExperimentVideo.updateMany({
        where: { experimentId: draft.id, enrichmentClaimId: 'save-batch' },
        data: { enrichmentStatus: 'partial', enrichmentClaimId: '', enrichmentClaimedAt: null, title: 'Done', enrichedAt: new Date().toISOString() },
      });
    };

    let response: Awaited<ReturnType<typeof enrich>>;
    try {
      response = await enrich(draft.id, {});
    } finally {
      delete enrichment.enrichmentWaitHooks.onPoll;
    }
    expect(finished).toBe(true);
    expect(response.statusCode).toBe(200);
    expect(response.json().summary).toMatchObject({ scanned: 0, remaining: 0 });
    // Rows another claimant finished while the call waited come back too.
    const videos = response.json().videos as Array<{ enrichmentStatus: string; title: string }>;
    expect(videos.map((video) => [video.enrichmentStatus, video.title])).toEqual([['partial', 'Done'], ['partial', 'Done']]);
  });

  it('fills platform video rows from the platform catalog, without any network call', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}, 500));
    vi.stubGlobal('fetch', fetchMock);
    const channel = await createTestUser({ accountType: 'researcher' });
    const { id: publicId } = await createTestVideo({
      ownerId: channel.id, title: 'Stimulus A', description: 'About A', tags: 'art,music', withThumb: true, viewCount: 42,
    });
    const { id: unlistedId } = await createTestVideo({ ownerId: channel.id, title: 'Stimulus B', visibility: 'unlisted' });
    const { id: privateId } = await createTestVideo({ ownerId: channel.id, title: 'Hidden', visibility: 'private' });
    await prisma.video.update({ where: { id: publicId }, data: { durationSec: 37, likeCount: 5, commentCount: 1 } });
    const draft = experimentDraft({ datasetMode: 'platform' });
    const now = new Date();
    await prisma.researchExperiment.create({
      data: {
        id: draft.id, ownerId: owner.id, code: draft.code, name: draft.name, status: 'draft', datasetMode: 'platform',
        datasetName: 'Platform', videoFormat: 'long', createdAt: now, updatedAt: now,
      },
    });
    const platformRow = (videoId: string, position: number) => ({
      experimentId: draft.id, videoId, source: 'platform', sourceId: videoId, title: `Platform video ${position}`,
      url: `/watch/${videoId}`, thumbnailUrl: '', datasetName: 'Platform', position, playable: true, enrichmentStatus: 'pending',
    });
    await prisma.researchExperimentVideo.createMany({
      data: [
        platformRow(publicId, 1),
        platformRow(unlistedId, 2),
        platformRow(privateId, 3),
        { ...platformRow('platform-feed', 4), sourceId: 'platform-feed' },
        platformRow('00000000-0000-4000-8000-000000000000', 5),
      ],
    });

    const response = await enrich(draft.id, {});
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().summary).toMatchObject({ scanned: 5, enriched: 2, partial: 2, skipped: 1, failed: 0, remaining: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    const rows = new Map((await prisma.researchExperimentVideo.findMany({ where: { experimentId: draft.id } }))
      .map((row) => [row.videoId, row]));
    expect(rows.get(publicId)).toMatchObject({
      enrichmentStatus: 'complete',
      title: 'Stimulus A',
      description: 'About A',
      channelTitle: `Test ${channel.handle}`,
      thumbnailUrl: `/media/videos/${publicId}/thumb`,
      providerUrl: `/watch/${publicId}`,
      durationSeconds: 37,
      viewCount: '42',
      likeCount: '5',
      commentCount: '1',
      tags: 'art|music',
      playable: true,
    });
    expect(rows.get(unlistedId)).toMatchObject({ enrichmentStatus: 'complete', title: 'Stimulus B', thumbnailUrl: '' });
    // Deleted or private: noted for the researcher, no catalog details copied (the
    // label the save wrote is blanked); playability follows the live visibility when the study is read.
    for (const id of [privateId, '00000000-0000-4000-8000-000000000000']) {
      expect(rows.get(id)).toMatchObject({
        enrichmentStatus: 'partial', playable: true, title: '', description: '', tags: '', channelTitle: '', thumbnailUrl: '',
      });
      expect(rows.get(id)!.enrichmentError).toMatch(/deleted or made private/);
    }
    expect(rows.get('platform-feed')).toMatchObject({ enrichmentStatus: 'skipped', enrichmentError: '' });
  });

  it('records failures per row and the global worker shares the claim logic', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'nope' }, 500));
    vi.stubGlobal('fetch', fetchMock);
    const draft = await pendingExperiment(3);

    const summary = await enrichment.enrichPendingResearchVideos({ limit: 2 });
    expect(summary.scanned).toBe(2);
    expect(summary.failed).toBe(2);
    expect(summary.remaining).toBeGreaterThanOrEqual(1);
    const failedRows = await prisma.researchExperimentVideo.findMany({
      where: { experimentId: draft.id, enrichmentStatus: 'error' },
    });
    expect(failedRows).toHaveLength(2);
    expect(failedRows[0]!.enrichmentError).toMatch(/HTTP 500/);
    expect(failedRows[0]!.enrichmentClaimId).toBe('');

    const stranger = await createTestUser({ accountType: 'researcher' });
    const hidden = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/videos/enrich`,
      headers: stranger.headers,
      payload: {},
    });
    expect(hidden.statusCode).toBe(404);
  });
});
