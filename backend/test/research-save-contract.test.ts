import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import {
  createExperiment,
  experimentDatabase,
  experimentDraft,
  interactionRow,
  participantUserRow,
  putExperiment,
  syncInteraction,
  syncVideo,
  videoRow,
} from './helpers/research.js';

// `PUT …/database` (API-CONTRACT.md "Saving a study"): what a save carries
// and what the server owns — sharing flags (REVIEW-1 L2), derived arm and
// questionnaire rows, tables left out of a save, enrichment that a stale
// builder copy can no longer overwrite (REVIEW-3 risk 2), the body limit of
// a 25 000-row import (REVIEW-3 C7), the questionnaire's structure under the
// lock, and the guessable-id warning of manual assignment.

describe('research save contract', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    owner = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  const patch = (id: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'PATCH', url: `/api/v1/research/experiments/${id}`, headers: owner.headers, payload });
  const stored = (id: string) => prisma.researchExperiment.findUniqueOrThrow({ where: { id } });

  it('takes `status` only on the save that creates the experiment; a save of an existing one refuses it (FIX-FE)', async () => {
    // Creation needs a status (draft or published)…
    const { status: _status, ...withoutStatus } = experimentDraft();
    const missing = await putExperiment(app, owner, withoutStatus as ReturnType<typeof experimentDraft>);
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.message).toContain('experiment.status');
    // …and later saves must not carry one: the stored status is changed by PATCH only.
    const { draft } = await createExperiment(app, owner);
    const withStatus = await putExperiment(app, owner, { ...draft, status: 'draft' }, undefined, { keepStatus: true });
    expect(withStatus.statusCode).toBe(400);
    expect(withStatus.json().error.message).toContain('change it with PATCH');
    const plain = await putExperiment(app, owner, { ...draft, name: 'Renamed' }, {});
    expect(plain.statusCode, plain.body).toBe(200);
    expect((await stored(draft.id)).status).toBe('draft');
  });

  it('takes only the canonical dataset modes and video formats (the web app opens nothing else)', async () => {
    for (const [field, value] of [
      ['datasetMode', 'shared'],
      ['datasetMode', 'imported'],
      ['datasetMode', ''],
      ['videoFormat', 'medium'],
      ['videoFormat', 'LONG'],
    ] as const) {
      const draft = experimentDraft({ [field]: value });
      const refused = await putExperiment(app, owner, draft);
      expect(refused.statusCode, `${field}=${value}`).toBe(400);
      expect(refused.json().error.code).toBe('VALIDATION');
      expect(refused.json().error.message).toContain(`experiment.${field}`);
      expect(await prisma.researchExperiment.findUnique({ where: { id: draft.id } })).toBeNull();
    }
    for (const datasetMode of ['existing', 'videoIds', 'interactions', 'platform'] as const) {
      for (const videoFormat of ['long', 'short'] as const) {
        const draft = experimentDraft({ datasetMode, videoFormat });
        const saved = await putExperiment(app, owner, draft);
        expect(saved.statusCode, saved.body).toBe(200);
        expect(await stored(draft.id)).toMatchObject({ datasetMode, videoFormat });
        const read = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
        expect(read.json().experiment).toMatchObject({ datasetMode, videoFormat });
      }
    }
  });

  it('changes the sharing flags through PATCH only; a save keeps them (REVIEW-1 L2)', async () => {
    // A save cannot share (not even a new published study): 400, nothing stored.
    const refused = experimentDraft({ status: 'published', shareData: true });
    expect((await putExperiment(app, owner, refused)).statusCode).toBe(400);
    expect(await prisma.researchExperiment.count({ where: { id: refused.id } })).toBe(0);

    // A draft is never shared, so archiving it works (it used to 400 after a PUT stored shareData).
    const { draft } = await createExperiment(app, owner);
    expect((await stored(draft.id)).shareData).toBe(false);
    expect((await patch(draft.id, { status: 'archived' })).statusCode).toBe(200);

    // Published and shared through PATCH; later saves keep both flags.
    const { draft: study } = await createExperiment(app, owner, { status: 'published', algorithms: ['popularity'] });
    const shared = await patch(study.id, { shareData: true, shareAlgorithm: true });
    expect(shared.statusCode).toBe(200);
    const syncVersion = shared.json().experiment.syncVersion as number;
    const saved = await putExperiment(app, owner, { ...study, syncVersion, name: 'Renamed' });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await stored(study.id)).toMatchObject({ shareData: true, shareAlgorithm: true, name: 'Renamed' });
    // The arm rows follow the stored flag (not a client value).
    expect((await prisma.researchExperimentAlgorithm.findMany({ where: { experimentId: study.id } })).map((row) => row.shared))
      .toEqual([true]);
    expect((await patch(study.id, { shareAlgorithm: false })).statusCode).toBe(200);
    expect((await prisma.researchExperimentAlgorithm.findMany({ where: { experimentId: study.id } })).map((row) => row.shared))
      .toEqual([false]);
    // Sharing still requires a published study.
    expect((await patch(study.id, { status: 'draft' })).statusCode).toBe(400);
  });

  it('saves the draft\'s sharing choice and applies it when the study is published, from any client', async () => {
    const shared = (id: string) => stored(id).then((row) => [row.status, row.shareData, row.shareDataOnPublish]);
    // A draft stores the choice; it does not share yet.
    const { draft } = await createExperiment(app, owner, { shareDataOnPublish: true });
    expect(await shared(draft.id)).toEqual(['draft', false, true]);
    const read = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
    expect(read.json().experiment).toMatchObject({ shareData: false, shareDataOnPublish: true });
    // A later save changes the choice like any draft field.
    const off = await putExperiment(app, owner, { ...draft, shareDataOnPublish: false });
    expect(off.statusCode, off.body).toBe(200);
    expect(await shared(draft.id)).toEqual(['draft', false, false]);
    const on = await putExperiment(app, owner, { ...draft, syncVersion: 2, shareDataOnPublish: true });
    expect(on.statusCode, on.body).toBe(200);

    // Publishing (a bare status PATCH, e.g. from another browser) applies the choice in the same update.
    const published = await patch(draft.id, { status: 'published' });
    expect(published.statusCode, published.body).toBe(200);
    expect(published.json().experiment).toMatchObject({ status: 'published', shareData: true, shareDataOnPublish: true });
    expect(await shared(draft.id)).toEqual(['published', true, true]);
    const library = await app.inject({ method: 'GET', url: '/api/v1/research/shared-datasets', headers: owner.headers });
    expect(library.json().items.map((item: { id: string }) => item.id)).toContain(draft.id);

    // Unpublishing withdraws the dataset but keeps the choice; publishing again re-applies it.
    expect((await patch(draft.id, { status: 'draft', shareData: false })).statusCode).toBe(200);
    expect(await shared(draft.id)).toEqual(['draft', false, true]);
    expect((await patch(draft.id, { status: 'published' })).statusCode).toBe(200);
    expect(await shared(draft.id)).toEqual(['published', true, true]);

    // An explicit choice on a published study wins and becomes the study's choice.
    expect((await patch(draft.id, { shareData: false })).statusCode).toBe(200);
    expect(await shared(draft.id)).toEqual(['published', false, false]);
    expect((await patch(draft.id, { status: 'draft' })).statusCode).toBe(200);
    expect((await patch(draft.id, { status: 'published' })).statusCode).toBe(200);
    expect(await shared(draft.id)).toEqual(['published', false, false]);
    // An explicit value in the publishing PATCH wins over the stored choice.
    const { draft: other } = await createExperiment(app, owner, { shareDataOnPublish: true });
    expect((await patch(other.id, { status: 'published', shareData: false })).statusCode).toBe(200);
    expect(await shared(other.id)).toEqual(['published', false, false]);
    // Re-publishing a published study changes nothing.
    expect((await patch(other.id, { status: 'published' })).statusCode).toBe(200);
    expect(await shared(other.id)).toEqual(['published', false, false]);

    // A study created published applies the choice at once; a draft never shares.
    const { draft: direct } = await createExperiment(app, owner, { status: 'published', shareDataOnPublish: true });
    expect(await shared(direct.id)).toEqual(['published', true, true]);
    // Archiving a shared study still needs the explicit withdrawal.
    expect((await patch(direct.id, { status: 'archived' })).statusCode).toBe(400);
    expect((await patch(direct.id, { status: 'archived', shareData: false })).statusCode).toBe(200);
    expect(await shared(direct.id)).toEqual(['archived', false, true]);
    // Restoring an archived study as a draft does not share it.
    expect((await patch(direct.id, { status: 'draft' })).statusCode).toBe(200);
    expect(await shared(direct.id)).toEqual(['draft', false, true]);

    // Participants never see the choice.
    const participantView = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${direct.code}` });
    expect(participantView.statusCode).toBe(404);
    const { draft: open } = await createExperiment(app, owner, { status: 'published', shareDataOnPublish: true });
    const payload = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${open.code}`, headers: owner.headers });
    expect(payload.json().experiment).toMatchObject({ shareData: false, shareDataOnPublish: false });
  });

  it('stores whether a video belongs to the dataset (inDataset) and locks it with the other video fields', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' }, {
      videos: [
        videoRow('placeholder', 'video-1', { position: 1 }),
        videoRow('placeholder', 'warmup-only', { position: 2, inDataset: false }),
      ],
    });
    const rows = await prisma.researchExperimentVideo.findMany({ where: { experimentId: draft.id }, orderBy: { position: 'asc' } });
    expect(rows.map((row) => [row.videoId, row.inDataset])).toEqual([['video-1', true], ['warmup-only', false]]);
    const table = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/videos`, headers: owner.headers });
    expect(table.json().items.map((row: { videoId: string; inDataset: boolean }) => [row.videoId, row.inDataset]))
      .toEqual([['video-1', true], ['warmup-only', false]]);
    const summary = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
    expect(summary.json().database.videos.map((row: { inDataset: boolean }) => row.inDataset)).toEqual([true, false]);
    const csv = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/export?format=csv&table=videos`, headers: owner.headers });
    expect(csv.body.split('\r\n')[0]).toMatch(/,playable,inDataset$/);
    // Participants do not get it (their video rows are an allow-list).
    const participantView = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    expect(participantView.json().database.videos[0]).not.toHaveProperty('inDataset');

    // Once collection started, flipping it is a content change of the imports.
    const participant = await createTestUser({ accountType: 'participant' });
    expect((await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: {},
    })).statusCode).toBe(200);
    const flipped = await putExperiment(app, owner, draft, experimentDatabase(draft, {
      videos: [
        videoRow('placeholder', 'video-1', { position: 1 }),
        videoRow('placeholder', 'warmup-only', { position: 2, inDataset: true }),
      ],
    }));
    expect(flipped.statusCode).toBe(409);
    expect(flipped.json().error.message).toContain('dataset membership');
    const same = await putExperiment(app, owner, draft, experimentDatabase(draft, {
      videos: [
        videoRow('placeholder', 'video-1', { position: 1 }),
        videoRow('placeholder', 'warmup-only', { position: 2, inDataset: false }),
      ],
    }));
    expect(same.statusCode, same.body).toBe(200);
  });

  it('keeps "shared ⇒ published" under concurrent PATCHes (REVIEW-1B risk 4)', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { draft } = await createExperiment(app, owner, { status: 'published' });
      const [archive, share] = await Promise.all([patch(draft.id, { status: 'archived' }), patch(draft.id, { shareData: true })]);
      const row = await stored(draft.id);
      expect(row.status === 'archived' && row.shareData, `${archive.statusCode} ${share.statusCode}`).toBe(false);
      expect([archive.statusCode, share.statusCode]).toContain(200);
    }
  });

  it('derives the arm and questionnaire rows from the draft', async () => {
    const { draft } = await createExperiment(app, owner, {
      algorithms: ['popularity', 'item-knn'],
      endFormEnabled: true,
      questions: [{ id: 'q-trust', text: 'Do you trust it?', type: 'agreement' }, { id: 'q-why', text: 'Why?', type: 'text' }],
      trainBeforeStart: true,
      warmupInteractions: 3,
    });
    expect((await prisma.researchExperimentAlgorithm.findMany({ where: { experimentId: draft.id }, orderBy: { algorithmId: 'asc' } }))
      .map((row) => [row.algorithmId, row.label, row.source, row.shared, row.trainBeforeStart, row.warmupInteractions]))
      .toEqual([
        ['item-knn', 'Item-item collaborative filtering', 'baseline', false, true, 3],
        ['popularity', 'Popularity baseline', 'baseline', false, true, 3],
      ]);
    expect((await prisma.researchExperimentFeedbackQuestion.findMany({ where: { experimentId: draft.id }, orderBy: { position: 'asc' } }))
      .map((row) => [row.questionId, row.text, row.type, row.position]))
      .toEqual([['q-trust', 'Do you trust it?', 'agreement', 1], ['q-why', 'Why?', 'text', 2]]);
    // Duplicate question ids are refused (they key the answers).
    const duplicate = await putExperiment(app, owner, experimentDraft({
      questions: [{ id: 'q', text: 'A', type: 'text' }, { id: 'q', text: 'B', type: 'text' }],
    }));
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json().error.message).toMatch(/Question ids must be unique/);
  });

  it('keeps a table the save leaves out, and replaces only the tables it sends', async () => {
    const { draft } = await createExperiment(app, owner, {}, {
      videos: [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 })],
      users: [participantUserRow('placeholder', 'IMP-0001-kept-row')],
      interactions: [interactionRow('placeholder', 'IMP-0001-kept-row', { interactionId: 'imp-kept', videoId: 'video-1' })],
    });
    const counts = async () => ({
      videos: await prisma.researchExperimentVideo.count({ where: { experimentId: draft.id } }),
      users: await prisma.researchExperimentUser.count({ where: { experimentId: draft.id } }),
      interactions: await prisma.researchExperimentInteraction.count({ where: { experimentId: draft.id } }),
    });
    // Nothing sent: every imported table is kept (and no raw blob is needed either).
    const renamed = await putExperiment(app, owner, { ...draft, syncVersion: 1, name: 'Renamed' }, {});
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(await counts()).toEqual({ videos: 2, users: 1, interactions: 1 });
    // Only the videos: users and interactions stay.
    const videosOnly = await putExperiment(app, owner, { ...draft, syncVersion: 2 }, { videos: [syncVideo(videoRow(draft.id, 'video-1'))] });
    expect(videosOnly.statusCode, videosOnly.body).toBe(200);
    expect(await counts()).toEqual({ videos: 1, users: 1, interactions: 1 });
    // An empty list is a replacement.
    const cleared = await putExperiment(app, owner, { ...draft, syncVersion: 3 }, { interactions: [] });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(await counts()).toEqual({ videos: 1, users: 1, interactions: 0 });
    // Duplicate ids in a table are a 400, not a server error.
    const duplicates = await putExperiment(app, owner, { ...draft, syncVersion: 4 }, {
      interactions: [interactionRow(draft.id, 'u', { interactionId: 'x' }), interactionRow(draft.id, 'u', { interactionId: 'x' })].map(syncInteraction),
    });
    expect(duplicates.statusCode).toBe(400);
    expect(duplicates.json().error.message).toMatch(/Duplicate id "x" in interactions/);
  });

  it('never lets a stale builder copy overwrite what enrichment wrote (REVIEW-3 risk 2)', async () => {
    const { draft } = await createExperiment(app, owner, {}, {
      videos: [videoRow('placeholder', 'video-1', {
        title: 'Placeholder title', description: '', channelTitle: '', publishedAt: '', durationSeconds: 0, viewCount: '',
        likeCount: '', commentCount: '', tags: '', enrichmentStatus: 'partial', enrichedAt: '2026-01-01T00:00:00.000Z',
        enrichmentError: 'Provide a YouTube API key', datasetName: 'First name',
      })],
    });
    // The builder loaded that row; then a full enrichment ran.
    const enriched = {
      title: 'Enriched title', description: 'Full description', channelTitle: 'Channel', publishedAt: '2025-05-05T00:00:00Z',
      durationSeconds: 321, viewCount: '1000', likeCount: '10', commentCount: '1', tags: 'a|b', metadataJson: { provider: 'youtube-data-api' },
      enrichmentStatus: 'complete', enrichedAt: '2026-02-02T00:00:00.000Z', enrichmentError: '', playable: false,
    };
    await prisma.researchExperimentVideo.update({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-1' } },
      data: enriched,
    });
    // The builder saves its stale copy: identity fields apply, enrichment stays.
    const stale = videoRow(draft.id, 'video-1', {
      title: 'Placeholder title', description: '', channelTitle: '', publishedAt: '', durationSeconds: 0, viewCount: '', likeCount: '',
      commentCount: '', tags: '', metadataJson: '', enrichmentStatus: 'partial', enrichedAt: '2026-01-01T00:00:00.000Z',
      enrichmentError: 'Provide a YouTube API key', datasetName: 'Renamed dataset', position: 3, playable: true,
    });
    const saved = await putExperiment(app, owner, { ...draft, syncVersion: 1 }, { videos: [syncVideo(stale)] });
    expect(saved.statusCode, saved.body).toBe(200);
    const row = await prisma.researchExperimentVideo.findUniqueOrThrow({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-1' } },
    });
    expect(row).toMatchObject({ ...enriched, datasetName: 'Renamed dataset', position: 3 });

    // A slim row (identity fields only) keeps it too, and a claim in flight survives the save.
    await prisma.researchExperimentVideo.update({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-1' } },
      data: { enrichmentStatus: 'enriching', enrichmentClaimId: 'claim-in-flight', enrichmentClaimedAt: new Date() },
    });
    const slim = { videoId: 'video-1', source: 'directurl', sourceId: 'https://videos.test/video-1.mp4', title: '', url: 'https://videos.test/video-1.mp4', position: 0, playable: true };
    const slimSave = await putExperiment(app, owner, { ...draft, syncVersion: 2 }, { videos: [slim] });
    expect(slimSave.statusCode, slimSave.body).toBe(200);
    expect(await prisma.researchExperimentVideo.findUniqueOrThrow({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-1' } },
    })).toMatchObject({ title: 'Enriched title', durationSeconds: 321, enrichmentClaimId: 'claim-in-flight', position: 0 });

    // A title typed in the video list applies while the row was never enriched.
    const unenriched = await putExperiment(app, owner, { ...draft, syncVersion: 3 }, {
      videos: [slim, syncVideo(videoRow(draft.id, 'video-typed', { position: 1, title: 'First title', enrichedAt: '', enrichmentStatus: 'skipped' }))],
    });
    expect(unenriched.statusCode, unenriched.body).toBe(200);
    const retitled = await putExperiment(app, owner, { ...draft, syncVersion: 4 }, {
      videos: [slim, syncVideo(videoRow(draft.id, 'video-typed', { position: 1, title: 'Corrected title', enrichedAt: '', enrichmentStatus: 'skipped' }))],
    });
    expect(retitled.statusCode, retitled.body).toBe(200);
    expect((await prisma.researchExperimentVideo.findUniqueOrThrow({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-typed' } },
    })).title).toBe('Corrected title');
    expect((await prisma.researchExperimentVideo.findUniqueOrThrow({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-1' } },
    })).title).toBe('Enriched title');

    // A new video id takes the row as sent (e.g. copied from a shared dataset).
    const added = await putExperiment(app, owner, { ...draft, syncVersion: 5 }, {
      videos: [slim, syncVideo(videoRow(draft.id, 'video-new', { position: 1, title: 'Copied title', durationSeconds: 42 }))],
    });
    expect(added.statusCode, added.body).toBe(200);
    expect(await prisma.researchExperimentVideo.findUniqueOrThrow({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-new' } },
    })).toMatchObject({ title: 'Copied title', durationSeconds: 42 });
  });

  it('treats a video whose source, sourceId or url changes as a new video: playable and metadata from the save, enrichment pending (REVIEW-1B B3)', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'draft' }, {
      videos: [
        videoRow('x', 'v1', {
          source: 'unsupported', sourceId: 'not a url', url: 'not a url', playable: false, title: 'Broken line',
          durationSeconds: 5, enrichmentStatus: 'skipped', enrichedAt: '2025-01-02T00:00:00.000Z', enrichmentError: 'Unsupported video source.',
        }),
        videoRow('x', 'v2', { position: 1 }),
      ],
    });
    const v2Before = await prisma.researchExperimentVideo.findUniqueOrThrow({ where: { experimentId_videoId: { experimentId: draft.id, videoId: 'v2' } } });
    await prisma.researchExperimentVideo.update({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'v2' } },
      data: { enrichmentStatus: 'complete', enrichedAt: '2025-01-03T00:00:00.000Z', title: 'Enriched', playable: false },
    });
    const fixed = await putExperiment(app, owner, draft, experimentDatabase(draft, {
      videos: [
        videoRow('x', 'v1', {
          source: 'directurl', sourceId: 'https://videos.test/v1.mp4', url: 'https://videos.test/v1.mp4', title: 'Fixed title',
          durationSeconds: 0, playable: true, enrichmentStatus: 'pending', enrichedAt: '', enrichmentError: '',
        }),
        // Same identity: a stale builder copy still never overwrites the server's fields.
        videoRow('x', 'v2', { position: 1, title: 'Stale', playable: true }),
      ],
    }));
    expect(fixed.statusCode, fixed.body).toBe(200);
    const v1 = await prisma.researchExperimentVideo.findUniqueOrThrow({ where: { experimentId_videoId: { experimentId: draft.id, videoId: 'v1' } } });
    expect(v1).toMatchObject({
      source: 'directurl', url: 'https://videos.test/v1.mp4', title: 'Fixed title', playable: true, durationSeconds: 0,
      enrichmentStatus: 'pending', enrichedAt: '', enrichmentError: '', enrichmentClaimId: '', enrichmentClaimedAt: null,
    });
    const v2 = await prisma.researchExperimentVideo.findUniqueOrThrow({ where: { experimentId_videoId: { experimentId: draft.id, videoId: 'v2' } } });
    expect(v2).toMatchObject({ url: v2Before.url, title: 'Enriched', playable: false, enrichmentStatus: 'complete' });
  });

  it('locks the questionnaire structure once collection started; the wording stays editable', async () => {
    const questions = [{ id: 'q1', text: 'Trust?', type: 'agreement' }, { id: 'q2', text: 'Why?', type: 'text' }];
    const { draft } = await createExperiment(app, owner, { status: 'published', endFormEnabled: true, questions }, {
      videos: [videoRow('placeholder', 'video-1')],
    });
    const participant = await createTestUser({ accountType: 'participant' });
    expect((await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: {},
    })).statusCode).toBe(200);
    let syncVersion = 1;
    for (const [label, changed] of [
      ['a question added', [...questions, { id: 'q3', text: 'More?', type: 'text' }]],
      ['a question removed', [questions[0]]],
      ['a question retyped', [{ ...questions[0], type: 'likert' }, questions[1]]],
      ['questions reordered', [questions[1], questions[0]]],
    ] as const) {
      // The imported tables are left out of these saves (kept as stored).
      const refused = await putExperiment(app, owner, { ...draft, syncVersion, questions: changed }, {});
      expect(refused.statusCode, label).toBe(409);
      expect(refused.json().error.message, label).toMatch(/Changed: questionnaire structure \(/);
      expect(refused.json().error.message, label).not.toMatch(/videos|completion rule/);
    }
    const disabled = await putExperiment(app, owner, { ...draft, syncVersion, endFormEnabled: false }, {});
    expect(disabled.statusCode).toBe(409);
    const reworded = await putExperiment(app, owner, {
      ...draft,
      syncVersion,
      questions: [{ ...questions[0], text: 'Do you trust the recommendations?' }, questions[1]],
    }, {});
    expect(reworded.statusCode, reworded.body).toBe(200);
    syncVersion += 1;
    expect((await prisma.researchExperimentFeedbackQuestion.findMany({ where: { experimentId: draft.id }, orderBy: { position: 'asc' } }))
      .map((row) => row.text)).toEqual(['Do you trust the recommendations?', 'Why?']);
    expect(syncVersion).toBe(2);
  });

  it('warns when manual-mode imported ids look guessable', async () => {
    const warningOf = async (overrides: Record<string, unknown>, users: string[]) => {
      const draft = experimentDraft(overrides);
      const response = await putExperiment(app, owner, draft, experimentDatabase(draft, {
        users: users.map((id) => participantUserRow(draft.id, id, { algorithmId: 'popularity', assignmentSource: 'manual' })),
      }));
      expect(response.statusCode, response.body).toBe(200);
      return response.json().warnings as Array<{ code: string; message: string }>;
    };
    const sequential = Array.from({ length: 12 }, (_, index) => `P${String(index + 1).padStart(3, '0')}`);
    const warnings = await warningOf({ algorithmAssignmentMode: 'manual' }, sequential);
    expect(warnings).toEqual([{ code: 'GUESSABLE_PARTICIPANT_IDS', message: expect.stringMatching(/^12 of 12 imported participant ids look short or sequential \(e\.g\. "P001"/) }]);
    expect(await warningOf({ algorithmAssignmentMode: 'manual' }, ['participant-000123', 'participant-000124'])).toHaveLength(1);
    // Random ids (UUIDs, Prolific-style PIDs) are fine; so is round-robin mode.
    expect(await warningOf({ algorithmAssignmentMode: 'manual' }, [
      '5f3c2a1b9e8d7c6b5a4f3e2d', '64b8f0e2c1a9d7e6f5b4a3c2', crypto.randomUUID(), crypto.randomUUID(),
    ])).toEqual([]);
    expect(await warningOf({}, sequential)).toEqual([]);

    const { guessableParticipantIds } = await import('../src/modules/research/participant-ids.js');
    expect(guessableParticipantIds(['ab12', crypto.randomUUID()])).toMatchObject({ count: 1, total: 2, examples: ['ab12'] });
    expect(guessableParticipantIds(['user-1000', 'user-5000000'])).toBeNull();
  });

  it('refuses imported participant ids with surrounding whitespace and accepts 500 characters', async () => {
    const draft = experimentDraft();
    const padded = await putExperiment(app, owner, draft, experimentDatabase(draft, { users: [participantUserRow(draft.id, ' P-padded-id ')] }));
    expect(padded.statusCode).toBe(400);
    expect(padded.json().error.message).toMatch(/cannot start or end with whitespace/);
    const long = await putExperiment(app, owner, draft, experimentDatabase(draft, { users: [participantUserRow(draft.id, 'x'.repeat(500))] }));
    expect(long.statusCode, long.body).toBe(200);
  });

  it('accepts a 25 000-row interaction import in one save and refuses bodies over the limit (REVIEW-3 C7)', async () => {
    const { MAX_SYNC_BODY_BYTES, LARGE_SYNC_BODY_BYTES } = await import('../src/modules/research/schemas.js');
    const { largeSyncGateState } = await import('../src/modules/research/sync-body-gate.js');
    // What the builder sends for the advertised import limits: the raw CSV
    // (25 000 rows) plus the rows parsed from it and their videos — here as
    // many as a table may hold, each fully described (≈ 24 MB in all).
    const rowCount = 25_000;
    const videoCount = 25_000;
    const lines = ['user_id,video_id,rating,timestamp,event_type'];
    const draft = experimentDraft({ datasetMode: 'interactions' });
    const interactions = [];
    for (let index = 0; index < rowCount; index += 1) {
      const userId = `prolific-${String(index % 4_000).padStart(6, '0')}`;
      const videoId = `video-${String(index % videoCount).padStart(5, '0')}`;
      const createdAt = new Date(Date.UTC(2025, 0, 1, 0, 0, index)).toISOString();
      lines.push(`${userId},${videoId},${1 + (index % 5)},${createdAt},rating`);
      interactions.push(syncInteraction(interactionRow(draft.id, userId, {
        interactionId: `imported-${index + 1}`, videoId, eventType: 'rating', rating: String(1 + (index % 5)), createdAt, source: 'imported',
      })));
    }
    const videos = Array.from({ length: videoCount }, (_, index) =>
      syncVideo(videoRow(draft.id, `video-${String(index).padStart(5, '0')}`, { position: index, enrichmentStatus: 'pending' })));
    const csv = `${lines.join('\n')}\n`;
    const body = { experiment: { ...draft, interactions: csv }, database: { videos, interactions } };
    const size = Buffer.byteLength(JSON.stringify(body));
    // Over the former 5 MiB limit, well under the current one.
    expect(size).toBeGreaterThan(LARGE_SYNC_BODY_BYTES);
    expect(size).toBeLessThan(MAX_SYNC_BODY_BYTES);
    const saved = await app.inject({
      method: 'PUT', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers, payload: body,
    });
    expect(saved.statusCode, saved.body.slice(0, 500)).toBe(200);
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: draft.id, source: 'imported' } })).toBe(rowCount);
    expect(await prisma.researchExperimentVideo.count({ where: { experimentId: draft.id } })).toBe(videoCount);
    // The large-body slot was released with the response.
    expect(largeSyncGateState()).toEqual({ active: 0, waiting: 0 });

    const tooLarge = await app.inject({
      method: 'PUT',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: { ...owner.headers, 'content-type': 'application/json' },
      payload: `{"experiment":{"id":"${draft.id}","padding":"${'x'.repeat(MAX_SYNC_BODY_BYTES)}"}}`,
    });
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json().error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(largeSyncGateState()).toEqual({ active: 0, waiting: 0 });

    // Unauthenticated bodies are refused before they are read.
    const anonymous = await app.inject({ method: 'PUT', url: `/api/v1/research/experiments/${draft.id}/database`, payload: body });
    expect(anonymous.statusCode).toBe(401);
  }, 60_000);

  it('bounds the number of large save bodies parsed at once per replica', async () => {
    const gate = await import('../src/modules/research/sync-body-gate.js');
    const first = await gate.acquireLargeSyncSlot(10);
    const second = await gate.acquireLargeSyncSlot(10);
    expect(first && second).toBeTruthy();
    expect(gate.largeSyncGateState()).toEqual({ active: gate.MAX_CONCURRENT_LARGE_SYNCS, waiting: 0 });
    // A third waits, and gives up after its wait.
    expect(await gate.acquireLargeSyncSlot(20)).toBeNull();
    // A waiter gets the slot a finishing save frees.
    const waiting = gate.acquireLargeSyncSlot(1_000);
    expect(gate.largeSyncGateState().waiting).toBe(1);
    first!();
    first!();
    const third = await waiting;
    expect(third).toEqual(expect.any(Function));
    second!();
    third!();
    expect(gate.largeSyncGateState()).toEqual({ active: 0, waiting: 0 });
  });
});
