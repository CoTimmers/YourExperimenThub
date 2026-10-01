import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import { FakeExecutor, configureFakeExecutor } from './helpers/executor.js';
import { createExperiment, interactionRow, participantRef, videoRow } from './helpers/research.js';
import { bearer, loginUser, refreshCookie, refreshSession } from './helpers/session.js';
import { TERMS_VERSION } from '../src/modules/account/terms.js';

// Self-service account deletion (API-CONTRACT.md "Account"): password
// re-authentication, the participant's explicit choice (withdraw or keep
// anonymized), counters and storage accounting kept consistent, a
// researcher's studies, media, environments and publications removed, and a
// purge that is idempotent and resumable.
const CONSENT = 'Information for participants of the Example Lab study.';
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const PASSWORD = 'password123'; // createTestUser's password

function tokenFromUrl(url: string): string {
  return new URL(url).hash.slice(1);
}

describe('account deletion', () => {
  let app: FastifyInstance;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let storage: typeof import('../src/lib/storage.js')['storage'];
  let config: typeof import('../src/config.js')['config'];
  let deletion: typeof import('../src/modules/account/deletion.js');
  let lease: typeof import('../src/modules/research/synthetic-lease.js');

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    ({ storage } = await import('../src/lib/storage.js'));
    ({ config } = await import('../src/config.js'));
    deletion = await import('../src/modules/account/deletion.js');
    lease = await import('../src/modules/research/synthetic-lease.js');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await app.close();
  });

  const remove = (user: Pick<TestUser, 'accessToken'>, payload: Record<string, unknown>) =>
    app.inject({ method: 'DELETE', url: '/api/v1/account', headers: bearer(user.accessToken), payload });
  const join = (user: TestUser, experimentId: string, payload: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: `/api/v1/research/experiments/${experimentId}/assignment`, headers: user.headers, payload });
  const record = (user: TestUser, experimentId: string, participantId: string, overrides: Record<string, unknown> = {}) =>
    app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${experimentId}/interactions`,
      headers: user.headers,
      payload: { user: participantRef(experimentId, participantId), interaction: interactionRow(experimentId, participantId, { videoId: 'video-1', ...overrides }) },
    });

  /**
   * A participant with a full footprint: two studies (open code with consent
   * text and a questionnaire; an invitation study), events, answers, a
   * ranking event, and platform activity on a researcher's video next to
   * another participant's.
   */
  async function participantWorld() {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser({ accountType: 'participant' });
    const other = await createTestUser({ accountType: 'participant' });
    await prisma.user.update({ where: { id: participant.id }, data: { contactAgain: true } });

    const { draft: open } = await createExperiment(app, researcher, {
      status: 'published',
      consentText: CONSENT,
      endFormEnabled: true,
      questions: [{ id: 'q1', text: 'Anything to add?', type: 'text' }],
    }, { videos: [videoRow('placeholder', 'video-1')] });
    const joined = await join(participant, open.id, { externalId: 'PROLIFIC-SECRET-1', profile: 'age=33', consentTextHash: sha256(CONSENT) });
    expect(joined.statusCode, joined.body).toBe(200);
    const participantId = joined.json().participantId as string;
    const otherJoin = await join(other, open.id, { consentTextHash: sha256(CONSENT) });
    const otherId = otherJoin.json().participantId as string;
    for (const eventType of ['impression', 'rating']) {
      expect((await record(participant, open.id, participantId, {
        eventType,
        rating: eventType === 'rating' ? '4' : '',
        recommendationSetId: eventType === 'impression' ? 'slate-1' : '',
        metadata: eventType === 'impression' ? JSON.stringify({ watchViewId: 'view-secret-1', watchCheckpoint: 'final' }) : '',
      })).statusCode).toBe(200);
    }
    expect((await record(other, open.id, otherId)).statusCode).toBe(200);
    const answered = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${open.id}/questionnaire-responses`,
      headers: participant.headers,
      payload: {
        user: participantRef(open.id, participantId),
        submissionId: 'questionnaire-secret-1',
        responses: [{ questionId: 'q1', answerText: 'Nothing.' }],
      },
    });
    expect(answered.statusCode, answered.body).toBe(200);
    const rankingEventId = `rank-${randomUUID()}`;
    await prisma.researchExperimentRankingEvent.create({
      data: {
        id: rankingEventId, experimentId: open.id, participantId, algorithmId: 'popularity', outcome: 'python',
        candidateCount: 1, returnedCount: 1, latencyMs: 5, source: 'participant', slateId: 'slate-1',
      },
    });

    const { draft: invite } = await createExperiment(app, researcher, {
      status: 'published',
      participantMode: 'emailInvites',
      participantEmails: [participant.email, 'someone.else@example.test'],
    }, { videos: [videoRow('placeholder', 'video-1')] });
    const sent = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${invite.id}/invitations/send`, headers: researcher.headers, payload: {} });
    expect(sent.statusCode, sent.body).toBe(200);
    const link = (sent.json().invitations as Array<{ email: string; inviteUrl: string }>).find((item) => item.email === participant.email)!;
    const accepted = await app.inject({
      method: 'POST', url: '/api/v1/research/invitations/accept', headers: participant.headers, payload: { token: tokenFromUrl(link.inviteUrl) },
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect((await join(participant, invite.id)).statusCode).toBe(200);

    // Platform activity on the researcher's video, next to the other participant's.
    const { id: videoId } = await createTestVideo({ ownerId: researcher.id });
    const react = (user: TestUser) => app.inject({ method: 'PUT', url: `/api/v1/videos/${videoId}/reaction`, headers: user.headers, payload: { type: 'like' } });
    expect((await react(participant)).statusCode).toBe(200);
    expect((await react(other)).statusCode).toBe(200);
    const comment = async (user: TestUser, text: string, parentId?: string) => {
      const response = await app.inject({
        method: 'POST', url: `/api/v1/videos/${videoId}/comments`, headers: user.headers, payload: { text, ...(parentId ? { parentId } : {}) },
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json().comment.id as string;
    };
    const ownTopLevel = await comment(participant, 'My comment');
    await comment(other, 'A reply to it', ownTopLevel);
    const otherTopLevel = await comment(other, 'Other comment');
    await comment(participant, 'My reply', otherTopLevel);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/comments/${otherTopLevel}/like`, headers: participant.headers, payload: { liked: true } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/subscriptions/${researcher.handle}`, headers: participant.headers, payload: { subscribed: true } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/v1/videos/${videoId}/view`, headers: participant.headers })).statusCode).toBe(200);

    return { researcher, participant, other, open, invite, participantId, otherId, videoId, otherTopLevel, rankingEventId };
  }

  it('asks for the password and, from a participant, an explicit choice', async () => {
    const participant = await createTestUser();
    const researcher = await createTestUser({ accountType: 'researcher' });
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/account', payload: { password: PASSWORD } })).statusCode).toBe(401);
    const noChoice = await remove(participant, { password: PASSWORD });
    expect(noChoice.statusCode).toBe(400);
    expect(noChoice.json().error.message).toMatch(/choice/);
    expect((await remove(participant, { password: PASSWORD, choice: 'forget' })).statusCode).toBe(400);
    expect((await remove(researcher, { password: PASSWORD, choice: 'withdraw' })).statusCode).toBe(400);
    const wrong = await remove(participant, { password: 'not-my-password', choice: 'withdraw' });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().error.code).toBe('INVALID_PASSWORD');
    // Nothing changed.
    expect(await prisma.user.findUnique({ where: { id: participant.id } })).toMatchObject({ deletionRequestedAt: null });
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: participant.headers })).statusCode).toBe(200);
  });

  it('withdraws a participant: study rows, invitations and activity go, counters follow', async () => {
    const world = await participantWorld();
    const { participant, open, invite, participantId, videoId, otherTopLevel, researcher } = world;
    const session = await loginUser(app, participant.email, PASSWORD);
    expect(session.response.statusCode).toBe(200);
    const inviteBefore = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: invite.id } });

    const response = await remove(participant, { password: PASSWORD, choice: 'withdraw' });
    expect(response.statusCode, response.body).toBe(204);
    // The refresh cookie is cleared; no session of the account survives.
    expect(refreshCookie(response)?.value).toBe('');
    expect((await refreshSession(app, session.refreshToken)).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: participant.headers })).statusCode).toBe(401);
    expect((await loginUser(app, participant.email, PASSWORD)).response.statusCode).toBe(401);
    expect(await prisma.user.findUnique({ where: { id: participant.id } })).toBeNull();

    // Study data: gone for this participant only; the study counts one participant less.
    expect(await prisma.researchExperimentUser.findMany({ where: { experimentId: open.id }, select: { participantId: true } }))
      .toEqual([{ participantId: world.otherId }]);
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: open.id, participantId } })).toBe(0);
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: open.id } })).toBe(1);
    expect(await prisma.researchExperimentQuestionnaireResponse.count({ where: { experimentId: open.id } })).toBe(0);
    expect(await prisma.researchExperimentRankingEvent.count({ where: { experimentId: open.id } })).toBe(0);
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: open.id } })).participantCount).toBe(1);

    // Invitation study: the row, the invitation and the address on the list are gone.
    const inviteAfter = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: invite.id } });
    expect(inviteAfter.participantEmails).toEqual(['someone.else@example.test']);
    expect(inviteAfter.syncVersion).toBe(inviteBefore.syncVersion + 1);
    expect(inviteAfter.participantCount).toBe(0);
    expect(await prisma.researchExperimentInvitation.findMany({ where: { experimentId: invite.id }, select: { email: true } }))
      .toEqual([{ email: 'someone.else@example.test' }]);
    expect(await prisma.researchExperimentUser.count({ where: { experimentId: invite.id } })).toBe(0);

    // Platform activity: counters move with the rows.
    const video = await prisma.video.findUniqueOrThrow({ where: { id: videoId } });
    expect(video.likeCount).toBe(1);
    expect(video.commentCount).toBe(await prisma.comment.count({ where: { videoId } }));
    expect(video.commentCount).toBe(1); // only the other participant's top-level comment remains
    expect(await prisma.comment.findUniqueOrThrow({ where: { id: otherTopLevel } })).toMatchObject({ replyCount: 0, likeCount: 0 });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: researcher.id } })).subscriberCount).toBe(0);
    expect(await prisma.watchHistory.count({ where: { userId: participant.id } })).toBe(0);
    expect(await prisma.videoView.count({ where: { viewerKey: `u:${participant.id}` } })).toBe(0);
  });

  it('keeps a participant\'s contributions unlinked: fresh and re-keyed ids, nothing linking them to the person', async () => {
    const world = await participantWorld();
    const { participant, open, invite, participantId } = world;
    const invitedId = (await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: invite.id } })).participantId;
    const interactionIds = (await prisma.researchExperimentInteraction.findMany({
      where: { experimentId: open.id, participantId }, select: { interactionId: true },
    })).map((row) => row.interactionId);
    const joinedRow = await prisma.researchExperimentUser.findUniqueOrThrow({
      where: { experimentId_participantId: { experimentId: open.id, participantId } },
    });

    const response = await remove(participant, { password: PASSWORD, choice: 'anonymize' });
    expect(response.statusCode, response.body).toBe(204);
    expect(await prisma.user.findUnique({ where: { id: participant.id } })).toBeNull();

    const rows = await prisma.researchExperimentUser.findMany({ where: { experimentId: open.id }, orderBy: { participantId: 'asc' } });
    const kept = rows.find((row) => row.participantId !== world.otherId)!;
    expect(kept.participantId).toMatch(/^anon-[0-9a-f]{24}$/);
    expect(kept).toMatchObject({
      accountId: null, externalId: '', profile: '', contactAgain: false, source: 'anonymized',
      algorithmId: joinedRow.algorithmId, joinedAt: joinedRow.joinedAt,
      // The consent record stays: the kept data was given with consent.
      consentTextHash: sha256(CONSENT),
    });
    expect(kept.consentedAt).toEqual(joinedRow.consentedAt);
    // The study still counts the contribution.
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: open.id } })).participantCount).toBe(2);

    // Contributions stay, under the new id and new event ids.
    const events = await prisma.researchExperimentInteraction.findMany({ where: { experimentId: open.id, participantId: kept.participantId } });
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.interactionId).toMatch(/^anon-[0-9a-f]{32}$/);
      expect(interactionIds).not.toContain(event.interactionId);
    }
    expect(await prisma.researchExperimentQuestionnaireResponse.count({ where: { experimentId: open.id, participantId: kept.participantId } })).toBe(1);
    expect(await prisma.researchExperimentRankingEvent.count({ where: { experimentId: open.id, participantId: kept.participantId } })).toBe(1);
    // Slate, submission and viewing ids are re-keyed, consistently: the
    // impression still joins its ranking event, but neither matches the ids
    // an earlier export showed.
    const impression = events.find((event) => event.eventType === 'impression')!;
    const rankingEvent = await prisma.researchExperimentRankingEvent.findFirstOrThrow({ where: { experimentId: open.id, participantId: kept.participantId } });
    expect(impression.recommendationSetId).toMatch(/^anon-[0-9a-f]{32}$/);
    expect(rankingEvent.slateId).toBe(impression.recommendationSetId);
    expect(rankingEvent.id).not.toBe(world.rankingEventId);
    const metadata = JSON.parse(impression.metadata) as Record<string, string>;
    expect(metadata.watchViewId).toMatch(/^anon-[0-9a-f]{32}$/);
    expect(metadata.watchCheckpoint).toBe('final');
    expect((events.find((event) => event.eventType === 'rating')!).recommendationSetId).toBe('');
    const answer = await prisma.researchExperimentQuestionnaireResponse.findFirstOrThrow({ where: { experimentId: open.id, participantId: kept.participantId } });
    expect(answer.submissionId).toMatch(/^anon-[0-9a-f]{32}$/);
    // The invitation study's row too; its invitation and list entry are gone.
    const invited = await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: invite.id } });
    expect(invited.participantId).toMatch(/^anon-/);
    expect(await prisma.researchExperimentInvitation.count({ where: { experimentId: invite.id, email: participant.email } })).toBe(0);

    // Neither the former ids, nor the recruitment id, account id or email remain anywhere in the research tables.
    const dump = JSON.stringify(await Promise.all([
      prisma.researchExperimentUser.findMany(),
      prisma.researchExperimentInteraction.findMany(),
      prisma.researchExperimentQuestionnaireResponse.findMany(),
      prisma.researchExperimentRankingEvent.findMany(),
      prisma.researchExperimentInvitation.findMany(),
      prisma.researchExperiment.findMany({ select: { participantEmails: true } }),
    ]));
    for (const trace of [
      participantId, invitedId, 'PROLIFIC-SECRET-1', participant.id, participant.email, ...interactionIds,
      'slate-1', 'view-secret-1', 'questionnaire-secret-1', world.rankingEventId,
    ]) {
      expect(dump, trace).not.toContain(trace);
    }
  });

  it('removes a researcher\'s studies, media, environments and publications after showing the counts', async () => {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const colleague = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser();
    const fake = new FakeExecutor();
    const previousExecutor = configureFakeExecutor(config);
    vi.stubGlobal('fetch', fake.fetch);
    try {
      const { draft: shared } = await createExperiment(app, researcher, { status: 'published', shareData: true }, {
        videos: [videoRow('placeholder', 'video-1')],
      });
      const joined = await join(participant, shared.id);
      expect((await record(participant, shared.id, joined.json().participantId)).statusCode).toBe(200);
      // A colleague's copy of the shared dataset is the colleague's study.
      const { draft: copy } = await createExperiment(app, colleague, { status: 'draft' }, { videos: [videoRow('placeholder', 'video-1')] });
      // A synthetic run in progress on this replica.
      const { draft: synthetic } = await createExperiment(app, researcher, { status: 'draft', participantMode: 'synthetic' });
      await prisma.researchExperiment.update({
        where: { id: synthetic.id },
        data: { syntheticRunStatus: 'running', syntheticRunLeaseId: 'lease-1', syntheticRunHeartbeatAt: new Date() },
      });
      let aborted = false;
      const run = lease.registerActiveSyntheticRun(synthetic.id, 'lease-1', (held) => new Promise<void>((resolve) => {
        held.signal.addEventListener('abort', () => {
          aborted = true;
          resolve();
        });
      }));
      // Uploads (with a colleague's comment) and the storage they hold.
      const uploads = await Promise.all([1, 2].map(() => createTestVideo({ ownerId: researcher.id, withThumb: true })));
      await app.inject({ method: 'POST', url: `/api/v1/videos/${uploads[0]!.id}/comments`, headers: colleague.headers, payload: { text: 'Nice' } });
      await app.inject({ method: 'PUT', url: `/api/v1/subscriptions/${researcher.handle}`, headers: colleague.headers, payload: { subscribed: true } });
      const uploadedBytes = uploads.reduce((sum, upload) => sum + upload.bytes.length, 0);
      const accounted = async () => (await prisma.user.aggregate({ _sum: { storageUsedBytes: true } }))._sum.storageUsedBytes ?? 0n;
      const accountedBefore = await accounted();
      // Environments: one image of its own, one shared with the colleague's identical requirements.
      await prisma.researchEnvironment.createMany({
        data: [
          { id: `env-own-${researcher.id}`, ownerId: researcher.id, name: 'own', baseId: 'scientific-cpu-1', requirements: 'a==1', requirementsHash: 'h1', imageTag: 'yeh-env:own', status: 'ready' },
          { id: `env-shared-${researcher.id}`, ownerId: researcher.id, name: 'shared', baseId: 'scientific-cpu-1', requirements: 'b==1', requirementsHash: 'h2', imageTag: 'yeh-env:shared', status: 'ready' },
          { id: `env-colleague-${colleague.id}`, ownerId: colleague.id, name: 'same', baseId: 'scientific-cpu-1', requirements: 'b==1', requirementsHash: 'h2', imageTag: 'yeh-env:shared', status: 'ready' },
        ],
      });
      await prisma.publishedRecommenderAlgorithm.create({
        data: { id: `pub-${researcher.id}`, ownerId: researcher.id, name: 'Mine', description: '', versions: { create: { version: 1, name: 'Mine', description: '', authorDisplayName: 'R', source: 'x', checksum: 'c' } } },
      });

      const preview = await app.inject({ method: 'GET', url: '/api/v1/account/deletion-preview', headers: researcher.headers });
      expect(preview.statusCode, preview.body).toBe(200);
      expect(preview.json()).toMatchObject({
        accountType: 'researcher',
        platform: { videos: 2, videoBytes: uploadedBytes },
        research: {
          studies: 2, publishedStudies: 1, sharedDatasets: 1, participants: 1, interactions: 1,
          activeSyntheticRuns: 1, environments: 2, publishedAlgorithms: 1,
        },
      });

      const response = await remove(researcher, { password: PASSWORD });
      expect(response.statusCode, response.body).toBe(204);
      await run;
      expect(aborted).toBe(true);

      // Studies and every row of them are gone; the colleague's copy stays.
      expect(await prisma.researchExperiment.findMany({ where: { id: { in: [shared.id, synthetic.id, copy.id] } }, select: { id: true } }))
        .toEqual([{ id: copy.id }]);
      for (const table of [prisma.researchExperimentUser, prisma.researchExperimentInteraction, prisma.researchExperimentVideo] as const) {
        expect(await (table as typeof prisma.researchExperimentUser).count({ where: { experimentId: shared.id } })).toBe(0);
      }
      const datasets = await app.inject({ method: 'GET', url: '/api/v1/research/shared-datasets', headers: colleague.headers });
      expect((datasets.json().items as Array<{ id: string }>).map((item) => item.id)).not.toContain(shared.id);
      expect(fake.callsTo('DELETE', '/sandboxes/').map((call) => decodeURIComponent(call.path.split('/').pop()!)))
        .toEqual(expect.arrayContaining([shared.id, synthetic.id]));

      // Media: rows, files and their storage accounting.
      expect(await prisma.video.count({ where: { ownerId: researcher.id } })).toBe(0);
      for (const upload of uploads) await expect(storage.size(upload.fileKey)).rejects.toThrow();
      expect(await accounted()).toBe(accountedBefore - BigInt(uploadedBytes));

      // Environments: rows gone; only the image nobody else uses is released.
      expect(await prisma.researchEnvironment.count({ where: { ownerId: researcher.id } })).toBe(0);
      expect(fake.callsTo('DELETE', '/environments/images/').map((call) => decodeURIComponent(call.path.split('/').pop()!)))
        .toEqual(['yeh-env:own']);
      expect(await prisma.publishedRecommenderAlgorithm.count({ where: { ownerId: researcher.id } })).toBe(0);
      expect(await prisma.subscription.count({ where: { channelId: researcher.id } })).toBe(0);
      expect(await prisma.user.findUnique({ where: { id: researcher.id } })).toBeNull();
    } finally {
      Object.assign(config, previousExecutor);
    }
  });

  it('is idempotent, safe when run twice at once, and resumed after an interruption', async () => {
    const owner = await createTestUser({ accountType: 'researcher' });
    const { id: videoId } = await createTestVideo({ ownerId: owner.id });
    const accounts = await Promise.all([1, 2].map(() => createTestUser()));
    for (const account of accounts) {
      await app.inject({ method: 'PUT', url: `/api/v1/videos/${videoId}/reaction`, headers: account.headers, payload: { type: 'like' } });
    }
    expect((await prisma.video.findUniqueOrThrow({ where: { id: videoId } })).likeCount).toBe(2);

    // Two purges of the same account at once: each like is counted off once.
    const [first] = accounts;
    expect(await deletion.requestAccountDeletion(first!.id, 'withdraw')).toBe(true);
    expect(await deletion.requestAccountDeletion(first!.id, 'withdraw')).toBe(false);
    await Promise.all([deletion.purgeAccount(first!.id), deletion.purgeAccount(first!.id)]);
    expect((await prisma.video.findUniqueOrThrow({ where: { id: videoId } })).likeCount).toBe(1);
    expect(await deletion.purgeAccount(first!.id)).toBeNull();

    // A flagged account whose purge never ran (a crash) is finished by the supervisor's sweep.
    const second = accounts[1]!;
    await deletion.requestAccountDeletion(second.id, 'anonymize');
    expect(await deletion.resumeInterruptedDeletions(undefined, new Date())).toBe(0); // too recent: maybe still running
    const later = new Date(Date.now() + deletion.DELETION_RESUME_AFTER_MS + 1_000);
    expect(await deletion.resumeInterruptedDeletions(undefined, later)).toBe(1);
    expect(await prisma.user.findUnique({ where: { id: second.id } })).toBeNull();
    expect((await prisma.video.findUniqueOrThrow({ where: { id: videoId } })).likeCount).toBe(0);
  });

  it('counts wrong passwords per account: after five in a row it waits before checking again (DELETE /account and PATCH /auth/password)', async () => {
    const participant = await createTestUser();
    const reauth = await import('../src/modules/auth/reauth.js');
    const changePassword = (currentPassword: string) => app.inject({
      method: 'PATCH', url: '/api/v1/auth/password', headers: participant.headers, payload: { currentPassword, newPassword: 'another-password-1' },
    });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect((await remove(participant, { password: 'wrong-password', choice: 'withdraw' })).statusCode).toBe(403);
    }
    // The password change shares the count.
    for (let attempt = 1; attempt <= 2; attempt += 1) expect((await changePassword('wrong-password')).statusCode).toBe(401);
    const locked = await prisma.user.findUniqueOrThrow({ where: { id: participant.id } });
    expect(locked.reauthFailures).toBe(reauth.REAUTH_FREE_FAILURES);
    expect(locked.reauthLockedUntil).not.toBeNull();
    // Locked: refused without checking the password, even the right one (no oracle).
    for (const password of ['wrong-password', PASSWORD]) {
      const refused = await remove(participant, { password, choice: 'withdraw' });
      expect(refused.statusCode).toBe(429);
      expect(refused.json().error.code).toBe('RATE_LIMITED');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    }
    expect((await changePassword(PASSWORD)).statusCode).toBe(429);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: participant.id } })).toMatchObject({ deletionRequestedAt: null, reauthFailures: 5 });
    // The backoff doubles with each further failure, up to an hour.
    expect([5, 6, 7, 12, 30].map(reauth.reauthLockMs)).toEqual([60_000, 120_000, 240_000, 60 * 60_000, 60 * 60_000]);
    expect(reauth.reauthLockMs(4)).toBe(0);

    // Once the lock has passed (set in the past here: no waiting on the wall clock), one more failure locks for twice as long.
    await prisma.user.update({ where: { id: participant.id }, data: { reauthLockedUntil: new Date(0) } });
    const before = Date.now();
    expect((await remove(participant, { password: 'wrong-password', choice: 'withdraw' })).statusCode).toBe(403);
    const relocked = await prisma.user.findUniqueOrThrow({ where: { id: participant.id } });
    expect(relocked.reauthFailures).toBe(6);
    expect(relocked.reauthLockedUntil!.getTime() - before).toBeGreaterThanOrEqual(120_000 - 5_000);

    // A correct password (after the lock) starts the count over.
    await prisma.user.update({ where: { id: participant.id }, data: { reauthLockedUntil: new Date(0) } });
    const changed = await changePassword(PASSWORD);
    expect(changed.statusCode, changed.body).toBe(200);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: participant.id } })).toMatchObject({ reauthFailures: 0, reauthLockedUntil: null });
  });

  it('answers 202 when the purge outlasts its budget and finishes it in the background; the address stays taken like any other meanwhile', async () => {
    const routes = await import('../src/modules/account/routes.js');
    const researcher = await createTestUser({ accountType: 'researcher' });
    await createExperiment(app, researcher, { status: 'published' }, { videos: [videoRow('placeholder', 'video-1')] });
    const previous = routes.accountDeletionTiming.inlineMs;
    routes.accountDeletionTiming.inlineMs = 0;
    try {
      const response = await remove(researcher, { password: PASSWORD });
      expect(response.statusCode, response.body).toBe(202);
      expect(response.json()).toEqual({ status: 'pending' });
      expect(refreshCookie(response)?.value).toBe('');
      // Locked out from the answer on.
      expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: researcher.headers })).statusCode).toBe(401);
      expect((await loginUser(app, researcher.email, PASSWORD)).response.statusCode).toBe(401);
    } finally {
      routes.accountDeletionTiming.inlineMs = previous;
    }
    // Registering the address again answers exactly like for any account that exists: no sign of a pending deletion.
    const registerAs = (email: string) => app.inject({
      method: 'POST', url: '/api/v1/auth/register',
      payload: { accountType: 'participant', email, password: 'password-123', privacyNoticeAcknowledged: true, termsVersion: TERMS_VERSION },
    });
    const active = await createTestUser();
    const pending = await registerAs(researcher.email);
    const existing = await registerAs(active.email);
    expect(pending.statusCode).toBe(409);
    expect([pending.statusCode, pending.body]).toEqual([existing.statusCode, existing.body]);

    await routes.settleBackgroundAccountPurges();
    expect(await prisma.user.findUnique({ where: { id: researcher.id } })).toBeNull();
    expect(await prisma.researchExperiment.count({ where: { ownerId: researcher.id } })).toBe(0);
  });
});
