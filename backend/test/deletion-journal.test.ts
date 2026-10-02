import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, interactionRow, participantRef, videoRow } from './helpers/research.js';
import { bearer, loginUser } from './helpers/session.js';

// The deletion journal (modules/account/deletion-journal.ts, OPERATIONS.md
// "The deletion journal"): every account deletion is recorded without
// personal data, and replaying the journal on a database restored from an
// older backup deletes those accounts again, with their owners' choices.
const PASSWORD = 'password123'; // createTestUser's password
const backendRoot = resolve(import.meta.dirname, '..');
const tsxLoader = pathToFileURL(join(backendRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;

describe('deletion journal', () => {
  let app: FastifyInstance;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let journal: typeof import('../src/modules/account/deletion-journal.js');

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    journal = await import('../src/modules/account/deletion-journal.js');
  });

  afterAll(async () => {
    await app.close();
  });

  const remove = (user: TestUser, payload: Record<string, unknown>) =>
    app.inject({ method: 'DELETE', url: '/api/v1/account', headers: bearer(user.accessToken), payload });

  /** A participant who joined a study and rated a video there. */
  async function participantInStudy() {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser();
    const { draft } = await createExperiment(app, researcher, { status: 'published' }, { videos: [videoRow('placeholder', 'video-1')] });
    const joined = await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: { externalId: 'PROLIFIC-J1' },
    });
    expect(joined.statusCode, joined.body).toBe(200);
    const participantId = joined.json().participantId as string;
    const rated = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: participant.headers,
      payload: { user: participantRef(draft.id, participantId), interaction: interactionRow(draft.id, participantId, { videoId: 'video-1', eventType: 'rating', rating: '4' }) },
    });
    expect(rated.statusCode, rated.body).toBe(200);
    return { researcher, participant, experimentId: draft.id, participantId };
  }

  it('records each deletion without personal data, and the row outlives the account', async () => {
    const { participant } = await participantInStudy();
    const researcher = await createTestUser({ accountType: 'researcher' });
    const before = Date.now();
    expect((await remove(participant, { password: PASSWORD, choice: 'anonymize' })).statusCode).toBe(204);
    expect((await remove(researcher, { password: PASSWORD })).statusCode).toBe(204);
    expect(await prisma.user.count({ where: { id: { in: [participant.id, researcher.id] } } })).toBe(0);

    const rows = await prisma.accountDeletionJournal.findMany({ where: { accountId: { in: [participant.id, researcher.id] } } });
    expect(rows.map(({ accountId, accountType, choice }) => ({ accountId, accountType, choice })).sort((a, b) => a.accountType.localeCompare(b.accountType)))
      .toEqual([
        { accountId: participant.id, accountType: 'participant', choice: 'anonymize' },
        { accountId: researcher.id, accountType: 'researcher', choice: null },
      ]);
    // "About now", not a strict order: the wall clock can step backwards
    // (NTP, WSL resyncs) between two readings.
    for (const row of rows) expect(Math.abs(row.requestedAt.getTime() - before)).toBeLessThan(60_000);
    // Nothing else: no email, name or handle.
    expect(Object.keys(rows[0]!).sort()).toEqual(['accountId', 'accountType', 'choice', 'requestedAt']);
    const exported = journal.formatDeletionJournal(await journal.readDeletionJournal());
    expect(exported).not.toContain(participant.email);
    expect(exported).toContain(`\t${participant.id}\tparticipant\tanonymize\n`);
    expect(exported).toContain(`\t${researcher.id}\tresearcher\t-\n`);
  });

  it('parses its own format strictly, keeping the earliest entry of an account', () => {
    const id = randomUUID();
    const entries = journal.parseDeletionJournal([
      '# yeh-deletion-journal/1: a comment',
      `2026-09-30T12:00:00.000Z\t${id}\tparticipant\twithdraw`,
      '',
      `2026-09-29T08:00:00.000Z\t${id}\tparticipant\twithdraw`,
      `2026-09-30T13:00:00.000Z\tresearcher-1\tresearcher\t-`,
    ].join('\n'));
    expect(entries.map((entry) => [entry.accountId, entry.requestedAt.toISOString(), entry.choice])).toEqual([
      [id, '2026-09-29T08:00:00.000Z', 'withdraw'],
      ['researcher-1', '2026-09-30T13:00:00.000Z', null],
    ]);
    expect(journal.parseDeletionJournal(journal.formatDeletionJournal(entries))).toEqual(entries);
    for (const bad of [
      `2026-09-30T12:00:00.000Z\t${id}\tparticipant`, // a field missing
      `yesterday\t${id}\tparticipant\twithdraw`,
      `2026-09-30T12:00:00.000Z\t${id}; DROP TABLE\tparticipant\twithdraw`,
      `2026-09-30T12:00:00.000Z\t${id}\tadmin\t-`,
      `2026-09-30T12:00:00.000Z\t${id}\tparticipant\t-`, // a participant always chose
      `2026-09-30T12:00:00.000Z\t${id}\tresearcher\twithdraw`,
    ]) {
      expect(() => journal.parseDeletionJournal(bad), bad).toThrow(journal.DeletionJournalFormatError);
    }
  });

  it('deletes again, with the recorded choice, the accounts a restore brought back; idempotent', async () => {
    const world = await participantInStudy();
    const kept = await participantInStudy();
    const researcher = await createTestUser({ accountType: 'researcher' });
    const requestedAt = new Date(Date.now() - 3_600_000);
    const since = new Date(Date.now() - 2 * 3_600_000);
    const entries = journal.parseDeletionJournal([
      `${requestedAt.toISOString()}\t${world.participant.id}\tparticipant\twithdraw`,
      `${requestedAt.toISOString()}\t${kept.participant.id}\tparticipant\tanonymize`,
      `${new Date(since.getTime() - 60_000).toISOString()}\t${researcher.id}\tresearcher\t-`,
      `${requestedAt.toISOString()}\t${randomUUID()}\tparticipant\twithdraw`, // deleted before the backup was taken
    ].join('\n'));

    const report = await journal.replayDeletionJournal(entries, { since });
    expect({ deleted: report.deleted, absent: report.absent, pending: report.pending, afterSince: report.afterSince })
      .toEqual({ deleted: 3, absent: 1, pending: 0, afterSince: 3 });
    expect(await prisma.user.count({ where: { id: { in: [world.participant.id, kept.participant.id, researcher.id] } } })).toBe(0);
    // withdraw: the study rows are gone; anonymize: they stay, unlinked.
    expect(await prisma.researchExperimentUser.count({ where: { experimentId: world.experimentId } })).toBe(0);
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: world.experimentId, participantId: world.participantId } })).toBe(0);
    const anonymized = await prisma.researchExperimentUser.findMany({ where: { experimentId: kept.experimentId } });
    expect(anonymized).toHaveLength(1);
    expect(anonymized[0]).toMatchObject({ accountId: null, externalId: '' });
    expect(anonymized[0]!.participantId).toMatch(/^anon-/);
    // The journal of this database has every entry back (for the next copy).
    expect(await prisma.accountDeletionJournal.count({ where: { accountId: { in: entries.map((entry) => entry.accountId) } } })).toBe(4);
    const recorded = await prisma.accountDeletionJournal.findUniqueOrThrow({ where: { accountId: kept.participant.id } });
    expect(recorded).toMatchObject({ choice: 'anonymize', requestedAt });

    const again = await journal.replayDeletionJournal(entries, { since });
    expect({ deleted: again.deleted, absent: again.absent }).toEqual({ deleted: 0, absent: 4 });
    // Signing in no longer works.
    expect((await loginUser(app, world.participant.email, PASSWORD)).response.statusCode).toBe(401);
  });

  it('prunes rows once every backup that could hold the account has expired, never a pending deletion', async () => {
    const pending = await createTestUser();
    const now = new Date();
    const old = new Date(now.getTime() - 40 * 86_400_000);
    const recent = new Date(now.getTime() - 20 * 86_400_000);
    const gone = randomUUID();
    const young = randomUUID();
    await prisma.user.update({ where: { id: pending.id }, data: { deletionRequestedAt: old, deletionChoice: 'withdraw' } });
    await prisma.accountDeletionJournal.createMany({
      data: [
        { accountId: gone, accountType: 'participant', choice: 'withdraw', requestedAt: old },
        { accountId: young, accountType: 'researcher', choice: null, requestedAt: recent },
        { accountId: pending.id, accountType: 'participant', choice: 'withdraw', requestedAt: old },
      ],
    });
    // Retention 30 days: the 40-day-old row of a deleted account goes.
    expect(await journal.pruneDeletionJournal(now, 30)).toBe(1);
    const left = (await prisma.accountDeletionJournal.findMany({ where: { accountId: { in: [gone, young, pending.id] } } })).map((row) => row.accountId);
    expect(left.sort()).toEqual([young, pending.id].sort());
  });

  it('runs as a command in the API image: replay from stdin, report on stdout', async () => {
    const participant = await createTestUser();
    const input = `${new Date().toISOString()}\t${participant.id}\tparticipant\twithdraw\n`;
    const run = (args: string[], stdin: string) => spawnSync(
      process.execPath,
      ['--import', tsxLoader, join(backendRoot, 'src', 'cli', 'deletion-journal.ts'), ...args],
      { cwd: backendRoot, env: { ...process.env, NODE_ENV: 'test' }, input: stdin, encoding: 'utf8', timeout: 60_000 },
    );
    const replayed = run(['replay', '--since', new Date(Date.now() - 60_000).toISOString()], input);
    expect(replayed.status, replayed.stderr).toBe(0);
    expect(replayed.stdout).toContain(`deleted again: account ${participant.id} (participant, withdraw`);
    expect(replayed.stdout).toContain('1 account(s) deleted again, 0 pending, 0 already absent');
    expect(await prisma.user.count({ where: { id: participant.id } })).toBe(0);

    const exported = run(['export'], '');
    expect(exported.status, exported.stderr).toBe(0);
    expect(exported.stdout).toMatch(/^# yeh-deletion-journal\/1/);
    expect(exported.stdout).toContain(`\t${participant.id}\tparticipant\twithdraw\n`);

    const invalid = run(['replay'], 'not a journal line\n');
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('invalid input, nothing was changed');
    expect(run(['bogus'], '').status).toBe(2);
  }, 180_000);
});
