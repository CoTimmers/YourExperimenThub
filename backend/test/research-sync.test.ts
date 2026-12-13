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
  videoRow,
  type ExperimentDraft,
} from './helpers/research.js';

describe('research experiment sync routes', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let other: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    other = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('creates an experiment, returns syncVersion, and rejects stale saves with 409', async () => {
    const { draft } = await createExperiment(app, owner);
    expect(draft.syncVersion).toBe(1);

    const stored = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: owner.headers,
    });
    expect(stored.statusCode).toBe(200);
    expect(stored.json().experiment).toMatchObject({ id: draft.id, syncVersion: 1, researcherId: owner.id });

    const stale = await putExperiment(app, owner, { ...draft, syncVersion: 0 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('CONFLICT');

    const fresh = await putExperiment(app, owner, { ...draft, syncVersion: 1, name: 'Renamed' });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.json()).toEqual({
      syncVersion: 2,
      status: 'draft',
      createdAt: stored.json().experiment.createdAt,
      updatedAt: expect.any(String),
      warnings: [],
    });
    // The server stamps the timestamps: createdAt once, updatedAt on every save.
    expect(new Date(fresh.json().updatedAt).getTime()).toBeGreaterThanOrEqual(new Date(stored.json().experiment.updatedAt).getTime());
  });

  it('never changes the status of an existing experiment on save (PATCH publishes, unpublishes, archives)', async () => {
    const statusOf = async (id: string) => (await app.inject({
      method: 'GET', url: `/api/v1/research/experiments/${id}/database`, headers: owner.headers,
    })).json().experiment.status as string;
    const patch = (id: string, status: string) => app.inject({
      method: 'PATCH', url: `/api/v1/research/experiments/${id}`, headers: owner.headers, payload: { status },
    });

    // Created published: the creation status applies.
    const { draft: published } = await createExperiment(app, owner, { status: 'published' });
    expect(await statusOf(published.id)).toBe('published');
    // Saving edits with "draft" in the body keeps it published (no silent unpublish).
    const edited = await putExperiment(app, owner, { ...published, status: 'draft', name: 'Edited while published' });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({ syncVersion: 2, status: 'published' });
    expect(await statusOf(published.id)).toBe('published');

    // A draft saved with "published" in the body stays a draft.
    const { draft } = await createExperiment(app, owner);
    const promoted = await putExperiment(app, owner, { ...draft, status: 'published' });
    expect(promoted.json()).toMatchObject({ syncVersion: 2, status: 'draft' });
    expect(await statusOf(draft.id)).toBe('draft');

    // Only PATCH changes it; a later save keeps whatever PATCH set.
    expect((await patch(draft.id, 'archived')).statusCode).toBe(200);
    const archivedSave = await putExperiment(app, owner, { ...draft, syncVersion: 3, status: 'draft' });
    expect(archivedSave.json()).toMatchObject({ syncVersion: 4, status: 'archived' });
    expect((await patch(draft.id, 'draft')).statusCode).toBe(200);
    expect(await statusOf(draft.id)).toBe('draft');

    // A new experiment starts as a draft or published, never archived.
    const archivedNew = await putExperiment(app, owner, experimentDraft({ status: 'archived' }));
    expect(archivedNew.statusCode).toBe(400);
    expect(archivedNew.json().error).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/draft or published/) });
  });

  it('answers 404 (not 403) when another researcher targets a foreign experiment id', async () => {
    const { draft } = await createExperiment(app, owner);

    const put = await putExperiment(app, other, { ...draft, syncVersion: 1 });
    expect(put.statusCode).toBe(404);
    expect(put.json().error.code).toBe('NOT_FOUND');

    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: other.headers,
    });
    expect(get.statusCode).toBe(404);

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/research/experiments/${draft.id}`,
      headers: other.headers,
      payload: { status: 'published' },
    });
    expect(patch.statusCode).toBe(404);

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/research/experiments/${draft.id}`,
      headers: other.headers,
    });
    expect(del.statusCode).toBe(404);
  });

  it('rejects oversized import blobs and more than 500 total persona runs at save time', async () => {
    const draft = experimentDraft({ videoIds: 'x'.repeat(1_000_001) });
    const tooLarge = await putExperiment(app, owner, draft);
    expect(tooLarge.statusCode).toBe(400);
    expect(tooLarge.json().error.message).toMatch(/videoIds/);

    const personas = Array.from({ length: 6 }, (_, index) => ({
      id: `persona-${index}`,
      name: `Persona ${index}`,
      description: 'Curious viewer',
      runCount: 100,
    }));
    const tooManyRuns = await putExperiment(app, owner, experimentDraft({ participantMode: 'synthetic', syntheticPersonas: personas }));
    expect(tooManyRuns.statusCode).toBe(400);
    expect(tooManyRuns.json().error.message).toMatch(/at most 500 total persona runs/);
  });

  it('distinguishes CODE_TAKEN and EXPERIMENT_LOCKED from a syncVersion CONFLICT (C11)', async () => {
    const { draft: first } = await createExperiment(app, owner);
    const second = experimentDraft({ code: first.code });
    const taken = await putExperiment(app, owner, second);
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error.code).toBe('CODE_TAKEN');

    const { draft: collecting } = await createExperiment(app, owner, { status: 'published' }, {
      videos: [videoRow('placeholder', 'video-1')],
    });
    const { prisma } = await import('../src/lib/prisma.js');
    await prisma.researchExperimentInteraction.create({
      data: {
        experimentId: collecting.id,
        interactionId: 'runtime-1',
        participantId: 'p-1',
        videoId: '',
        eventType: 'rating',
        rating: '4',
        liked: '',
        watchTimeMs: '',
        algorithmId: 'popularity',
        rank: '',
        recommendationSetId: '',
        recommendedVideoIds: '',
        recommendationLatencyMs: '',
        textFeedback: '',
        createdAt: new Date().toISOString(),
        source: 'runtime',
        metadata: '',
      },
    });
    // Contract C14: non-structural edits stay possible after data collection…
    const renamed = await putExperiment(app, owner, { ...collecting, syncVersion: 1, name: 'Renamed' }, experimentDatabase(collecting, {
      videos: [videoRow(collecting.id, 'video-1')],
    }));
    expect(renamed.statusCode, renamed.body).toBe(200);
    // …structural ones are refused.
    const locked = await putExperiment(app, owner, { ...collecting, syncVersion: 2 }, experimentDatabase(collecting, {
      videos: [videoRow(collecting.id, 'video-1'), videoRow(collecting.id, 'video-2', { position: 1 })],
    }));
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error.code).toBe('EXPERIMENT_LOCKED');
    expect(locked.json().error.message).toMatch(/Changed: videos/);

    const stale = await putExperiment(app, owner, { ...first, syncVersion: 0 });
    expect(stale.json().error.code).toBe('CONFLICT');
  });

  it('locks structure once a participant joined, a ranking event exists, or a synthetic run is live (C14)', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const base = { status: 'published', algorithms: ['popularity', 'recency'] };
    const tables = { videos: [videoRow('placeholder', 'video-1')] };
    const structuralEdits: Array<[string, (draft: ExperimentDraft) => [ExperimentDraft, ReturnType<typeof experimentDatabase>]]> = [
      ['algorithm arms', (draft) => [{ ...draft, algorithms: ['popularity'] }, experimentDatabase(draft, { videos: [videoRow(draft.id, 'video-1')] })]],
      ['participant mode', (draft) => [{ ...draft, participantMode: 'emailInvites' }, experimentDatabase(draft, { videos: [videoRow(draft.id, 'video-1')] })]],
      ['algorithm assignment mode', (draft) => [{ ...draft, algorithmAssignmentMode: 'manual' }, experimentDatabase(draft, { videos: [videoRow(draft.id, 'video-1')] })]],
      ['imported participants', (draft) => [draft, experimentDatabase(draft, {
        videos: [videoRow(draft.id, 'video-1')],
        users: [participantUserRow(draft.id, 'IMP-1', { source: 'imported', algorithmId: 'popularity' })],
      })]],
      ['videos', (draft) => [draft, experimentDatabase(draft, { videos: [] })]],
    ];

    // A participant joined (nothing else happened yet).
    const { draft: joined } = await createExperiment(app, owner, base, tables);
    const participant = await createTestUser({ accountType: 'participant' });
    expect((await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${joined.id}/assignment`, headers: participant.headers, payload: {},
    })).statusCode).toBe(200);
    for (const [label, edit] of structuralEdits) {
      const [experiment, database] = edit({ ...joined, syncVersion: 1 });
      const response = await putExperiment(app, owner, experiment, database);
      expect(response.statusCode, label).toBe(409);
      expect(response.json().error.code, label).toBe('EXPERIMENT_LOCKED');
      expect(response.json().error.message, label).toContain(label);
    }

    // Only a ranking event exists.
    const { draft: ranked } = await createExperiment(app, owner, base, tables);
    await prisma.researchExperimentRankingEvent.create({
      data: {
        id: `rank-${ranked.id}`, experimentId: ranked.id, participantId: 'p', algorithmId: 'popularity',
        outcome: 'python', candidateCount: 1, returnedCount: 1, latencyMs: 1, source: 'participant',
      },
    });
    const [rankedEdit, rankedDatabase] = structuralEdits[0]![1]({ ...ranked, syncVersion: 1 });
    expect((await putExperiment(app, owner, rankedEdit, rankedDatabase)).json().error.code).toBe('EXPERIMENT_LOCKED');

    // A queued synthetic run locks every save, structural or not.
    const { draft: running } = await createExperiment(app, owner, base, tables);
    await prisma.researchExperiment.update({ where: { id: running.id }, data: { syntheticRunStatus: 'queued' } });
    const rename = await putExperiment(app, owner, { ...running, syncVersion: 1, name: 'During the run' }, experimentDatabase(running, {
      videos: [videoRow(running.id, 'video-1')],
    }));
    expect(rename.statusCode).toBe(409);
    expect(rename.json().error.code).toBe('EXPERIMENT_LOCKED');
    expect(rename.json().error.message).toMatch(/synthetic run/);

    // Without any data, structure may still change.
    const { draft: fresh } = await createExperiment(app, owner, base, tables);
    const [freshEdit, freshDatabase] = structuralEdits[0]![1]({ ...fresh, syncVersion: 1 });
    expect((await putExperiment(app, owner, freshEdit, freshDatabase)).statusCode).toBe(200);
  });

  it('refuses content edits of the imports on a locked study instead of dropping them, and has no false positives (REVIEW-1B risk 3, nits)', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const interaction = interactionRow('placeholder', 'IMP-user-row-1', { interactionId: 'imp-1', videoId: 'video-1', rating: '3' });
    const { draft } = await createExperiment(app, owner, {
      status: 'published',
      algorithms: ['popularity'],
      experimentPurpose: 'recommender',
      warmupVideoIds: 'video-1, first label',
      videoIds: 'video-1',
    }, {
      videos: [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 })],
      users: [participantUserRow('placeholder', 'IMP-user-row-1', { algorithmId: 'popularity', profile: 'age 30' })],
      interactions: [interaction],
    });
    const participant = await createTestUser({ accountType: 'participant' });
    expect((await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: {},
    })).statusCode).toBe(200);
    const stored = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } });
    const current = { ...draft, syncVersion: stored.syncVersion };
    const tables = (edit: { video?: Record<string, unknown>; user?: Record<string, unknown>; interaction?: Record<string, unknown> } = {}) =>
      experimentDatabase(draft, {
        videos: [videoRow(draft.id, 'video-1', edit.video ?? {}), videoRow(draft.id, 'video-2', { position: 1 })],
        users: [participantUserRow(draft.id, 'IMP-user-row-1', { algorithmId: 'popularity', profile: 'age 30', ...(edit.user ?? {}) })],
        interactions: [{ ...interaction, ...(edit.interaction ?? {}) }],
      });
    const refusedEdits: Array<[string, ReturnType<typeof putExperiment>]> = [
      ['video rows', putExperiment(app, owner, current, tables({ video: { url: 'https://videos.test/OTHER.mp4' } }))],
      ['imported participant rows', putExperiment(app, owner, current, tables({ user: { profile: 'age 31' } }))],
      ['imported interaction rows', putExperiment(app, owner, current, tables({ interaction: { rating: '5' } }))],
      ['raw imports', putExperiment(app, owner, { ...current, videoIds: 'video-1\nvideo-2' }, tables())],
    ];
    for (const [label, pending] of refusedEdits) {
      const response = await pending;
      expect(response.statusCode, label).toBe(409);
      expect(response.json().error.code, label).toBe('EXPERIMENT_LOCKED');
      expect(response.json().error.message, label).toContain(label);
    }
    const video = await prisma.researchExperimentVideo.findUniqueOrThrow({ where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-1' } } });
    expect(video.url).toBe('https://videos.test/video-1.mp4');
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).videoIds).toBe('video-1');

    // Not structural: a warm-up label after the comma, and an unchanged re-save of every table (blank arms are refused by the schema).
    const unchanged = await putExperiment(app, owner, { ...current, warmupVideoIds: 'video-1, a new label' }, tables());
    expect(unchanged.statusCode, unchanged.body).toBe(200);
  });

  it('serializes joins with structural saves: a join never keeps an arm the save removed (C14)', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    for (let round = 0; round < 6; round += 1) {
      const { draft } = await createExperiment(app, owner, { status: 'published', algorithms: ['popularity', 'recency'] }, {
        videos: [videoRow('placeholder', 'video-1')],
      });
      const participant = await createTestUser({ accountType: 'participant' });
      const [save, join] = await Promise.all([
        putExperiment(app, owner, { ...draft, syncVersion: 1, algorithms: ['recency'] }, experimentDatabase(draft, {
          videos: [videoRow(draft.id, 'video-1')],
        })),
        app.inject({ method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: {} }),
      ]);
      expect(join.statusCode, join.body).toBe(200);
      const stored = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } });
      const user = await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: draft.id, accountId: participant.id } });
      if (save.statusCode === 200) {
        // The save won: the join ran after it and used the new arms.
        expect(stored.algorithms).toEqual(['recency']);
        expect(user.algorithmId).toBe('recency');
      } else {
        // The join won: the save saw the participant and was refused.
        expect(save.json().error.code).toBe('EXPERIMENT_LOCKED');
        expect(stored.algorithms).toEqual(['popularity', 'recency']);
      }
    }
  });

  it('never deletes or rewrites imported rows bound to an account (C14)', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const { writeImportedTables } = await import('../src/modules/research/imported-tables.js');
    const imported = (id: string) => participantUserRow('placeholder', id, { algorithmId: 'popularity', profile: `profile of ${id}` });
    const { draft } = await createExperiment(app, owner, { status: 'published', algorithmAssignmentMode: 'manual' }, {
      videos: [videoRow('placeholder', 'video-1')],
      users: [imported('IMP-1-bound-account-row'), imported('IMP-2-unbound-row-xyz')],
    });
    const participant = await createTestUser({ accountType: 'participant' });
    const claimed = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/assignment`,
      headers: participant.headers,
      payload: { externalId: 'IMP-1-bound-account-row' },
    });
    expect(claimed.statusCode, claimed.body).toBe(200);
    const bound = () => prisma.researchExperimentUser.findUnique({
      where: { experimentId_participantId: { experimentId: draft.id, participantId: 'IMP-1-bound-account-row' } },
    });
    const boundBefore = await bound();
    expect(boundBefore).toMatchObject({ accountId: participant.id, source: 'imported', algorithmId: 'popularity' });

    // Through the API: the claim started data collection, so replacing the
    // imported participants is a structural change and is refused.
    const replaced = await putExperiment(app, owner, { ...draft, syncVersion: 1 }, experimentDatabase(draft, {
      videos: [videoRow(draft.id, 'video-1')],
      users: [imported('IMP-3-new-import-row')],
    }));
    expect(replaced.statusCode).toBe(409);
    expect(replaced.json().error.code).toBe('EXPERIMENT_LOCKED');

    // The table writer itself (not only the lock) keeps bound rows: an import
    // replacement without the bound id deletes the unbound import only, and a
    // replacement listing the bound id with other values does not rewrite it.
    const { syncUser } = await import('./helpers/research.js');
    await prisma.$transaction((tx) => writeImportedTables(tx, draft.id, {
      users: [syncUser(imported('IMP-3-new-import-row')), { ...syncUser(imported('IMP-1-bound-account-row')), algorithmId: 'recency', profile: 'forged' }] as never,
    }));
    expect((await prisma.researchExperimentUser.findMany({ where: { experimentId: draft.id }, orderBy: { participantId: 'asc' } }))
      .map((row) => row.participantId)).toEqual(['IMP-1-bound-account-row', 'IMP-3-new-import-row']);
    expect(await bound()).toEqual(boundBefore);
  });

  it('refuses client-supplied server rows and unknown fields: a save carries the researcher imports only (item 8)', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const draft = experimentDraft();
    const refusals: Array<[string, Record<string, unknown>]> = [
      ['questionnaire answers', {
        questionnaireResponses: [{
          experimentId: draft.id, participantId: 'fake-open', questionId: 'q1', questionText: 'Q', questionType: 'text',
          answerText: 'forged', answerValue: null, submissionId: 'forged', submittedAt: new Date().toISOString(),
        }],
      }],
      ['ranking events', {
        rankingEvents: [{
          id: 'forged-event', experimentId: draft.id, participantId: 'fake-open', algorithmId: 'popularity', outcome: 'python',
          reason: '', warnings: '[]', candidateCount: 1, returnedCount: 1, latencyMs: 1, source: 'participant', createdAt: new Date().toISOString(),
        }],
      }],
      ['arm rows (derived by the server)', { algorithms: [{ algorithmId: 'popularity', label: 'Forged', source: 'baseline' }] }],
      ['questionnaire rows (derived from experiment.questions)', { feedbackQuestions: [] }],
      ['a database header', { experiment: { id: draft.id } }],
      // Participant rows are the server's: an import row carries no source.
      ['a participant row with a source', { users: [{ userId: 'fake-open', source: 'open' }] }],
      ['a runtime interaction', { interactions: [{ ...syncInteraction(interactionRow(draft.id, 'fake-open')), source: 'runtime' }] }],
    ];
    for (const [label, database] of refusals) {
      const refused = await putExperiment(app, owner, draft, { ...experimentDatabase(draft), ...database });
      expect(refused.statusCode, label).toBe(400);
      expect(refused.json().error.code, label).toBe('VALIDATION');
    }
    expect(await prisma.researchExperiment.count({ where: { id: draft.id } })).toBe(0);

    const saved = await putExperiment(app, owner, draft, experimentDatabase(draft, {
      users: [participantUserRow(draft.id, 'IMP-1')],
      interactions: [interactionRow(draft.id, 'IMP-1')],
    }));
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await prisma.researchExperimentUser.findMany({ where: { experimentId: draft.id } })).map((row) => [row.participantId, row.source]))
      .toEqual([['IMP-1', 'imported']]);
    expect((await prisma.researchExperimentInteraction.findMany({ where: { experimentId: draft.id } })).map((row) => row.source))
      .toEqual(['imported']);
    expect(await prisma.researchExperimentQuestionnaireResponse.count({ where: { experimentId: draft.id } })).toBe(0);
    expect(await prisma.researchExperimentRankingEvent.count({ where: { experimentId: draft.id } })).toBe(0);
  });

  it('serves the owner summary with counts, paged tables and streamed exports (C15)', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const { draft } = await createExperiment(app, owner, { status: 'published', participantLanguage: 'nl' }, {
      videos: [videoRow('placeholder', 'video-1', { metadataJson: '{"k":"v"}' }), videoRow('placeholder', 'video-2', { position: 1 })],
      interactions: Array.from({ length: 5 }, (_, index) => interactionRow('placeholder', `u-${index}`, {
        interactionId: `imp-${index}`,
        source: 'imported',
        textFeedback: index === 0 ? '=HYPERLINK("http://evil.test")' : index === 1 ? 'says "hi", then\nleaves' : '',
      })),
    });
    await prisma.researchExperimentRankingEvent.createMany({
      data: Array.from({ length: 3 }, (_, index) => ({
        id: `rank-${index}`, experimentId: draft.id, participantId: 'p', algorithmId: 'popularity', outcome: 'python' as const,
        candidateCount: 1, returnedCount: 1, latencyMs: 1, source: 'participant' as const, slateId: `slate-${index}`,
        createdAt: new Date(Date.UTC(2025, 0, 1 + index)),
      })),
    });

    const summary = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
    expect(summary.statusCode).toBe(200);
    const body = summary.json();
    expect(Object.keys(body.database).sort()).toEqual(['algorithms', 'experiment', 'feedbackQuestions', 'videos']);
    expect(body.experiment).toMatchObject({ participantLanguage: 'nl', researcherId: owner.id });
    expect(body.database.videos[0]).not.toHaveProperty('metadataJson');
    expect(body.counts).toEqual({ videos: 2, users: 0, interactions: 5, questionnaireResponses: 0, syntheticLlmCalls: 0, rankingEvents: 3 });

    const collected: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: Array<{ interactionId: string }>; nextCursor: string | null; total: number } = (await app.inject({
        method: 'GET',
        url: `/api/v1/research/experiments/${draft.id}/tables/interactions?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        headers: owner.headers,
      })).json();
      expect(page.total).toBe(5);
      collected.push(...page.items.map((item) => item.interactionId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(collected).toEqual(['imp-0', 'imp-1', 'imp-2', 'imp-3', 'imp-4']);

    const events = (await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/rankingEvents?limit=2`, headers: owner.headers })).json();
    expect(events.items.map((event: { id: string; slateId: string }) => [event.id, event.slateId])).toEqual([['rank-2', 'slate-2'], ['rank-1', 'slate-1']]);
    const videos = (await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/videos`, headers: owner.headers })).json();
    expect(videos.items[0].metadataJson).toBe('{"k":"v"}');

    const badCursor = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/videos?cursor=${events.nextCursor}`, headers: owner.headers });
    expect(badCursor.statusCode).toBe(400);
    const badTable = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/secrets`, headers: owner.headers });
    expect(badTable.statusCode).toBe(400);
    const foreign = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/videos`, headers: other.headers });
    expect(foreign.statusCode).toBe(404);

    const csv = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/export?format=csv&table=interactions`, headers: owner.headers });
    expect(csv.statusCode).toBe(200);
    // The file name says what and when (UTC): CODE-table-YYYYMMDDTHHMMSSZ.
    expect(csv.headers['content-disposition']).toMatch(new RegExp(`^attachment; filename="${draft.code}-interactions-\\d{8}T\\d{6}Z\\.csv"$`));
    expect(csv.body.startsWith('\uFEFFexperimentId,interactionId,userId,')).toBe(true);
    const lines = csv.body.split('\r\n');
    expect(lines).toHaveLength(7);
    expect(lines[1]).toContain(`,"'=HYPERLINK(""http://evil.test"")",`);
    expect(csv.body).toContain('"says ""hi"", then\nleaves"');

    const noTable = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/export?format=csv`, headers: owner.headers });
    expect(noTable.statusCode).toBe(400);

    const study = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/export?format=json`, headers: owner.headers });
    expect(study.statusCode).toBe(200);
    const exported = JSON.parse(study.body);
    expect(study.headers['content-disposition']).toMatch(new RegExp(`^attachment; filename="${draft.code}-\\d{8}T\\d{6}Z\\.json"$`));
    // Provenance first (docs/CODEBOOK.md "meta"), then the study and its tables.
    expect(Object.keys(exported)).toEqual(['meta', 'experiment', 'tables']);
    expect(exported.meta).toMatchObject({
      format: 'yourexperimenthub-study-export',
      exportFormatVersion: 1,
      scope: 'owner',
      studyId: draft.id,
      studyCode: draft.code,
      syncVersion: exported.experiment.syncVersion,
      codebook: expect.stringMatching(/\/guide\/codebook$/),
    });
    expect(Date.parse(exported.meta.generatedAt)).not.toBeNaN();
    expect(exported.meta.dataEpoch).toBe((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).dataEpoch);
    expect(exported.experiment).toMatchObject({ id: draft.id, videoIds: '' });
    expect(Object.keys(exported.tables)).toEqual([
      'videos', 'users', 'interactions', 'questionnaireResponses', 'syntheticLlmCalls', 'rankingEvents', 'algorithms', 'feedbackQuestions',
    ]);
    expect(exported.tables.interactions).toHaveLength(5);
    expect(exported.tables.rankingEvents).toHaveLength(3);
  });

  it('filters the interactions table and its exports by source, newest first (C15)', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const { draft } = await createExperiment(app, owner, { status: 'published' }, {
      videos: [videoRow('placeholder', 'video-1')],
      interactions: [
        interactionRow('placeholder', 'u-1', { interactionId: 'imp-a', source: 'imported', createdAt: '2025-01-02T00:00:00.000Z' }),
        interactionRow('placeholder', 'u-1', { interactionId: 'imp-b', source: 'imported', createdAt: '2025-01-03T00:00:00.000Z' }),
        interactionRow('placeholder', 'u-2', { interactionId: 'imp-c', source: 'imported', createdAt: '2025-01-02T00:00:00.000Z' }),
        interactionRow('placeholder', 'u-2', { interactionId: 'imp-d', source: 'imported', createdAt: '' }),
      ],
    });
    const stored = (interactionId: string, source: string, createdAt: string) => ({
      experimentId: draft.id, interactionId, participantId: 'p-1', videoId: 'video-1', eventType: 'rating', rating: '4', liked: '',
      watchTimeMs: '', algorithmId: 'popularity', rank: '', recommendationSetId: '', recommendedVideoIds: '', recommendationLatencyMs: '',
      textFeedback: '', createdAt, source, metadata: '',
    });
    await prisma.researchExperimentInteraction.createMany({
      data: [
        stored('run-1', 'runtime', '2026-01-01T00:00:01.000Z'),
        stored('run-2', 'runtime', '2026-01-01T00:00:02.000Z'),
        stored('run-3', 'runtime', '2026-01-01T00:00:02.000Z'),
        stored('syn-1', 'synthetic', '2026-01-01T00:00:03.000Z'),
        stored('syn-2', 'synthetic', '2026-01-01T00:00:03.000Z'),
      ],
    });
    const tableUrl = (query: string) => `/api/v1/research/experiments/${draft.id}/tables/interactions?${query}`;
    type Page = { items: Array<{ interactionId: string; source: string }>; nextCursor: string | null; total: number };
    const readAll = async (source: string, limit: number) => {
      const ids: string[] = [];
      const totals = new Set<number>();
      let cursor: string | null = null;
      do {
        const response = await app.inject({
          method: 'GET',
          url: tableUrl(`source=${source}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
          headers: owner.headers,
        });
        expect(response.statusCode, response.body).toBe(200);
        const page = response.json() as Page;
        expect(page.items.every((item) => item.source === source)).toBe(true);
        ids.push(...page.items.map((item) => item.interactionId));
        totals.add(page.total);
        cursor = page.nextCursor;
      } while (cursor);
      return { ids, totals: [...totals] };
    };
    // Newest first (createdAt, then interactionId), paged without gaps or repeats; `total` counts the filter.
    expect(await readAll('imported', 2)).toEqual({ ids: ['imp-b', 'imp-c', 'imp-a', 'imp-d'], totals: [4] });
    expect(await readAll('runtime', 2)).toEqual({ ids: ['run-3', 'run-2', 'run-1'], totals: [3] });
    expect(await readAll('synthetic', 1)).toEqual({ ids: ['syn-2', 'syn-1'], totals: [2] });
    const unfiltered = (await app.inject({ method: 'GET', url: tableUrl('limit=2'), headers: owner.headers })).json() as Page;
    expect(unfiltered.total).toBe(9);

    // A cursor resumes only the view it came from.
    const importedPage = (await app.inject({ method: 'GET', url: tableUrl('source=imported&limit=1'), headers: owner.headers })).json() as Page;
    for (const query of [
      `source=runtime&cursor=${encodeURIComponent(importedPage.nextCursor!)}`,
      `cursor=${encodeURIComponent(importedPage.nextCursor!)}`,
      `source=imported&cursor=${encodeURIComponent(unfiltered.nextCursor!)}`,
    ]) {
      const response = await app.inject({ method: 'GET', url: tableUrl(query), headers: owner.headers });
      expect(response.statusCode, query).toBe(400);
      expect(response.json().error.message, query).toBe('Invalid cursor');
    }
    expect((await app.inject({ method: 'GET', url: tableUrl('source=participant'), headers: owner.headers })).statusCode).toBe(400);
    const users = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/users?source=imported`, headers: owner.headers });
    expect(users.statusCode).toBe(400);
    expect(users.json().error.message).toBe('source: Only the interactions table can be filtered by source');

    const exportUrl = (query: string) => `/api/v1/research/experiments/${draft.id}/export?${query}`;
    const csv = await app.inject({ method: 'GET', url: exportUrl('format=csv&table=interactions&source=synthetic'), headers: owner.headers });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-disposition']).toMatch(new RegExp(`^attachment; filename="${draft.code}-interactions-synthetic-\\d{8}T\\d{6}Z\\.csv"$`));
    const lines = csv.body.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines.slice(1).map((line) => line.split(',')[1])).toEqual(['syn-2', 'syn-1']);
    const json = await app.inject({ method: 'GET', url: exportUrl('format=json&table=interactions&source=imported'), headers: owner.headers });
    expect((JSON.parse(json.body) as Array<{ interactionId: string }>).map((row) => row.interactionId)).toEqual(['imp-b', 'imp-c', 'imp-a', 'imp-d']);
    for (const query of ['format=json&source=imported', 'format=csv&table=users&source=imported']) {
      const refused = await app.inject({ method: 'GET', url: exportUrl(query), headers: owner.headers });
      expect(refused.statusCode, query).toBe(400);
      expect(refused.json().error.message, query).toBe('source: Only the interactions table can be filtered by source');
    }
  });

  it('stores video ids in their one canonical form and refuses the youtube: form on save (video ids)', async () => {
    const YT = 'dQw4w9WgXcQ';
    const youtube = (experimentId: string, videoId: string, overrides: Record<string, unknown> = {}) =>
      videoRow(experimentId, videoId, { source: 'youtube', sourceId: videoId, url: `https://www.youtube.com/watch?v=${videoId}`, ...overrides });
    const draft = experimentDraft();
    const cases: Array<[string, Parameters<typeof experimentDatabase>[1], RegExp]> = [
      ['prefixed video row', { videos: [youtube(draft.id, `youtube:${YT}`, { sourceId: YT })] },
        /^database\.videos\.0\.videoId: .*without a "youtube:" prefix/],
      ['YouTube row not named by its id', { videos: [youtube(draft.id, YT, { sourceId: `https://youtu.be/${YT}` })] },
        /^database\.videos\.0\.videoId: A YouTube video row has its bare 11-character YouTube id/],
      ['prefixed imported interaction', { interactions: [interactionRow(draft.id, 'u-1', { source: 'imported', videoId: `youtube:${YT}` })] },
        /^database\.interactions\.0\.videoId: .*without a "youtube:" prefix/],
      ['prefixed recommendation list', {
        interactions: [interactionRow(draft.id, 'u-1', { source: 'imported', recommendedVideoIds: `${YT}|youtube:${YT}` })],
      }, /^database\.interactions\.0\.recommendedVideoIds: .*without a "youtube:" prefix/],
    ];
    for (const [label, tables, message] of cases) {
      const response = await putExperiment(app, owner, draft, experimentDatabase(draft, tables));
      expect(response.statusCode, label).toBe(400);
      expect(response.json().error, label).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(message) });
    }

    const saved = await putExperiment(app, owner, draft, experimentDatabase(draft, {
      videos: [youtube(draft.id, YT), videoRow(draft.id, 'video-2', { position: 1 })],
      interactions: [interactionRow(draft.id, 'u-1', {
        interactionId: 'imp-yt', source: 'imported', videoId: YT, recommendedVideoIds: ` ${YT} | video-2 |`,
      })],
    }));
    expect(saved.statusCode, saved.body).toBe(200);
    const read = async (table: string) => (await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/tables/${table}`,
      headers: owner.headers,
    })).json().items as Array<Record<string, unknown>>;
    expect((await read('videos')).map((video) => [video.videoId, video.sourceId])).toEqual([[YT, YT], ['video-2', 'https://videos.test/video-2.mp4']]);
    expect(await read('interactions')).toEqual([expect.objectContaining({ interactionId: 'imp-yt', videoId: YT, recommendedVideoIds: `${YT}|video-2` })]);
  });

  it('never accepts run state, counters, timestamps, the owner or the sharing flags from a client (strict draft)', async () => {
    for (const [field, value] of [
      ['syntheticRunStatus', 'running'], ['syntheticRunTotal', 12], ['syntheticRunCompleted', 3], ['syntheticRunError', 'x'],
      ['participantCount', 5], ['researcherId', 'someone'], ['createdAt', '2020-01-01T00:00:00.000Z'],
      ['updatedAt', '2020-01-01T00:00:00.000Z'], ['shareData', true], ['shareAlgorithm', true],
      // Fields removed with the reset, and plain typos, are no longer silently dropped.
      ['syntheticUsers', []], ['syntheticPromptVersion', 2], ['interactionDeph', 3],
    ] as const) {
      const draft = experimentDraft({ [field]: value });
      const response = await putExperiment(app, owner, draft);
      expect(response.statusCode, field).toBe(400);
      expect(response.json().error.code, field).toBe('VALIDATION');
      expect(response.json().error.message, field).toContain(`Unrecognized key: "${field}"`);
    }
    const draft = experimentDraft();
    expect((await putExperiment(app, owner, draft)).statusCode).toBe(200);
    const stored = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: owner.headers,
    });
    expect(stored.json().experiment).toMatchObject({
      syntheticRunStatus: 'idle',
      syntheticRunTotal: 0,
      participantCount: 0,
      researcherId: owner.id,
      shareData: false,
      shareAlgorithm: false,
    });
    expect(stored.json().counts.rankingEvents).toBe(0);
  });

  it('paginates GET /research/experiments/mine with an opaque cursor', async () => {
    const lister = await createTestUser({ accountType: 'researcher' });
    const created: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const { draft } = await createExperiment(app, lister);
      created.push(draft.id);
    }

    const first = await app.inject({
      method: 'GET',
      url: '/api/v1/research/experiments/mine?limit=2',
      headers: lister.headers,
    });
    expect(first.statusCode).toBe(200);
    const firstPage = first.json() as { items: Array<{ id: string; syncVersion: number }>; nextCursor: string | null };
    expect(firstPage.items).toHaveLength(2);
    // Listings leave the raw import blobs out (C15); GET …/database has them.
    for (const field of ['videoIds', 'interactions', 'metadata', 'userIds']) {
      expect(firstPage.items[0]).not.toHaveProperty(field);
    }
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    expect(firstPage.items.every((item) => item.syncVersion === 1)).toBe(true);

    const second = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/mine?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
      headers: lister.headers,
    });
    expect(second.statusCode).toBe(200);
    const secondPage = second.json() as { items: Array<{ id: string }>; nextCursor: string | null };
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.nextCursor).toBeNull();

    const seen = [...firstPage.items, ...secondPage.items].map((item) => item.id).sort();
    expect(seen).toEqual([...created].sort());

    const badCursor = await app.inject({
      method: 'GET',
      url: '/api/v1/research/experiments/mine?cursor=not-a-cursor',
      headers: lister.headers,
    });
    expect(badCursor.statusCode).toBe(400);
  });

  it('bumps syncVersion on PATCH and keeps run state server-owned on PUT', async () => {
    const { draft } = await createExperiment(app, owner);
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/research/experiments/${draft.id}`,
      headers: owner.headers,
      payload: { status: 'published' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().experiment).toMatchObject({ status: 'published', syncVersion: 2 });

    const tampered = await putExperiment(
      app,
      owner,
      { ...draft, status: 'published', syncVersion: 2, syntheticRunStatus: 'completed', syntheticRunTotal: 99 },
      experimentDatabase({ ...draft, status: 'published' }),
    );
    expect(tampered.statusCode).toBe(400);
    const saved = await putExperiment(app, owner, { ...draft, syncVersion: 2 }, experimentDatabase(draft));
    expect(saved.statusCode).toBe(200);
    const stored = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: owner.headers,
    });
    expect(stored.json().experiment).toMatchObject({ syntheticRunStatus: 'idle', syntheticRunTotal: 0, syncVersion: 3, status: 'published' });
  });
});
