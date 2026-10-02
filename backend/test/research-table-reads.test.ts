import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, interactionRow, participantUserRow, videoRow } from './helpers/research.js';

// Paged tables and exports (contract C15): cursors are bound to the read they
// came from (REVIEW-1 H1), shared datasets never carry the study code
// (REVIEW-1 M2), and pages and export batches are bounded in bytes, not only
// rows (REVIEW-1 risk 3).

type Page = { items: Array<Record<string, unknown>>; nextCursor: string | null; total: number };

describe('research table reads', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let attacker: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    owner = await createTestUser({ accountType: 'researcher' });
    attacker = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  const get = async (user: TestUser, url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: user.headers });
  const ownUsers = (user: TestUser, id: string, query: string) => get(user, `/research/experiments/${id}/tables/users?${query}`);
  const sharedUsers = (user: TestUser, id: string, query: string) => get(user, `/research/shared-datasets/${id}/tables/users?${query}`);
  const imported = (id: string) => participantUserRow('placeholder', id, { algorithmId: 'popularity' });

  async function sharedStudy(participantIds: string[]) {
    const { draft } = await createExperiment(app, owner, { status: 'published', shareData: true }, {
      videos: [videoRow('placeholder', 'video-1')],
      users: participantIds.map(imported),
      interactions: participantIds.map((participantId, index) => interactionRow('placeholder', participantId, {
        interactionId: `imp-${index}`, videoId: 'video-1', source: 'imported',
      })),
    });
    return draft;
  }

  it('issues cursors that fit the cursor limit even for the longest control-character keys (REVIEW-1B nit)', async () => {
    const { MAX_TABLE_CURSOR_LENGTH } = await import('../src/modules/research/schemas.js');
    const { draft } = await createExperiment(app, owner, { status: 'draft' }, { videos: [videoRow('placeholder', 'video-1')] });
    const participantId = '\u0001'.repeat(500);
    await prisma.researchExperimentQuestionnaireResponse.createMany({
      data: ['\u0002', '\u0003'].map((mark) => ({
        experimentId: draft.id, participantId, questionId: mark.repeat(120), questionText: 'Q', questionType: 'text',
        answerText: 'A', answerValue: null, submissionId: 's', submittedAt: new Date(),
      })),
    });
    const base = `/research/experiments/${draft.id}/tables/questionnaireResponses?limit=1`;
    const first = (await get(owner, base)).json() as { nextCursor: string };
    expect(first.nextCursor.length).toBeGreaterThan(4_000);
    expect(first.nextCursor.length).toBeLessThanOrEqual(MAX_TABLE_CURSOR_LENGTH);
    const second = await get(owner, `${base}&cursor=${first.nextCursor}`);
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().items).toHaveLength(1);
  });

  it('orders shared rows by a keyed hash, not by the raw ids, and pages them without gaps (REVIEW-1B risk 5)', async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `P${String(index).padStart(3, '0')}-participant`);
    const { draft } = await createExperiment(app, owner, { status: 'published', shareData: true }, {
      videos: [videoRow('placeholder', 'video-1')],
      users: ids.map(imported),
      interactions: ids.map((participantId, index) => interactionRow('placeholder', participantId, {
        interactionId: `imp-${String(index).padStart(3, '0')}`, videoId: 'video-1', rating: String(index),
      })),
    });
    const sharedTable = async (table: string, limit: number) => {
      const seen: Array<Record<string, unknown>> = [];
      let cursor: string | null = null;
      do {
        const response = await get(attacker, `/research/shared-datasets/${draft.id}/tables/${table}?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
        expect(response.statusCode, response.body).toBe(200);
        const page = response.json() as { items: Array<Record<string, unknown>>; nextCursor: string | null };
        seen.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return seen;
    };
    const ratings = (await sharedTable('interactions', 100)).map((row) => Number(row.rating));
    expect([...ratings].sort((left, right) => left - right)).toEqual(ids.map((_, index) => index));
    // The raw-id order would be 0, 1, 2, …: the shared order is not.
    expect(ratings).not.toEqual(ids.map((_, index) => index));
    expect((await sharedTable('interactions', 7)).map((row) => Number(row.rating))).toEqual(ratings);
    const users = await sharedTable('users', 100);
    expect(users).toHaveLength(20);
    expect((await sharedTable('users', 6)).map((row) => row.userId)).toEqual(users.map((row) => row.userId));
    // The shared export follows the same order.
    const exported = await get(attacker, `/research/shared-datasets/${draft.id}/export?format=json&table=interactions`);
    expect((JSON.parse(exported.body) as Array<{ rating: string }>).map((row) => Number(row.rating))).toEqual(ratings);
  });

  it('refuses a shared dataset cursor replayed on another experiment (REVIEW-1 H1, scenario 1)', async () => {
    const shared = await sharedStudy(['PROLIFIC-5f1a2b3c', 'PROLIFIC-9zzzzzzz']);
    const page = (await sharedUsers(attacker, shared.id, 'limit=1')).json() as Page;
    expect(page.items[0]!.userId).toMatch(/^participant-/);
    expect(page.nextCursor).toEqual(expect.any(String));

    // The attacker's own draft with probe ids: the replayed cursor used to
    // position the keyset at the shared dataset's raw id (an ordering oracle).
    const { draft: mine } = await createExperiment(app, attacker, {}, {
      videos: [videoRow('placeholder', 'video-1')],
      users: ['PROLIFIC-5f1a2b3b', 'PROLIFIC-5f1a2b3c', 'PROLIFIC-5f1a2b3c0', 'PROLIFIC-5f1a2b3d'].map(imported),
    });
    const replay = await ownUsers(attacker, mine.id, `limit=10&cursor=${encodeURIComponent(page.nextCursor!)}`);
    expect(replay.statusCode).toBe(400);
    expect(replay.json().error).toEqual({ code: 'VALIDATION', message: 'Invalid cursor' });
  });

  it('refuses an own-experiment cursor replayed on a shared dataset (REVIEW-1 H1, scenario 2)', async () => {
    const shared = await sharedStudy(['PROLIFIC-111', 'PROLIFIC-5f1a2b3c', 'PROLIFIC-9zzzzzzz']);
    const { draft: mine } = await createExperiment(app, attacker, {}, {
      videos: [videoRow('placeholder', 'video-1')],
      users: ['PROLIFIC-5f1a2b3b', 'PROLIFIC-5f1a2b3c', 'ZZZ-last-row'].map(imported),
    });
    const first = (await ownUsers(attacker, mine.id, 'limit=1')).json() as Page;
    const second = (await ownUsers(attacker, mine.id, `limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`)).json() as Page;
    for (const cursor of [first.nextCursor!, second.nextCursor!]) {
      const replay = await sharedUsers(attacker, shared.id, `limit=1&cursor=${encodeURIComponent(cursor)}`);
      expect(replay.statusCode).toBe(400);
      expect(replay.json().error.message).toBe('Invalid cursor');
    }
  });

  it('binds a cursor to its experiment, incarnation, scope, table and source filter', async () => {
    const shared = await sharedStudy(['A-participant-1', 'B-participant-2', 'C-participant-3']);
    const other = await sharedStudy(['A-participant-1', 'B-participant-2', 'C-participant-3']);
    const ownerCursor = ((await ownUsers(owner, shared.id, 'limit=1')).json() as Page).nextCursor!;
    const sharedCursor = ((await sharedUsers(owner, shared.id, 'limit=1')).json() as Page).nextCursor!;
    const interactionsCursor = ((await get(owner, `/research/experiments/${shared.id}/tables/interactions?limit=1`)).json() as Page).nextCursor!;
    const importedCursor = ((await get(owner, `/research/experiments/${shared.id}/tables/interactions?limit=1&source=imported`)).json() as Page)
      .nextCursor!;
    const refused: Array<[string, string]> = [
      ['owner cursor on the shared view', `/research/shared-datasets/${shared.id}/tables/users?cursor=${encodeURIComponent(ownerCursor)}`],
      ['shared cursor on the owner view', `/research/experiments/${shared.id}/tables/users?cursor=${encodeURIComponent(sharedCursor)}`],
      ['owner cursor on another experiment', `/research/experiments/${other.id}/tables/users?cursor=${encodeURIComponent(ownerCursor)}`],
      ['shared cursor on another dataset', `/research/shared-datasets/${other.id}/tables/users?cursor=${encodeURIComponent(sharedCursor)}`],
      ['interactions cursor on users', `/research/experiments/${shared.id}/tables/users?cursor=${encodeURIComponent(interactionsCursor)}`],
      ['unfiltered cursor on a source view', `/research/experiments/${shared.id}/tables/interactions?source=imported&cursor=${encodeURIComponent(interactionsCursor)}`],
      ['source cursor on another source', `/research/experiments/${shared.id}/tables/interactions?source=runtime&cursor=${encodeURIComponent(importedCursor)}`],
    ];
    for (const [label, url] of refused) {
      const response = await get(owner, url);
      expect(response.statusCode, label).toBe(400);
      expect(response.json().error.message, label).toBe('Invalid cursor');
    }
    // Each cursor still resumes its own read.
    expect((await ownUsers(owner, shared.id, `cursor=${encodeURIComponent(ownerCursor)}`)).statusCode).toBe(200);
    expect((await sharedUsers(owner, shared.id, `cursor=${encodeURIComponent(sharedCursor)}`)).statusCode).toBe(200);

    // A deleted id created again is another incarnation: the old cursors are foreign.
    const id = `exp-recreated-${Date.now().toString(36)}`;
    await createExperiment(app, owner, { id }, { videos: [videoRow(id, 'video-1')], users: ['P-a-participant', 'P-b-participant'].map(imported) });
    const oldCursor = ((await ownUsers(owner, id, 'limit=1')).json() as Page).nextCursor!;
    await prisma.researchExperiment.delete({ where: { id } });
    await createExperiment(app, owner, { id }, { videos: [videoRow(id, 'video-1')], users: ['P-a-participant', 'P-b-participant'].map(imported) });
    const stale = await ownUsers(owner, id, `cursor=${encodeURIComponent(oldCursor)}`);
    expect(stale.statusCode).toBe(400);
  });

  it('never gives the study code (a participant credential) to other researchers (REVIEW-1 M2)', async () => {
    const shared = await sharedStudy(['P-shared-1']);
    const listing = await get(attacker, '/research/shared-datasets');
    expect(listing.body).not.toContain(shared.code);
    const detail = await get(attacker, `/research/shared-datasets/${shared.id}/database`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().experiment.code).toBe('');
    expect(detail.json().database.experiment.code).toBe('');
    expect(detail.body).not.toContain(shared.code);
    for (const url of [
      `/research/shared-datasets/${shared.id}/export?format=json`,
      `/research/shared-datasets/${shared.id}/export?format=csv&table=users`,
      `/research/shared-datasets/${shared.id}/tables/users`,
      `/research/shared-datasets/${shared.id}/tables/interactions`,
    ]) {
      const response = await get(attacker, url);
      expect(response.statusCode, url).toBe(200);
      expect(response.body, url).not.toContain(shared.code);
    }
    const meta = (await get(attacker, `/research/shared-datasets/${shared.id}/export?format=json`)).json().meta;
    expect(meta).toMatchObject({ scope: 'shared', studyId: shared.id, studyCode: '', appVersion: '', appCommit: '' });
    // The owner still has it.
    expect((await get(owner, `/research/experiments/${shared.id}/database`)).json().experiment.code).toBe(shared.code);
  });

  it('gives a recreated experiment id new shared pseudonyms (no cross-incarnation linking)', async () => {
    const id = `exp-pseudonyms-${Date.now().toString(36)}`;
    const create = () => createExperiment(app, owner, { id, status: 'published', shareData: true }, {
      videos: [videoRow(id, 'video-1')],
      users: [imported('PROLIFIC-guessed-id')],
    });
    await create();
    const before = ((await sharedUsers(attacker, id, '')).json() as Page).items.map((row) => row.userId);
    await prisma.researchExperiment.delete({ where: { id } });
    await create();
    const after = ((await sharedUsers(attacker, id, '')).json() as Page).items.map((row) => row.userId);
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(1);
    expect(after[0]).not.toBe(before[0]);
  });

  it('bounds pages and export batches by bytes: large LLM audit rows (REVIEW-1 risk 3)', async () => {
    const { draft } = await createExperiment(app, owner, { participantMode: 'synthetic' });
    const big = (tag: string, index: number) => `${tag}-${index}-${'x'.repeat(200_000)}`;
    const rows = Array.from({ length: 12 }, (_, index) => ({
      experimentId: draft.id,
      callId: `call-${String(index).padStart(2, '0')}`,
      participantId: 'synthetic-p1-run-1',
      personaId: 'p1',
      personaName: 'Sam',
      personaRun: 1,
      callType: 'video_feedback' as const,
      phase: 'training' as const,
      sequence: index + 1,
      videoId: 'video-1',
      recommendationSetId: '',
      model: 'test/model',
      systemPrompt: big('system', index),
      userPrompt: big('user', index),
      rawAnswer: big('raw', index),
      parsedAnswer: { text: big('parsed', index) },
      status: 'completed' as const,
      error: '',
      latencyMs: 10,
      resultStatus: 'persisted' as const,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
    }));
    for (const row of rows) await prisma.researchExperimentSyntheticLlmCall.create({ data: row });

    // ~1 MB per row: a 500-row page holds about 8 MiB of rows, then a cursor.
    const tables = await import('../src/modules/research/tables.js');
    const pageSizes: number[] = [];
    const callIds: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await get(owner, `/research/experiments/${draft.id}/tables/syntheticLlmCalls?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(response.statusCode).toBe(200);
      const page = response.json() as Page;
      expect(page.total).toBe(12);
      expect(Buffer.byteLength(response.body)).toBeLessThan(tables.TABLE_PAGE_BYTES + 1_100_000);
      pageSizes.push(page.items.length);
      callIds.push(...page.items.map((item) => String(item.callId)));
      cursor = page.nextCursor;
    } while (cursor);
    expect(pageSizes.length).toBeGreaterThan(1);
    expect(pageSizes.every((size) => size >= 1 && size < 12)).toBe(true);
    expect(callIds).toEqual(rows.map((row) => row.callId));

    // Export batches: each holds at most about the batch budget (one row at least).
    const { ownerRowSerializer } = tables;
    const batches: number[] = [];
    for await (const batch of tables.tableRows('syntheticLlmCalls', draft.id, ownerRowSerializer('syntheticLlmCalls'), {}, 2_500_000)) {
      batches.push(batch.length);
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThan(2_500_000 + 1_100_000);
    }
    expect(batches.reduce((sum, size) => sum + size, 0)).toBe(12);
    expect(batches.length).toBeGreaterThanOrEqual(4);

    // The streamed export is complete and valid.
    const exported = await get(owner, `/research/experiments/${draft.id}/export?format=json&table=syntheticLlmCalls`);
    expect(exported.statusCode).toBe(200);
    const parsed = JSON.parse(exported.body) as Array<{ callId: string; userPrompt: string }>;
    expect(parsed.map((row) => row.callId)).toEqual(rows.map((row) => row.callId));
    expect(parsed[11]!.userPrompt).toBe(rows[11]!.userPrompt);
  });
});
