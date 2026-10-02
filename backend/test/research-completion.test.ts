import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, experimentDatabase, interactionRow, participantRef, putExperiment, videoRow, type ExperimentDraft } from './helpers/research.js';

// The completion rule (API-CONTRACT.md "Completion", contract C12): a study
// video counts as completed once its required step was recorded — the
// configured per-video feedback, or the watch requirement — never because the
// participant merely opened or left it. Progress, the interactions
// acknowledgement and the ranking candidates all use it.

type Progress = {
  completedVideoIds: string[];
  completedVideoCount: number;
  videoPhaseComplete: boolean;
  questionnaireSubmitted: boolean;
  completed: boolean;
};

describe('study video completion rule', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let guards: typeof import('../src/modules/research/rank-guard.js');
  let completion: typeof import('../src/modules/research/completion.js');
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    guards = await import('../src/modules/research/rank-guard.js');
    completion = await import('../src/modules/research/completion.js');
    ({ prisma } = await import('../src/lib/prisma.js'));
  });

  beforeEach(() => {
    guards.resetParticipantRankingGuards();
    // No recommender in these tests: ranking falls back to the dataset order of the candidates.
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed');
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await app.close();
  });

  async function study(overrides: Record<string, unknown>, videos = [
    videoRow('placeholder', 'video-1'),
    videoRow('placeholder', 'video-2', { position: 1 }),
  ]): Promise<ExperimentDraft> {
    const { draft } = await createExperiment(app, owner, { status: 'published', interactionDepth: 1, ...overrides }, { videos });
    return draft;
  }

  async function joined(experimentId: string) {
    const user = await createTestUser({ accountType: 'participant' });
    const response = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${experimentId}/assignment`, headers: user.headers, payload: {} });
    expect(response.statusCode, response.body).toBe(200);
    return { user, participantId: response.json().participantId as string };
  }

  async function record(user: TestUser, experimentId: string, participantId: string, overrides: Record<string, unknown>) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${experimentId}/interactions`,
      headers: user.headers,
      payload: { user: participantRef(experimentId, participantId), interaction: interactionRow(experimentId, participantId, overrides) },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as { completedVideoCount: number; videoPhaseComplete: boolean };
  }

  async function progress(user: TestUser, experimentId: string): Promise<Progress> {
    const response = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${experimentId}/progress`, headers: user.headers });
    expect(response.statusCode, response.body).toBe(200);
    return response.json().progress as Progress;
  }

  async function rankedIds(user: TestUser, draft: ExperimentDraft, participantId: string): Promise<string[]> {
    guards.resetParticipantRankingGuards();
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/code/${draft.code}/rank`,
      headers: user.headers,
      payload: { participantId, limit: 10 },
    });
    expect(response.statusCode, response.body).toBe(200);
    return (response.json().items as Array<{ videoId: string }>).map((item) => item.videoId);
  }

  const watch = (videoId: string, watchTimeMs: string, metadata = '') =>
    ({ videoId, eventType: 'watch_time', rating: '', watchTimeMs, metadata });

  it('needs the required rating: a watch_time alone completes nothing, the rating does', async () => {
    const draft = await study({ feedbackTypes: ['rating'] });
    const { user, participantId } = await joined(draft.id);

    const watched = await record(user, draft.id, participantId, watch('video-1', '60000'));
    expect(watched).toMatchObject({ completedVideoCount: 0, videoPhaseComplete: false });
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoIds: [], completedVideoCount: 0, completed: false });
    // Still a candidate: the participant has not given the required rating.
    expect(await rankedIds(user, draft, participantId)).toEqual(['video-1', 'video-2']);

    const rated = await record(user, draft.id, participantId, { videoId: 'video-1', eventType: 'rating', rating: '4' });
    expect(rated).toMatchObject({ completedVideoCount: 1, videoPhaseComplete: true });
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoIds: ['video-1'], completedVideoCount: 1, videoPhaseComplete: true, completed: true });
    expect(await rankedIds(user, draft, participantId)).toEqual(['video-2']);
  });

  it('refuses ratings outside 1–5 and other event types for a required rating', async () => {
    const draft = await study({ feedbackTypes: ['rating'] });
    const { user, participantId } = await joined(draft.id);
    for (const overrides of [
      { eventType: 'rating', rating: '0' },
      { eventType: 'rating', rating: '6' },
      { eventType: 'rating', rating: 'x' },
      { eventType: 'rating', rating: '' },
      { eventType: 'click', rating: '5' },
      { eventType: 'impression', rating: '5' },
      { eventType: 'video_unavailable', rating: '5' },
    ]) {
      expect((await record(user, draft.id, participantId, { videoId: 'video-1', ...overrides })).completedVideoCount, JSON.stringify(overrides)).toBe(0);
    }
  });

  it('with no feedback configured, completes on the watch requirement (1.5 s) only', async () => {
    const draft = await study({ feedbackTypes: [] });
    const { user, participantId } = await joined(draft.id);
    expect((await record(user, draft.id, participantId, { videoId: 'video-1', eventType: 'rating', rating: '5' })).completedVideoCount).toBe(0);
    expect((await record(user, draft.id, participantId, watch('video-1', '1499'))).completedVideoCount).toBe(0);
    expect((await record(user, draft.id, participantId, watch('video-1', '1500'))).completedVideoCount).toBe(1);
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoIds: ['video-1'] });
  });

  it('caps the watch requirement by the dataset duration, else by the duration the player reported', async () => {
    const draft = await study({ feedbackTypes: ['implicit'], warmupMinWatchSeconds: 5 }, [
      videoRow('placeholder', 'short-clip', { durationSeconds: 1 }),
      videoRow('placeholder', 'unknown-length', { durationSeconds: 0, position: 1 }),
      videoRow('placeholder', 'long-clip', { durationSeconds: 600, position: 2 }),
    ]);
    const { user, participantId } = await joined(draft.id);
    // 1 s video: max(250, max(900, 0)) = 900 ms suffices.
    expect((await record(user, draft.id, participantId, watch('short-clip', '899'))).completedVideoCount).toBe(0);
    expect((await record(user, draft.id, participantId, watch('short-clip', '900'))).completedVideoCount).toBe(1);
    // No dataset duration: the player-reported duration in the metadata caps it (1.2 s → 1 080 ms).
    const reported = JSON.stringify({ format: 'long', mediaDurationMs: 1200, feedbackType: 'implicit' });
    expect((await record(user, draft.id, participantId, watch('unknown-length', '1000', reported))).completedVideoCount).toBe(1);
    expect((await record(user, draft.id, participantId, watch('unknown-length', '1100', reported))).completedVideoCount).toBe(2);
    // The dataset duration wins over a reported one.
    expect((await record(user, draft.id, participantId, watch('long-clip', '1000', JSON.stringify({ mediaDurationMs: 1000 })))).completedVideoCount).toBe(2);
    expect((await record(user, draft.id, participantId, watch('long-clip', '1500'))).completedVideoCount).toBe(3);
  });

  it('never fails on garbage watch times or metadata', async () => {
    const draft = await study({ feedbackTypes: ['implicit'] });
    const { user, participantId } = await joined(draft.id);
    for (const [watchTimeMs, metadata] of [
      ['abc', ''],
      ['1e9', '{"mediaDurationMs": "x"}'],
      ['-5000', 'not json at all'],
      ['99999999999999999999999', '{"mediaDurationMs": -3}'],
      ['1500.5.5', '{"mediaDurationMs": 1e3}'],
      ['NaN', '"mediaDurationMs":'],
      [' 12 ', '{"mediaDurationMs": 00}'],
    ]) {
      expect((await record(user, draft.id, participantId, watch('video-1', watchTimeMs!, metadata))).completedVideoCount).toBe(0);
    }
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoCount: 0 });
    // A padded decimal still parses.
    expect((await record(user, draft.id, participantId, watch('video-1', ' 1500.25 '))).completedVideoCount).toBe(1);
  });

  it('requires every configured type, each met by its own event kind', async () => {
    const draft = await study({ feedbackTypes: ['likeDislike', 'text', 'clicks', 'implicit'] });
    const { user, participantId } = await joined(draft.id);
    const done = async (overrides: Record<string, unknown>) =>
      (await record(user, draft.id, participantId, { videoId: 'video-1', rating: '', ...overrides })).completedVideoCount;
    expect(await done({ eventType: 'like_dislike', liked: 'maybe' })).toBe(0);
    expect(await done({ eventType: 'like_dislike', liked: 'false' })).toBe(0);
    expect(await done({ eventType: 'text_feedback', textFeedback: '   ' })).toBe(0);
    expect(await done({ eventType: 'text_feedback', textFeedback: 'Interesting' })).toBe(0);
    expect(await done({ eventType: 'click' })).toBe(0);
    // The last missing step (implicit) completes the video.
    expect(await done({ eventType: 'watch_time', watchTimeMs: '2000' })).toBe(1);
  });

  it('asks warm-up videos for the warm-up watch time on top of the feedback', async () => {
    const draft = await study({
      feedbackTypes: ['rating'],
      warmupVideoIds: 'warmup-1\nhttps://videos.test/warmup-2.mp4',
      warmupMinWatchSeconds: 10,
      interactionDepth: 3,
    }, [
      videoRow('placeholder', 'warmup-1'),
      videoRow('placeholder', 'warmup-2', { position: 1 }),
      videoRow('placeholder', 'video-3', { position: 2 }),
    ]);
    const { user, participantId } = await joined(draft.id);
    await record(user, draft.id, participantId, { videoId: 'warmup-1', eventType: 'rating', rating: '3' });
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoCount: 0 });
    expect((await record(user, draft.id, participantId, watch('warmup-1', '9999'))).completedVideoCount).toBe(0);
    expect((await record(user, draft.id, participantId, watch('warmup-1', '10000'))).completedVideoCount).toBe(1);
    // Named by its direct URL: the same rule.
    await record(user, draft.id, participantId, watch('warmup-2', '10000'));
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoIds: ['warmup-1'] });
    await record(user, draft.id, participantId, { videoId: 'warmup-2', eventType: 'rating', rating: '5' });
    // A regular video needs the rating only.
    await record(user, draft.id, participantId, { videoId: 'video-3', eventType: 'rating', rating: '2' });
    expect(await progress(user, draft.id)).toMatchObject({
      completedVideoIds: ['warmup-1', 'warmup-2', 'video-3'],
      videoPhaseComplete: true,
    });
  });

  it('locks the completion inputs once the study started: no retroactive (un)completion (C14)', async () => {
    const videos = [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 })];
    const { draft } = await createExperiment(app, owner, {
      status: 'published', feedbackTypes: ['rating'], warmupVideoIds: 'video-1', warmupMinWatchSeconds: 60, interactionDepth: 2,
    }, { videos });
    const { user, participantId } = await joined(draft.id);
    await record(user, draft.id, participantId, { videoId: 'video-2', eventType: 'rating', rating: '4' });
    await record(user, draft.id, participantId, { videoId: 'video-1', eventType: 'rating', rating: '4' });
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoIds: ['video-2'] });

    // Every completion input is locked: editing one would complete or
    // un-complete videos participants already watched.
    for (const change of [
      { warmupVideoIds: '' },
      { warmupMinWatchSeconds: 5 },
      { feedbackTypes: ['rating', 'text'] },
      { interactionDepth: 1 },
      { endFormEnabled: true, questions: [{ id: 'q1', text: 'Why?', type: 'text' }] },
    ]) {
      const edited = { ...draft, ...change };
      const refused = await putExperiment(app, owner, edited, experimentDatabase(edited, { videos }));
      expect(refused.statusCode, JSON.stringify(change)).toBe(409);
      expect(refused.json().error.code).toBe('EXPERIMENT_LOCKED');
    }
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoIds: ['video-2'] });

    // Whitespace in the warm-up list and the texts stay editable.
    const edited = { ...draft, name: 'Renamed study', warmupVideoIds: '  video-1  \n' };
    const saved = await putExperiment(app, owner, edited, experimentDatabase(edited, { videos }));
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoIds: ['video-2'] });
  });

  it('uses the larger of the warm-up watch time and the implicit requirement on a warm-up video', async () => {
    const draft = await study({ feedbackTypes: ['implicit'], warmupVideoIds: 'video-1', warmupMinWatchSeconds: 1 });
    const { user, participantId } = await joined(draft.id);
    // 1 s of warm-up watch time is below the 1.5 s the `implicit` step asks.
    expect((await record(user, draft.id, participantId, watch('video-1', '1200'))).completedVideoCount).toBe(0);
    expect((await record(user, draft.id, participantId, watch('video-1', '1500'))).completedVideoCount).toBe(1);
    expect(completion.warmupWatchRequirementMs(1, ['implicit'])).toBe(1_500);
    expect(completion.warmupWatchRequirementMs(10, ['implicit'])).toBe(10_000);
    expect(completion.warmupWatchRequirementMs(1, ['rating'])).toBe(1_000);
  });

  it('does not treat warm-up ids of a training study as warm-up videos', async () => {
    const draft = await study({ experimentPurpose: 'training', algorithms: ['data-collection'], feedbackTypes: ['rating'], warmupVideoIds: 'video-1', warmupMinWatchSeconds: 60 });
    const { user, participantId } = await joined(draft.id);
    expect((await record(user, draft.id, participantId, { videoId: 'video-1', eventType: 'rating', rating: '1' })).completedVideoCount).toBe(1);
  });

  it('orders completions by the time the last required step was met and ignores researcher imports', async () => {
    const draft = await study({ feedbackTypes: ['rating', 'implicit'], interactionDepth: 2 });
    const { user, participantId } = await joined(draft.id);
    await record(user, draft.id, participantId, { videoId: 'video-1', eventType: 'rating', rating: '4' });
    await record(user, draft.id, participantId, { videoId: 'video-2', eventType: 'rating', rating: '4' });
    await record(user, draft.id, participantId, watch('video-2', '3000'));
    await record(user, draft.id, participantId, watch('video-1', '3000'));
    expect(await progress(user, draft.id)).toMatchObject({ completedVideoIds: ['video-2', 'video-1'], videoPhaseComplete: true });

    // Imported history (even under the participant's id) never counts.
    const other = await study({ feedbackTypes: ['rating'] });
    const { user: second, participantId: secondId } = await joined(other.id);
    await prisma.researchExperimentInteraction.create({
      data: {
        experimentId: other.id, interactionId: 'imported-rating', participantId: secondId, videoId: 'video-1', eventType: 'rating',
        rating: '5', liked: '', watchTimeMs: '', algorithmId: '', rank: '', recommendationSetId: '', recommendedVideoIds: '',
        recommendationLatencyMs: '', textFeedback: '', createdAt: new Date().toISOString(), source: 'imported', metadata: '',
      },
    });
    expect(await progress(second, other.id)).toMatchObject({ completedVideoCount: 0 });
  });

  it('computes the same effective threshold as the frontend formula', () => {
    expect(completion.watchThresholdForDuration(30_000, 20_000)).toBe(19_000);
    expect(completion.watchThresholdForDuration(5_000, 60_000)).toBe(5_000);
    expect(completion.watchThresholdForDuration(2_000, 1_000)).toBe(900);
    expect(completion.watchThresholdForDuration(2_000, 100)).toBe(250);
    expect(completion.watchThresholdForDuration(30_000, 0)).toBe(30_000);
    expect(completion.requiredSteps([], false)).toEqual(['implicit']);
    expect(completion.requiredSteps(['rating'], false)).toEqual(['rating']);
    expect(completion.requiredSteps(['rating'], true)).toEqual(['rating', 'implicit']);
    expect(completion.requiredSteps(['implicit', 'rating'], true)).toEqual(['implicit', 'rating']);
  });
});
