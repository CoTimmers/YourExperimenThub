import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import {
  createExperiment,
  experimentDatabase,
  interactionRow,
  participantRef,
  participantUserRow,
  publishExperiment,
  putExperiment,
  videoRow,
  type ExperimentDraft,
} from './helpers/research.js';

const PYTHON_SOURCE = 'def score_candidate(candidate, context):\n    return 1.0';
const PROJECT_SOURCE = 'class Recommender:\n    SECRET_PROJECT_TOKEN = "project-secret-0xdeadbeef"\n    def rank(self, request):\n        return {}';
const PROJECT_ENVIRONMENT_ID = 'env-secret-environment-id';

type Assignment = {
  participantId: string;
  externalId: string;
  algorithmId: string;
  assignmentSource: string;
  ownerParticipant: boolean;
  progress: {
    completedVideoIds: string[];
    completedVideoCount: number;
    videoPhaseComplete: boolean;
    questionnaireSubmitted: boolean;
    completed: boolean;
  };
};

describe('research participant routes', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let participant: TestUser;
  let draft: ExperimentDraft;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    owner = await createTestUser({ accountType: 'researcher' });
    participant = await createTestUser({ accountType: 'participant' });
    const created = await createExperiment(app, owner, { status: 'published', shareData: true, participantLanguage: 'fr' }, {
      videos: [
        videoRow('placeholder', 'video-1', {
          metadataJson: '{"provider":"secret-metadata"}',
          enrichmentStatus: 'partial',
          enrichmentError: 'YouTube API failed: SECRET-ENRICHMENT-DIAGNOSTIC',
        }),
        videoRow('placeholder', 'video-2', { position: 1 }),
      ],
    });
    draft = created.draft;
    // Researcher Python lives only in the owner's row; write it directly so the
    // save-time Python validation (which needs the recommender) is not involved.
    await prisma.researchExperiment.update({
      where: { id: draft.id },
      data: {
        customAlgorithmName: 'secret-scorer',
        customAlgorithmCode: PYTHON_SOURCE,
        customPreFilterName: 'secret-pre',
        customPreFilterCode: PYTHON_SOURCE,
        // Sandbox project files and the environment id are owner-only (contract P5).
        customAlgorithmMode: 'project',
        customProjectFiles: { 'recommender.py': PROJECT_SOURCE, 'helpers/util.py': 'X = 1' },
        customProjectEnvironmentId: PROJECT_ENVIRONMENT_ID,
        publishedAlgorithms: [{
          publicationId: 'publication-1',
          name: 'Community baseline',
          version: 1,
          authorDisplayName: 'Someone',
          description: 'Frozen.',
          source: PYTHON_SOURCE,
          contractVersion: 'candidate-context-v1',
          checksum: 'a'.repeat(64),
        }],
      },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  function join(user: TestUser, experimentId: string, body: Record<string, unknown> = {}) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${experimentId}/assignment`,
      headers: user.headers,
      payload: body,
    });
  }

  function recordInteraction(user: TestUser, experimentId: string, participantId: string, overrides: Record<string, unknown> = {}) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${experimentId}/interactions`,
      headers: user.headers,
      payload: {
        user: participantRef(experimentId, participantId),
        interaction: interactionRow(experimentId, participantId, overrides),
      },
    });
  }

  it('serves the participant payload without researcherId, result tables, provider metadata or Python source', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${draft.code}`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { experiment: Record<string, unknown>; database: Record<string, unknown> };
    expect(body.experiment).not.toHaveProperty('researcherId');
    expect((body.database.experiment as Record<string, unknown>)).not.toHaveProperty('researcherId');
    expect(body.experiment).toMatchObject({
      id: draft.id,
      participantEmails: [],
      participantLanguage: 'fr',
      customAlgorithmName: 'secret-scorer',
      customAlgorithmCode: '',
      customPreFilterCode: '',
      customPostFilterCode: '',
      customAlgorithmMode: 'project',
      customProjectFiles: {},
      customProjectEnvironmentId: '',
      publishedAlgorithms: [expect.objectContaining({ publicationId: 'publication-1', source: '' })],
      syntheticPersonas: [],
      interactions: '',
      userIds: '',
    });
    // Explicit allow-lists: exactly these keys, and no researcher diagnostics
    // (run state, counters, enrichment status and error text).
    expect(Object.keys(body.experiment).sort()).toEqual([
      'algorithmAssignmentMode', 'algorithms', 'code', 'completionUrl', 'consentText', 'consentTextHash', 'createdAt', 'customAlgorithmCode',
      'customAlgorithmMode', 'customAlgorithmName', 'customPostFilterCode', 'customPostFilterName', 'customPreFilterCode',
      'customPreFilterName', 'customProjectEnvironmentId', 'customProjectFiles', 'datasetMode', 'datasetName', 'endFormEnabled', 'experimentPurpose',
      'feedbackTypes', 'hasCompletionUrl', 'id', 'interactionDepth', 'interactions', 'metadata', 'name', 'openRouterModel', 'participantEmails',
      'participantInstructions', 'participantLanguage', 'participantMode', 'postFilterMethods', 'preFilterMethods',
      'publishedAlgorithms', 'questions', 'recommendationLimit', 'shareAlgorithm', 'shareData', 'shareDataOnPublish', 'status',
      'syncVersion', 'syntheticChoicePrompt', 'syntheticDecisionPrompt', 'syntheticPersonas', 'syntheticQuestionnairePrompt',
      'syntheticSystemPrompt', 'trainBeforeStart', 'trainingVideoIds', 'trainingVideoSelection', 'updatedAt', 'userIds',
      'videoFormat', 'videoIds', 'warmupInteractions', 'warmupMinWatchSeconds', 'warmupVideoIds',
    ]);
    expect(Object.keys(body.database.experiment as Record<string, unknown>).sort()).toEqual([
      'code', 'createdAt', 'customPostFilterName', 'customPreFilterName', 'datasetMode', 'id', 'name', 'postFilterMethods',
      'preFilterMethods', 'status', 'updatedAt', 'videoFormat',
    ]);
    for (const video of body.database.videos as Array<Record<string, unknown>>) {
      expect(Object.keys(video).sort()).toEqual([
        'channelTitle', 'commentCount', 'datasetName', 'description', 'durationSeconds', 'experimentId', 'likeCount',
        'playable', 'position', 'providerUrl', 'publishedAt', 'source', 'sourceId', 'tags', 'thumbnailUrl', 'title', 'url',
        'videoId', 'viewCount',
      ]);
    }
    expect(JSON.stringify(body)).not.toContain('SECRET-ENRICHMENT-DIAGNOSTIC');
    expect(JSON.stringify(body)).not.toContain(PYTHON_SOURCE);
    expect(JSON.stringify(body)).not.toContain('SECRET_PROJECT_TOKEN');
    expect(JSON.stringify(body)).not.toContain('helpers/util.py');
    expect(JSON.stringify(body)).not.toContain(PROJECT_ENVIRONMENT_ID);
    expect(JSON.stringify(body)).not.toContain('secret-metadata');
    // Contract C15: only the study definition, never result tables.
    expect(Object.keys(body.database).sort()).toEqual(['algorithms', 'experiment', 'feedbackQuestions', 'videos']);
    const videos = body.database.videos as Array<Record<string, unknown>>;
    expect(videos.map((video) => video.videoId)).toEqual(['video-1', 'video-2']);
    expect(videos[0]).not.toHaveProperty('metadataJson');
  });

  it('answers a matching If-None-Match with 304 and changes the ETag when the study changes', async () => {
    const first = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^".+"$/);
    expect(first.headers['cache-control']).toBe('private, no-cache');

    const revalidated = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${draft.code}`,
      headers: { 'if-none-match': etag },
    });
    expect(revalidated.statusCode).toBe(304);
    expect(revalidated.body).toBe('');
    expect(revalidated.headers.etag).toBe(etag);

    // Background enrichment changes videos without a new syncVersion.
    await prisma.researchExperimentVideo.update({
      where: { experimentId_videoId: { experimentId: draft.id, videoId: 'video-2' } },
      data: { title: 'Enriched title', enrichedAt: new Date().toISOString() },
    });
    // The version probe is reused for PROBE_TTL_MS (a burst of participants
    // costs one probe): within it, the cached version still answers 304 …
    const withinTtl = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${draft.code}`,
      headers: { 'if-none-match': etag },
    });
    expect(withinTtl.statusCode).toBe(304);
    // … and once it expired, the enrichment is a new version.
    const { expireStudyPayloadProbes } = await import('../src/modules/research/study-payload.js');
    expireStudyPayloadProbes();
    const changed = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${draft.code}`,
      headers: { 'if-none-match': etag },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(etag);
    expect((changed.json().database.videos as Array<{ title: string }>)[1]!.title).toBe('Enriched title');
  });

  it('never serves the cached study payload of a deleted experiment to a recreation of its id (REVIEW-1 M1)', async () => {
    // Same id, same syncVersion, the same client-supplied timestamps and an
    // identical video set: before the incarnation token, the recreated study
    // matched the previous one's cache key (and ETag) on a replica that was
    // not told about the delete.
    const researcherB = await createTestUser({ accountType: 'researcher' });
    const id = `exp-reused-${Date.now().toString(36)}`;
    // Timestamps are the server's; pin both incarnations to the same ones.
    const stamps = { createdAt: new Date('2026-09-01T00:00:00.000Z'), updatedAt: new Date('2026-09-01T00:00:00.000Z') };
    const videos = [videoRow(id, 'video-1'), videoRow(id, 'video-2', { position: 1 })];
    const { draft: first } = await createExperiment(app, owner, { id, status: 'published', name: 'Study of A' }, { videos });
    await prisma.researchExperiment.update({ where: { id }, data: stamps });
    const before = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${first.code}` });
    expect(before.json().experiment.name).toBe('Study of A');
    await prisma.researchExperiment.delete({ where: { id } });
    const { draft: second } = await createExperiment(app, researcherB, { id, status: 'published', name: 'Study of B' }, { videos });
    await prisma.researchExperiment.update({ where: { id }, data: stamps });
    const after = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${second.code}`,
      headers: { 'if-none-match': String(before.headers.etag) },
    });
    expect(after.statusCode).toBe(200);
    expect(after.headers.etag).not.toBe(before.headers.etag);
    expect(after.json().experiment.name).toBe('Study of B');
  });

  it('marks deleted or private platform videos as not playable', async () => {
    const { createTestVideo } = await import('./helpers/media.js');
    const uploader = await createTestUser({ accountType: 'researcher' });
    const visible = await createTestVideo({ ownerId: uploader.id });
    const hidden = await createTestVideo({ ownerId: uploader.id });
    const deleted = await createTestVideo({ ownerId: uploader.id });
    const { draft: platform } = await createExperiment(app, owner, { status: 'published' }, {
      videos: [
        videoRow('placeholder', visible.id, { source: 'platform', sourceId: visible.id }),
        videoRow('placeholder', hidden.id, { source: 'platform', sourceId: hidden.id, position: 1 }),
        videoRow('placeholder', deleted.id, { source: 'platform', sourceId: deleted.id, position: 2 }),
      ],
    });
    await prisma.video.update({ where: { id: hidden.id }, data: { visibility: 'private' } });
    await prisma.video.delete({ where: { id: deleted.id } });
    const response = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${platform.code}` });
    expect(response.statusCode).toBe(200);
    const playable = Object.fromEntries((response.json().database.videos as Array<{ videoId: string; playable: boolean }>)
      .map((video) => [video.videoId, video.playable]));
    expect(playable).toEqual({ [visible.id]: true, [hidden.id]: false, [deleted.id]: false });
  });

  it('derives the participant id on the server; clients cannot choose or squat one (C12)', async () => {
    const chosenId = await join(participant, draft.id, { participantId: 'p-001' });
    expect(chosenId.statusCode).toBe(400);

    const assigned = await join(participant, draft.id, { externalId: 'PROLIFIC-123', profile: 'age=30' });
    expect(assigned.statusCode, assigned.body).toBe(200);
    const assignment = assigned.json() as Assignment;
    expect(assignment.participantId).toMatch(/^p-[0-9a-f]{20}$/);
    expect(assignment).toMatchObject({
      externalId: 'PROLIFIC-123',
      algorithmId: expect.any(String),
      ownerParticipant: false,
      progress: { completedVideoIds: [], completedVideoCount: 0, videoPhaseComplete: false, questionnaireSubmitted: false, completed: false },
    });

    // Joining again is idempotent and keeps the identity.
    const again = (await join(participant, draft.id)).json() as Assignment;
    expect(again.participantId).toBe(assignment.participantId);
    expect(again.externalId).toBe('PROLIFIC-123');

    // Another account gets its own id and cannot write under the first one.
    const intruder = await createTestUser({ accountType: 'participant' });
    const intruderAssignment = (await join(intruder, draft.id)).json() as Assignment;
    expect(intruderAssignment.participantId).not.toBe(assignment.participantId);
    const squat = await recordInteraction(intruder, draft.id, assignment.participantId, { videoId: 'video-1' });
    expect(squat.statusCode).toBe(403);

    const row = await prisma.researchExperimentUser.findUniqueOrThrow({
      where: { experimentId_participantId: { experimentId: draft.id, participantId: assignment.participantId } },
    });
    expect(row).toMatchObject({ source: 'open', externalId: 'PROLIFIC-123', accountId: participant.id, profile: 'age=30' });
  });

  it('lets the external id change only until the participant produced data', async () => {
    const user = await createTestUser({ accountType: 'participant' });
    const first = (await join(user, draft.id, { externalId: 'TYPO-1' })).json() as Assignment;
    const corrected = await join(user, draft.id, { externalId: 'FIXED-1' });
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json()).toMatchObject({ participantId: first.participantId, externalId: 'FIXED-1' });

    expect((await recordInteraction(user, draft.id, first.participantId, { videoId: 'video-1' })).statusCode).toBe(200);
    const late = await join(user, draft.id, { externalId: 'OTHER-2' });
    expect(late.statusCode).toBe(409);
    expect(late.json().error.code).toBe('CONFLICT');
    // Re-joining without an external id still works.
    expect((await join(user, draft.id)).json()).toMatchObject({ externalId: 'FIXED-1' });
  });

  it('enforces video membership, stamps interactions with server time and reports progress', async () => {
    const user = await createTestUser({ accountType: 'participant' });
    const unbound = await recordInteraction(user, draft.id, 'p-anything', { videoId: 'video-1' });
    expect(unbound.statusCode).toBe(403);

    const { participantId } = (await join(user, draft.id)).json() as Assignment;
    const foreignVideo = await recordInteraction(user, draft.id, participantId, { videoId: 'not-a-member' });
    expect(foreignVideo.statusCode).toBe(400);

    // The event row is strict and has no createdAt: a client clock is refused, never stored.
    const clientClock = await recordInteraction(user, draft.id, participantId, {
      interactionId: 'int-clock',
      videoId: 'video-1',
      createdAt: '2000-01-01T00:00:00.000Z',
    });
    expect(clientClock.statusCode).toBe(400);
    expect(clientClock.json().error.message).toContain('createdAt');

    const before = Date.now();
    const saved = await recordInteraction(user, draft.id, participantId, {
      interactionId: 'int-fixed',
      videoId: 'video-1',
    });
    expect(saved.statusCode).toBe(200);
    const ack = saved.json() as { createdAt: string; completedVideoCount: number; videoPhaseComplete: boolean };
    expect(new Date(ack.createdAt).getTime()).toBeGreaterThanOrEqual(before - 1_000);
    expect(ack.createdAt).not.toBe('2000-01-01T00:00:00.000Z');
    expect(ack).toMatchObject({ completedVideoCount: 1, videoPhaseComplete: true });

    const stored = await prisma.researchExperimentInteraction.findUnique({
      where: { experimentId_interactionId: { experimentId: draft.id, interactionId: 'int-fixed' } },
    });
    expect(stored?.createdAt).toBe(ack.createdAt);
    expect(stored?.source).toBe('runtime');
    // An idempotent retry answers with the stored time, not a fresh one.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const retried = await recordInteraction(user, draft.id, participantId, { interactionId: 'int-fixed', videoId: 'video-1' });
    expect(retried.statusCode).toBe(200);
    expect(retried.json().createdAt).toBe(ack.createdAt);

    const progress = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/progress`, headers: user.headers });
    expect(progress.statusCode).toBe(200);
    expect(progress.json()).toEqual({
      participantId,
      preview: false,
      // This study has no completion URL (research-completion-url.test.ts).
      completionUrl: '',
      progress: {
        completedVideoIds: ['video-1'],
        completedVideoCount: 1,
        skippedVideoIds: [],
        skippedVideoCount: 0,
        videoPhaseComplete: true,
        questionnaireSubmitted: false,
        completed: true,
      },
    });
    // Re-joining resumes from the server-side progress.
    expect(((await join(user, draft.id)).json() as Assignment).progress.completedVideoIds).toEqual(['video-1']);

    const stranger = await createTestUser({ accountType: 'participant' });
    const notJoined = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/progress`, headers: stranger.headers });
    expect(notJoined.statusCode).toBe(403);
    const ownerPreview = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/progress`, headers: owner.headers });
    expect(ownerPreview.json()).toEqual({
      participantId: '',
      preview: true,
      completionUrl: '',
      progress: {
        completedVideoIds: [], completedVideoCount: 0, skippedVideoIds: [], skippedVideoCount: 0, videoPhaseComplete: false, questionnaireSubmitted: false, completed: false,
      },
    });
  });

  it('flags the owner joining outside preview and keeps owner rows out of participantCount and the round robin', async () => {
    const before = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } });
    const ownerJoin = await join(owner, draft.id);
    expect(ownerJoin.statusCode).toBe(200);
    expect(ownerJoin.json()).toMatchObject({ ownerParticipant: true });
    const row = await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: draft.id, accountId: owner.id } });
    expect(row.source).toBe('owner');
    const after = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } });
    expect(after.participantCount).toBe(before.participantCount);
    // The owner's session does not take a round-robin slot (the arms stay balanced).
    expect(after.nextAssignmentIndex).toBe(before.nextAssignmentIndex);
  });

  it('merges the cumulative watch_time reports of one viewing into one row and refuses a reused id with other content', async () => {
    const user = await createTestUser({ accountType: 'participant' });
    const { participantId } = (await join(user, draft.id)).json() as Assignment;
    const watch = (watchTimeMs: string, reason: string) =>
      recordInteraction(user, draft.id, participantId, {
        interactionId: 'watch-view-1',
        videoId: 'video-2',
        eventType: 'watch_time',
        rating: '',
        watchTimeMs,
        metadata: JSON.stringify({ watchViewId: 'view-1', reason }),
      });
    const first = await watch('1500', 'threshold');
    expect(first.statusCode, first.body).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const hidden = await watch('60000', 'hidden');
    expect(hidden.statusCode).toBe(200);
    expect(hidden.json().createdAt).toBe(first.json().createdAt);
    // A smaller (late, reordered) report never lowers the stored value.
    expect((await watch('30000', 'stale')).statusCode).toBe(200);
    expect((await watch('120000.5', 'final')).statusCode).toBe(200);
    expect((await watch('90000', 'late')).statusCode).toBe(200);
    const rows = await prisma.researchExperimentInteraction.findMany({
      where: { experimentId: draft.id, participantId, eventType: 'watch_time' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ interactionId: 'watch-view-1', watchTimeMs: '120000.5', createdAt: first.json().createdAt });
    expect(JSON.parse(rows[0]!.metadata)).toEqual({ watchViewId: 'view-1', reason: 'final' });

    // The same id for another video or event type is a conflict.
    const otherVideo = await recordInteraction(user, draft.id, participantId, {
      interactionId: 'watch-view-1', videoId: 'video-1', eventType: 'watch_time', rating: '', watchTimeMs: '2000',
    });
    expect(otherVideo.statusCode).toBe(409);
    expect(otherVideo.json().error.code).toBe('INTERACTION_CONFLICT');

    // Other event types: identical re-post is idempotent, different content is 409.
    const rated = await recordInteraction(user, draft.id, participantId, { interactionId: 'rate-once', videoId: 'video-2', rating: '4' });
    expect(rated.statusCode).toBe(200);
    const again = await recordInteraction(user, draft.id, participantId, { interactionId: 'rate-once', videoId: 'video-2', rating: '4' });
    expect(again.statusCode).toBe(200);
    expect(again.json().createdAt).toBe(rated.json().createdAt);
    const changed = await recordInteraction(user, draft.id, participantId, { interactionId: 'rate-once', videoId: 'video-2', rating: '2' });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error.code).toBe('INTERACTION_CONFLICT');
    const stored = await prisma.researchExperimentInteraction.findUniqueOrThrow({
      where: { experimentId_interactionId: { experimentId: draft.id, interactionId: 'rate-once' } },
    });
    expect(stored.rating).toBe('4');
  });

  it('keeps the largest of concurrent watch_time reports of one viewing', async () => {
    const user = await createTestUser({ accountType: 'participant' });
    const { participantId } = (await join(user, draft.id)).json() as Assignment;
    const values = ['4000', '1500', '9000', '2500', '7000', '8999.9'];
    const responses = await Promise.all(values.map((watchTimeMs) => recordInteraction(user, draft.id, participantId, {
      interactionId: 'watch-concurrent', videoId: 'video-1', eventType: 'watch_time', rating: '', watchTimeMs,
    })));
    expect(responses.map((response) => response.statusCode)).toEqual(values.map(() => 200));
    const row = await prisma.researchExperimentInteraction.findUniqueOrThrow({
      where: { experimentId_interactionId: { experimentId: draft.id, interactionId: 'watch-concurrent' } },
    });
    expect(row.watchTimeMs).toBe('9000');
  });

  it('stores one questionnaire per participant; the same submissionId is idempotent (C12)', async () => {
    const { draft: survey } = await createExperiment(app, owner, {
      status: 'published',
      endFormEnabled: true,
      questions: [{ id: 'q1', text: 'Trust', type: 'agreement' }, { id: 'q2', text: 'Why?', type: 'text' }],
    }, {
      videos: [videoRow('placeholder', 'video-1')],
    });
    const user = await createTestUser({ accountType: 'participant' });
    const { participantId } = (await join(user, survey.id)).json() as Assignment;
    const submit = (submissionId: string | undefined, value: number) => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${survey.id}/questionnaire-responses`,
      headers: user.headers,
      payload: {
        user: participantRef(survey.id, participantId),
        ...(submissionId ? { submissionId } : {}),
        responses: [{ questionId: 'q1', answerValue: value }, { questionId: 'q2', answerText: 'Because.' }],
      },
    });
    const first = await submit('submission-abc', 4);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().responses).toEqual([
      expect.objectContaining({ questionId: 'q1', answerText: 'Agree', answerValue: 4, submissionId: 'submission-abc' }),
      expect.objectContaining({ questionId: 'q2', answerText: 'Because.', answerValue: null, submissionId: 'submission-abc' }),
    ]);

    const retried = await submit('submission-abc', 1);
    expect(retried.statusCode).toBe(200);
    expect(retried.json().responses.map((row: { answerValue: number | null }) => row.answerValue)).toEqual([4, null]);

    for (const second of [await submit('submission-other', 1), await submit(undefined, 1)]) {
      expect(second.statusCode).toBe(409);
      expect(second.json().error.code).toBe('QUESTIONNAIRE_ALREADY_SUBMITTED');
    }
    const stored = await prisma.researchExperimentQuestionnaireResponse.findMany({ where: { experimentId: survey.id } });
    expect(stored.map((row) => row.answerValue).sort()).toEqual([4, null].sort());
    const progress = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${survey.id}/progress`, headers: user.headers });
    expect(progress.json().progress).toMatchObject({ questionnaireSubmitted: true, completed: false });
  });

  it('binds manual-mode participants to imported rows without rewriting them (C12)', async () => {
    const { draft: manual } = await createExperiment(app, owner, {
      status: 'published',
      algorithms: ['popularity', 'recency'],
      algorithmAssignmentMode: 'manual',
    }, {
      videos: [videoRow('placeholder', 'video-1')],
      users: [
        participantUserRow('placeholder', 'P-100', { source: 'imported', algorithmId: 'recency', assignmentSource: 'unassigned' }),
        participantUserRow('placeholder', 'P-200', { source: 'imported', algorithmId: 'popularity', assignmentSource: 'unassigned' }),
      ],
    });
    const first = await createTestUser({ accountType: 'participant' });
    const second = await createTestUser({ accountType: 'participant' });

    const missing = await join(first, manual.id);
    expect(missing.statusCode).toBe(400);
    const unknown = await join(first, manual.id, { externalId: 'P-999' });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.message).toBe('Unknown participant identifier');

    const claimed = await join(first, manual.id, { externalId: 'P-100' });
    expect(claimed.statusCode, claimed.body).toBe(200);
    expect(claimed.json()).toMatchObject({ participantId: 'P-100', externalId: 'P-100', algorithmId: 'recency', assignmentSource: 'manual' });

    const taken = await join(second, manual.id, { externalId: 'P-100' });
    expect(taken.statusCode).toBe(409);
    const switching = await join(first, manual.id, { externalId: 'P-200' });
    expect(switching.statusCode).toBe(409);

    const row = await prisma.researchExperimentUser.findUniqueOrThrow({
      where: { experimentId_participantId: { experimentId: manual.id, participantId: 'P-100' } },
    });
    expect(row).toMatchObject({ source: 'imported', algorithmId: 'recency', accountId: first.id });
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: manual.id } })).participantCount).toBe(1);
  });

  it('writes participant row fields at assignment only; submissions carry just the participant reference (C12)', async () => {
    const { draft: manual } = await createExperiment(app, owner, {
      status: 'published',
      algorithms: ['popularity', 'recency'],
      algorithmAssignmentMode: 'manual',
      endFormEnabled: true,
      questions: [{ id: 'q1', text: 'Why?', type: 'text' }],
    }, {
      videos: [videoRow('placeholder', 'video-1')],
      users: [participantUserRow('placeholder', 'P-300', {
        source: 'imported', algorithmId: 'recency', assignmentSource: 'unassigned', profile: 'age=41; panel=B',
      })],
    });
    const user = await createTestUser({ accountType: 'participant' });
    // The contact consent is the account's (registration, account settings), never part of a join.
    await prisma.user.update({ where: { id: user.id }, data: { contactAgain: true } });
    const joinWithContact = await join(user, manual.id, { externalId: 'P-300', contactAgain: true });
    expect(joinWithContact.statusCode).toBe(400);
    expect(joinWithContact.json().error.message).toMatch(/Unrecognized key.*contactAgain/);
    // Claiming an imported row with a profile is refused (the import is research data), and nothing is bound.
    const claimWithProfile = await join(user, manual.id, { externalId: 'P-300', profile: '' });
    expect(claimWithProfile.statusCode).toBe(400);
    expect(claimWithProfile.json().error).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/imported participant/) });
    expect(await prisma.researchExperimentUser.findUniqueOrThrow({
      where: { experimentId_participantId: { experimentId: manual.id, participantId: 'P-300' } },
    })).toMatchObject({ accountId: null, profile: 'age=41; panel=B' });

    const claimed = await join(user, manual.id, { externalId: 'P-300' });
    expect(claimed.statusCode, claimed.body).toBe(200);
    const ref = participantRef(manual.id, 'P-300');
    const storedRow = () => prisma.researchExperimentUser.findUniqueOrThrow({
      where: { experimentId_participantId: { experimentId: manual.id, participantId: 'P-300' } },
    });
    // The imported profile survives the claim; the account's contact consent is recorded.
    const asAssigned = {
      profile: 'age=41; panel=B', contactAgain: true, algorithmId: 'recency', source: 'imported', assignmentSource: 'manual', accountId: user.id,
    };
    expect(await storedRow()).toMatchObject(asAssigned);

    // Participant row fields in a submission are refused, never written.
    for (const extra of [{ profile: '' }, { contactAgain: false }, { algorithmId: 'popularity' }, { source: 'open' }, { joinedAt: '' }]) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/research/experiments/${manual.id}/interactions`,
        headers: user.headers,
        payload: { user: { ...ref, ...extra }, interaction: interactionRow(manual.id, 'P-300', { videoId: 'video-1' }) },
      });
      expect(response.statusCode, JSON.stringify(extra)).toBe(400);
      expect(response.json().error, JSON.stringify(extra)).toMatchObject({
        code: 'VALIDATION',
        message: expect.stringMatching(/^user: Unrecognized key/),
      });
    }
    const questionnaire = (body: Record<string, unknown>) => app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${manual.id}/questionnaire-responses`,
      headers: user.headers,
      payload: body,
    });
    const answers = [{ questionId: 'q1', answerText: 'Because.' }];
    const withProfile = await questionnaire({ user: { ...ref, profile: '' }, responses: answers });
    expect(withProfile.statusCode).toBe(400);
    expect(withProfile.json().error.message).toMatch(/^user: Unrecognized key/);
    const topLevel = await questionnaire({ user: ref, contactAgain: false, responses: answers });
    expect(topLevel.statusCode).toBe(400);
    expect(topLevel.json().error.message).toMatch(/Unrecognized key.*contactAgain/);

    // Re-joining never rewrites the imported profile.
    const rejoinWithProfile = await join(user, manual.id, { externalId: 'P-300', profile: 'age=18' });
    expect(rejoinWithProfile.statusCode).toBe(400);
    expect(rejoinWithProfile.json().error).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/imported participant/) });
    expect(await storedRow()).toMatchObject(asAssigned);

    // Accepted submissions leave the row exactly as the assignment wrote it.
    const recorded = await recordInteraction(user, manual.id, 'P-300', { videoId: 'video-1' });
    expect(recorded.statusCode, recorded.body).toBe(200);
    const submitted = await questionnaire({ user: ref, submissionId: 'submission-1', responses: answers });
    expect(submitted.statusCode, submitted.body).toBe(200);
    expect(await storedRow()).toMatchObject(asAssigned);
  });

  it('matches video ids exactly as stored and refuses the youtube: form (video ids)', async () => {
    const YT = 'dQw4w9WgXcQ';
    const { draft: study } = await createExperiment(app, owner, { status: 'published', interactionDepth: 2 }, {
      videos: [
        videoRow('placeholder', YT, { source: 'youtube', sourceId: YT, url: `https://www.youtube.com/watch?v=${YT}` }),
        videoRow('placeholder', 'video-2', { position: 1 }),
      ],
    });
    const user = await createTestUser({ accountType: 'participant' });
    const { participantId } = (await join(user, study.id)).json() as Assignment;
    const prefixed = /without a "youtube:" prefix/;

    for (const overrides of [{ videoId: `youtube:${YT}` }, { eventType: 'impression', recommendedVideoIds: `${YT}|youtube:${YT}` }]) {
      const refused = await recordInteraction(user, study.id, participantId, overrides);
      expect(refused.statusCode, JSON.stringify(overrides)).toBe(400);
      expect(refused.json().error).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(prefixed) });
    }
    for (const payload of [
      { participantId, limit: 5, candidateIds: [YT, `youtube:${YT}`] },
      { participantId, limit: 5, sourceVideoId: `youtube:${YT}` },
    ]) {
      const rank = await app.inject({
        method: 'POST',
        url: `/api/v1/research/experiments/code/${study.code}/rank`,
        headers: user.headers,
        payload,
      });
      expect(rank.statusCode).toBe(400);
      expect(rank.json().error).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(prefixed) });
    }
    expect(await prisma.researchExperimentInteraction.count({ where: { experimentId: study.id } })).toBe(0);
    expect(await prisma.researchExperimentRankingEvent.count({ where: { experimentId: study.id } })).toBe(0);

    const impression = await recordInteraction(user, study.id, participantId, {
      interactionId: 'yt-impression', eventType: 'impression', recommendedVideoIds: ` ${YT} | video-2 ||`,
    });
    expect(impression.statusCode, impression.body).toBe(200);
    const rated = await recordInteraction(user, study.id, participantId, { interactionId: 'yt-rating', videoId: YT });
    expect(rated.statusCode, rated.body).toBe(200);
    const stored = await prisma.researchExperimentInteraction.findMany({ where: { experimentId: study.id }, orderBy: { interactionId: 'asc' } });
    expect(stored.map((row) => [row.interactionId, row.videoId, row.recommendedVideoIds])).toEqual([
      ['yt-impression', '', `${YT}|video-2`],
      ['yt-rating', YT, ''],
    ]);
    const progress = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${study.id}/progress`, headers: user.headers });
    expect(progress.json().progress).toMatchObject({ completedVideoIds: [YT], completedVideoCount: 1, videoPhaseComplete: false });
  });

  it('never binds or rewrites imported rows outside manual mode', async () => {
    const { draft: open } = await createExperiment(app, owner, { status: 'published' }, {
      videos: [videoRow('placeholder', 'video-1')],
      users: [participantUserRow('placeholder', 'IMPORTED-1', { source: 'imported', algorithmId: 'recency' })],
    });
    const user = await createTestUser({ accountType: 'participant' });
    const joined = (await join(user, open.id, { externalId: 'IMPORTED-1' })).json() as Assignment;
    expect(joined.participantId).not.toBe('IMPORTED-1');
    const imported = await prisma.researchExperimentUser.findUniqueOrThrow({
      where: { experimentId_participantId: { experimentId: open.id, participantId: 'IMPORTED-1' } },
    });
    expect(imported).toMatchObject({ accountId: null, algorithmId: 'recency', source: 'imported' });
  });

  it('answers 404 for unpublished, invite-only and synthetic studies without access (no existence oracle)', async () => {
    const hidden = await createExperiment(app, owner);
    const draftResponse = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${hidden.draft.code}`,
      headers: participant.headers,
    });
    expect(draftResponse.statusCode).toBe(404);
    await publishExperiment(app, owner, hidden.draft.id);
    const visible = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${hidden.draft.code}`,
      headers: participant.headers,
    });
    expect(visible.statusCode).toBe(200);

    const unknown = await app.inject({ method: 'GET', url: '/api/v1/research/experiments/code/NO-SUCH-CODE' });
    const { draft: invite } = await createExperiment(app, owner, {
      status: 'published',
      participantMode: 'emailInvites',
      participantEmails: ['someone@example.test'],
    });
    const { draft: synthetic } = await createExperiment(app, owner, { status: 'published', participantMode: 'synthetic' });
    const researcher = await createTestUser({ accountType: 'researcher' });
    for (const code of [invite.code, synthetic.code]) {
      for (const headers of [{}, participant.headers, researcher.headers]) {
        const response = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${code}`, headers });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual(unknown.json());
      }
    }
    for (const id of [invite.id, synthetic.id]) {
      expect((await join(participant, id)).statusCode).toBe(404);
    }
    const rank = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${invite.code}/rank`,
      headers: researcher.headers,
      payload: { participantId: 'x', limit: 1 },
    });
    expect(rank.statusCode).toBe(404);
  });

  it('labels invited participants and uses the invitation identity', async () => {
    const invitee = await createTestUser({ accountType: 'participant', email: 'invitee-source@example.test' });
    const { draft: invite } = await createExperiment(app, owner, {
      status: 'published',
      participantMode: 'emailInvites',
      participantEmails: ['invitee-source@example.test'],
    }, { videos: [videoRow('placeholder', 'video-1')] });
    const sent = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${invite.id}/invitations/send`,
      headers: owner.headers,
      payload: {},
    });
    const token = new URL(sent.json().invitations[0].inviteUrl).hash.slice(1);
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/v1/research/invitations/accept',
      headers: invitee.headers,
      payload: { token },
    });
    expect(accepted.statusCode).toBe(200);
    const assignment = (await join(invitee, invite.id, { externalId: 'PANEL-7' })).json() as Assignment;
    expect(assignment.participantId).toBe(accepted.json().participantId);
    const row = await prisma.researchExperimentUser.findUniqueOrThrow({
      where: { experimentId_participantId: { experimentId: invite.id, participantId: assignment.participantId } },
    });
    expect(row).toMatchObject({ source: 'invited', externalId: 'PANEL-7' });
  });

  it('counts every open-code join once, however many arrive at the same time', async () => {
    const { draft: busy } = await createExperiment(app, owner, { status: 'published', algorithms: ['popularity', 'recency'] });
    const participants = await Promise.all(Array.from({ length: 6 }, () => createTestUser()));
    const responses = await Promise.all([...participants, participants[0]!].map((user) => join(user, busy.id)));
    expect(responses.map((response) => response.statusCode)).toEqual(Array(7).fill(200));
    const experiment = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: busy.id } });
    expect(experiment.participantCount).toBe(6);
    const arms = await prisma.researchExperimentUser.groupBy({ by: ['algorithmId'], where: { experimentId: busy.id }, _count: true });
    expect(arms.map((arm) => arm._count).sort()).toEqual([3, 3]);
  });

  it('keeps the raw imports and audit tables out of joins and PATCH answers', async () => {
    const { draft: raw } = await createExperiment(app, owner, { status: 'published', videoIds: 'abcdefghijk\n'.repeat(10) });
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/research/experiments/${raw.id}`,
      headers: owner.headers,
      payload: { shareData: false },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().experiment).not.toHaveProperty('videoIds');
    expect(patched.json().experiment).not.toHaveProperty('interactions');
    expect(patched.json().experiment).toMatchObject({ id: raw.id, syncVersion: 2, participantLanguage: 'en' });
    // A later save without the raw fields keeps them.
    const saved = await putExperiment(app, owner, { ...raw, syncVersion: 2, videoIds: undefined, name: 'Renamed' } as ExperimentDraft, experimentDatabase(raw));
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: raw.id } })).videoIds).toBe('abcdefghijk\n'.repeat(10));
  });
});

describe('shared datasets (C15)', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let viewer: TestUser;
  let draft: ExperimentDraft;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    owner = await createTestUser({ accountType: 'researcher' });
    viewer = await createTestUser({ accountType: 'researcher' });
    ({ draft } = await createExperiment(app, owner, { status: 'published', shareData: true, endFormEnabled: true }, {
      videos: [videoRow('placeholder', 'video-1', { metadataJson: '{"k":"provider-secret"}' }), videoRow('placeholder', 'video-2', { position: 1 })],
    }));
    await prisma.researchExperiment.update({
      where: { id: draft.id },
      data: { customPreFilterName: 'pre', customPreFilterCode: PYTHON_SOURCE },
    });
    for (let index = 0; index < 3; index += 1) {
      const user = await createTestUser({ accountType: 'participant' });
      const joined = await app.inject({
        method: 'POST',
        url: `/api/v1/research/experiments/${draft.id}/assignment`,
        headers: user.headers,
        payload: { externalId: `PROLIFIC-SECRET-${index}`, profile: 'private profile' },
      });
      const participantId = joined.json().participantId as string;
      for (const videoId of ['video-1', 'video-2']) {
        await app.inject({
          method: 'POST',
          url: `/api/v1/research/experiments/${draft.id}/interactions`,
          headers: user.headers,
          payload: {
            user: participantRef(draft.id, participantId),
            interaction: interactionRow(draft.id, participantId, { videoId, textFeedback: 'private words', metadata: '{"secret":1}' }),
          },
        });
      }
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('requires a researcher account and lists datasets without study codes', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/research/shared-datasets' })).statusCode).toBe(401);
    const participant = await createTestUser({ accountType: 'participant' });
    expect((await app.inject({ method: 'GET', url: '/api/v1/research/shared-datasets', headers: participant.headers })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/database` })).statusCode).toBe(401);

    const list = await app.inject({ method: 'GET', url: '/api/v1/research/shared-datasets', headers: viewer.headers });
    expect(list.statusCode).toBe(200);
    const listed = (list.json() as { items: Array<Record<string, unknown>> }).items.find((item) => item.id === draft.id);
    expect(listed).toMatchObject({ id: draft.id, interactionCount: 6, userCount: 3 });
    expect(listed).not.toHaveProperty('code');
    expect(list.body).not.toContain(draft.code);
  });

  it('serves an anonymized summary and pages with stable pseudonyms', async () => {
    const summary = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/database`, headers: viewer.headers });
    expect(summary.statusCode).toBe(200);
    const body = summary.json();
    expect(body.experiment).not.toHaveProperty('researcherId');
    expect(body.database.experiment).not.toHaveProperty('researcherId');
    expect(Object.keys(body.database).sort()).toEqual(['algorithms', 'experiment', 'feedbackQuestions', 'videos']);
    expect(body.counts).toEqual({ videos: 2, users: 3, interactions: 6, questionnaireResponses: 0 });
    // The study code is a participant credential: blank in both experiment objects (REVIEW-1 M2).
    expect(body.experiment.code).toBe('');
    expect(body.database.experiment.code).toBe('');
    expect(summary.body).not.toContain(draft.code);
    expect(summary.body).not.toContain(PYTHON_SOURCE);
    expect(summary.body).not.toContain('provider-secret');

    const users = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/tables/users`, headers: viewer.headers });
    const userRows = users.json().items as Array<Record<string, unknown>>;
    expect(userRows).toHaveLength(3);
    for (const row of userRows) {
      expect(row.userId).toMatch(/^participant-[0-9a-f]{16}$/);
      expect(row).toMatchObject({ profile: '', joinedAt: '', contactAgain: false });
      expect(row).not.toHaveProperty('externalId');
    }
    expect(users.body).not.toContain('PROLIFIC-SECRET');

    const pageOne = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/tables/interactions?limit=4`, headers: viewer.headers });
    const first = pageOne.json() as { items: Array<Record<string, string>>; nextCursor: string; total: number };
    expect(first.total).toBe(6);
    const pageTwo = await app.inject({
      method: 'GET',
      url: `/api/v1/research/shared-datasets/${draft.id}/tables/interactions?limit=4&cursor=${encodeURIComponent(first.nextCursor)}`,
      headers: viewer.headers,
    });
    const interactions = [...first.items, ...(pageTwo.json().items as Array<Record<string, string>>)];
    expect(interactions).toHaveLength(6);
    const pseudonyms = new Set(userRows.map((row) => row.userId));
    for (const row of interactions) {
      expect(pseudonyms.has(row.userId)).toBe(true);
      expect(row.interactionId).toMatch(/^interaction-/);
      expect(row).toMatchObject({ textFeedback: '', metadata: '' });
    }
    const rawIds = (await prisma.researchExperimentUser.findMany({ where: { experimentId: draft.id } })).map((row) => row.participantId);
    for (const id of rawIds) expect(pageOne.body + pageTwo.body).not.toContain(id);
    // Cursors are sealed: the raw keys they carry (participant and interaction
    // ids) cannot be read out of them, and a forged cursor is refused.
    const rawInteractionIds = (await prisma.researchExperimentInteraction.findMany({ where: { experimentId: draft.id } }))
      .map((row) => row.interactionId);
    const userPage = (await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/tables/users?limit=1`, headers: viewer.headers })).json();
    for (const cursor of [first.nextCursor, userPage.nextCursor as string]) {
      const opened = Buffer.from(cursor, 'base64url').toString('latin1');
      for (const id of [...rawIds, ...rawInteractionIds]) expect(opened).not.toContain(id);
    }
    // A readable keyset cursor for the right view is refused too.
    const forged = Buffer.from(JSON.stringify({ t: 'interactions', k: [rawInteractionIds[0]] })).toString('base64url');
    const tampered = `${first.nextCursor.slice(0, -2)}${first.nextCursor.endsWith('AA') ? 'BB' : 'AA'}`;
    for (const cursor of [forged, tampered]) {
      const refused = await app.inject({
        method: 'GET',
        url: `/api/v1/research/shared-datasets/${draft.id}/tables/interactions?limit=4&cursor=${encodeURIComponent(cursor)}`,
        headers: viewer.headers,
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error.message).toBe('Invalid cursor');
    }

    // Audit tables are never shared.
    const llm = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/tables/rankingEvents`, headers: viewer.headers });
    expect(llm.statusCode).toBe(400);
  });

  it('filters shared interactions by source, pages and exports alike (C15)', async () => {
    const url = (query: string) => `/api/v1/research/shared-datasets/${draft.id}/tables/interactions?${query}`;
    const first = await app.inject({ method: 'GET', url: url('source=runtime&limit=4'), headers: viewer.headers });
    expect(first.statusCode).toBe(200);
    const page = first.json() as { items: Array<Record<string, string>>; nextCursor: string; total: number };
    expect(page.total).toBe(6);
    expect(page.items).toHaveLength(4);
    const rest = await app.inject({ method: 'GET', url: url(`source=runtime&limit=4&cursor=${encodeURIComponent(page.nextCursor)}`), headers: viewer.headers });
    const rows = [...page.items, ...(rest.json().items as Array<Record<string, string>>)];
    expect(rows).toHaveLength(6);
    expect(new Set(rows.map((row) => row.interactionId)).size).toBe(6);
    expect(rows.every((row) => row.source === 'runtime' && /^interaction-/.test(row.interactionId))).toBe(true);
    expect((await app.inject({ method: 'GET', url: url('source=imported'), headers: viewer.headers })).json())
      .toEqual({ items: [], nextCursor: null, total: 0 });
    expect((await app.inject({ method: 'GET', url: url('source=everything'), headers: viewer.headers })).statusCode).toBe(400);
    const users = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/tables/users?source=runtime`, headers: viewer.headers });
    expect(users.statusCode).toBe(400);

    const csv = await app.inject({
      method: 'GET',
      url: `/api/v1/research/shared-datasets/${draft.id}/export?format=csv&table=interactions&source=runtime`,
      headers: viewer.headers,
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-disposition']).toMatch(/filename="shared-.*-interactions-runtime-\d{8}T\d{6}Z\.csv"/);
    expect(csv.body.replace(/^\uFEFF/, '').trim().split('\r\n')).toHaveLength(7);
  });

  it('exports anonymized tables as CSV', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/research/shared-datasets/${draft.id}/export?format=csv&table=users`,
      headers: viewer.headers,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toMatch(/attachment; filename="shared-.*-users-\d{8}T\d{6}Z\.csv"/);
    const lines = response.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('experimentId,userId,source,profile,contactAgain,algorithmId,assignmentSource,joinedAt,consentedAt,consentTextHash,skippedVideoCount');
    expect(lines).toHaveLength(4);
    expect(response.body).not.toContain('PROLIFIC-SECRET');
  });
});
