import { PrismaClient } from '@prisma/client';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, interactionRow, participantRef, participantUserRow, putExperiment, experimentDatabase, videoRow } from './helpers/research.js';
import { bearer } from './helpers/session.js';

// A participant write that was already past its access check when the account
// was withdrawn or anonymized (API-CONTRACT.md "Account" → "Deletion",
// research/participant-binding.ts): it either commits before the purge reads
// the participant's rows (and is deleted or re-keyed with them), or it finds
// its binding gone and writes nothing (401: the account is gone). The
// interleavings are forced with table locks held by a second connection — no
// timing assumptions.

const PASSWORD = 'password123';
const CHOICES = ['withdraw', 'anonymize'] as const;

describe('participant writes racing an account deletion', () => {
  let app: FastifyInstance;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let guards: typeof import('../src/modules/research/rank-guard.js');

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    guards = await import('../src/modules/research/rank-guard.js');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    await app.close();
  });

  /** Holds `LOCK TABLE … ACCESS EXCLUSIVE` on another connection while `run` runs. */
  async function lockedTableWhile(table: string, run: () => Promise<void>) {
    const locker = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL! } } });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
    const holder = locker.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`LOCK TABLE "${table}" IN ACCESS EXCLUSIVE MODE`);
      locked();
      await released;
    }, { maxWait: 10_000, timeout: 60_000 });
    await lockTaken;
    try {
      await run();
    } finally {
      release();
      await holder;
      await locker.$disconnect();
    }
  }

  /** Waits until at least `count` sessions wait for a lock (bounded by attempts, not by the clock). */
  async function waitForLockWaits(count: number) {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const [row] = await prisma.$queryRaw<Array<{ waiting: number }>>`
        SELECT COUNT(*)::int AS "waiting" FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row!.waiting >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`fewer than ${count} sessions ever waited for a lock`);
  }

  const remove = (user: TestUser, choice: typeof CHOICES[number]) =>
    app.inject({ method: 'DELETE', url: '/api/v1/account', headers: bearer(user.accessToken), payload: { password: PASSWORD, choice } });

  async function joinedStudy() {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser({ accountType: 'participant' });
    const { draft } = await createExperiment(app, researcher, {
      status: 'published', endFormEnabled: true, questions: [{ id: 'q1', text: 'Tell us about you', type: 'text' }],
    }, { videos: [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 })] });
    const joined = await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: { externalId: 'PROLIFIC-42' },
    });
    expect(joined.statusCode, joined.body).toBe(200);
    return { researcher, participant, draft, participantId: joined.json().participantId as string };
  }

  /** Nothing of the participant is left under its old id, and an anonymized row got nothing late. */
  async function expectNothingLate(experimentId: string, participantId: string, choice: typeof CHOICES[number]) {
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId, participantId } })).toBe(0);
    expect(await prisma.researchExperimentQuestionnaireResponse.count({ where: { experimentId, participantId } })).toBe(0);
    expect(await prisma.researchExperimentRankingEvent.count({ where: { experimentId, participantId } })).toBe(0);
    expect(await prisma.researchExperimentUser.count({ where: { experimentId, participantId } })).toBe(0);
    const rows = await prisma.researchExperimentUser.findMany({ where: { experimentId } });
    if (choice === 'withdraw') {
      expect(rows).toEqual([]);
      return;
    }
    expect(rows).toHaveLength(1);
    const anonymousId = rows[0]!.participantId;
    expect(anonymousId).toMatch(/^anon-/);
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId, participantId: anonymousId } })).toBe(0);
    expect(await prisma.researchExperimentQuestionnaireResponse.count({ where: { experimentId, participantId: anonymousId } })).toBe(0);
    expect(await prisma.researchExperimentRankingEvent.count({ where: { experimentId, participantId: anonymousId } })).toBe(0);
  }

  const writes: Record<'interaction' | 'questionnaire' | 'ranking', {
    /** A table the request reads after its access check and before its write. */
    table: string;
    send: (study: Awaited<ReturnType<typeof joinedStudy>>) => Promise<LightMyRequestResponse>;
  }> = {
    interaction: {
      table: 'ResearchExperimentVideo',
      send: ({ participant, draft, participantId }) => app.inject({
        method: 'POST', url: `/api/v1/research/experiments/${draft.id}/interactions`, headers: participant.headers,
        payload: { user: participantRef(draft.id, participantId), interaction: interactionRow(draft.id, participantId, { videoId: 'video-1' }) },
      }),
    },
    questionnaire: {
      table: 'ResearchExperimentFeedbackQuestion',
      send: ({ participant, draft, participantId }) => app.inject({
        method: 'POST', url: `/api/v1/research/experiments/${draft.id}/questionnaire-responses`, headers: participant.headers,
        payload: {
          user: participantRef(draft.id, participantId),
          submissionId: 'questionnaire-race',
          responses: [{ questionId: 'q1', answerText: 'I am Jane Doe from Ghent', answerValue: null }],
        },
      }),
    },
    ranking: {
      // The candidate pool is read before the (possibly slow) ranking; the event is written after it.
      table: 'ResearchExperimentVideo',
      send: ({ participant, draft, participantId }) => app.inject({
        method: 'POST', url: `/api/v1/research/experiments/code/${draft.code}/rank`, headers: participant.headers,
        payload: { participantId, limit: 2 },
      }),
    },
  };

  for (const choice of CHOICES) {
    for (const [kind, write] of Object.entries(writes)) {
      it(`refuses a ${kind} still in flight when the participant chose to ${choice}, and leaves nothing`, async () => {
        guards.resetParticipantRankingGuards();
        // The recommender is unreachable: the ranking falls back, then records its event.
        vi.stubGlobal('fetch', vi.fn(async () => {
          throw new TypeError('fetch failed');
        }));
        const study = await joinedStudy();
        let inFlight!: Promise<LightMyRequestResponse>;
        await lockedTableWhile(write.table, async () => {
          inFlight = write.send(study);
          await waitForLockWaits(1);
          const deleted = await remove(study.participant, choice);
          expect(deleted.statusCode, deleted.body).toBe(204);
          expect(await prisma.user.findUnique({ where: { id: study.participant.id } })).toBeNull();
        });
        const response = await inFlight;
        expect(response.statusCode, response.body).toBe(401);
        await expectNothingLate(study.draft.id, study.participantId, choice);
        expect(await prisma.researchExperimentQuestionnaireResponse.count({ where: { experimentId: study.draft.id } })).toBe(0);
      });
    }

    it(`lets an event that got in first commit, then ${choice === 'withdraw' ? 'deletes' : 're-keys'} it with the rest`, async () => {
      const study = await joinedStudy();
      let written!: Promise<LightMyRequestResponse>;
      let deletion!: Promise<LightMyRequestResponse>;
      // The write holds its binding locks, then waits on the interaction table;
      // the purge then waits on the write's locks (study row, participant row).
      await lockedTableWhile('ResearchExperimentInteraction', async () => {
        written = writes.interaction.send(study);
        await waitForLockWaits(1);
        deletion = remove(study.participant, choice);
        await waitForLockWaits(2);
      });
      const [response, deleted] = await Promise.all([written, deletion]);
      expect(response.statusCode, response.body).toBe(200);
      expect(deleted.statusCode, deleted.body).toBe(204);
      expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: study.draft.id, participantId: study.participantId } })).toBe(0);
      const interactions = await prisma.researchExperimentInteraction.findMany({ where: { experimentId: study.draft.id } });
      if (choice === 'withdraw') {
        expect(interactions).toEqual([]);
      } else {
        expect(interactions).toHaveLength(1);
        expect(interactions[0]!.participantId).toMatch(/^anon-/);
      }
    });
  }

  it('never lets anyone claim an anonymized manual-assignment row, and a save keeps it', async () => {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser({ accountType: 'participant' });
    const newcomer = await createTestUser({ accountType: 'participant' });
    const users = [participantUserRow('placeholder', 'P-7', { algorithmId: 'popularity', assignmentSource: 'manual' })];
    const { draft } = await createExperiment(app, researcher, {
      status: 'published', algorithmAssignmentMode: 'manual',
    }, { videos: [videoRow('placeholder', 'video-1')], users });
    const claim = (user: TestUser, externalId: string) => app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: user.headers, payload: { externalId },
    });
    const claimed = await claim(participant, 'P-7');
    expect(claimed.statusCode, claimed.body).toBe(200);
    expect(claimed.json()).toMatchObject({ participantId: 'P-7', algorithmId: 'popularity' });

    expect((await remove(participant, 'anonymize')).statusCode).toBe(204);
    const kept = await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: draft.id, participantId: { startsWith: 'anon-' } } });
    expect(kept).toMatchObject({ source: 'anonymized', accountId: null, externalId: '', algorithmId: 'popularity' });

    // Knowing the anonymous id does not make it claimable.
    const squat = await claim(newcomer, kept.participantId);
    expect(squat.statusCode).toBe(404);
    // The kept contribution is collected data, not an import: a save of the
    // research team's imports (the claimed P-7 is no longer one of them)
    // never replaces or deletes it.
    const saved = await putExperiment(app, researcher, draft, experimentDatabase(draft, { videos: [videoRow('placeholder', 'video-1')], users: [] }));
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await prisma.researchExperimentUser.findUnique({
      where: { experimentId_participantId: { experimentId: draft.id, participantId: kept.participantId } },
    })).toMatchObject({ source: 'anonymized', algorithmId: 'popularity' });
    expect((await claim(newcomer, kept.participantId)).statusCode).toBe(404);
  });
});
