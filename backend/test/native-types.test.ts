import type { FastifyInstance } from 'fastify';
import {
  AccountType,
  AlgorithmAssignmentMode,
  CustomAlgorithmMode,
  EnvironmentStatus,
  ExperimentPurpose,
  ExperimentStatus,
  InvitationDeliveryStatus,
  ParticipantMode,
  RankingEventSource,
  RankingOutcome,
  RankingReason,
  SyntheticLlmCallPhase,
  SyntheticLlmCallResultStatus,
  SyntheticLlmCallStatus,
  SyntheticLlmCallType,
  SyntheticRunStatus,
  TrainingVideoSelection,
  VideoReactionType,
  VideoVisibility,
} from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ENVIRONMENT_STATUSES } from '../src/modules/research/environment-requirements.js';
import { INVITATION_STATUSES } from '../src/modules/research/invitations.js';
import { CUSTOM_ALGORITHM_MODES } from '../src/modules/research/project-files.js';
import {
  RANKING_EVENT_SOURCES,
  RANKING_FALLBACK_REASONS,
  RANKING_OUTCOMES,
  rankingReasonColumn,
  rankingReasonWire,
} from '../src/modules/research/ranking-events.js';
import {
  ExperimentDraftSchema,
  ExperimentQuestionSchema,
  SyntheticLlmCallRowSchema,
  SyntheticPersonaSchema,
} from '../src/modules/research/schemas.js';
import { PERSONA_KEY_ORDER, QUESTION_KEY_ORDER } from '../src/modules/research/serializers.js';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import { experimentDatabase, experimentDraft, putExperiment, videoRow } from './helpers/research.js';

// Native enums, jsonb and text[] columns (migration native_types) must not
// change what the API accepts or emits.

const values = (enumObject: Record<string, string>) => Object.values(enumObject);
const zodEnum = (schema: z.ZodTypeAny): string[] => {
  let current = schema;
  while (current instanceof z.ZodDefault || current instanceof z.ZodOptional) current = current._def.innerType as z.ZodTypeAny;
  if (current instanceof z.ZodArray) current = current.element as z.ZodTypeAny;
  if (!(current instanceof z.ZodEnum)) throw new Error('expected an enum schema');
  return [...(current.options as string[])];
};
const draftShape = (ExperimentDraftSchema as unknown as { innerType(): z.ZodObject<z.ZodRawShape> }).innerType().shape;
const callShape = SyntheticLlmCallRowSchema.shape;

describe('database enums mirror the API value sets', () => {
  it('holds exactly the values the API accepts and emits', () => {
    expect(values(AccountType)).toEqual(['researcher', 'participant']);
    expect(values(VideoVisibility)).toEqual(['public', 'unlisted', 'private']);
    expect(values(VideoReactionType)).toEqual(['like', 'dislike']);
    expect(values(ExperimentStatus)).toEqual(zodEnum(draftShape.status!));
    expect(values(ExperimentPurpose)).toEqual(zodEnum(draftShape.experimentPurpose!));
    expect(values(TrainingVideoSelection)).toEqual(zodEnum(draftShape.trainingVideoSelection!));
    expect(values(ParticipantMode)).toEqual(zodEnum(draftShape.participantMode!));
    expect(values(SyntheticRunStatus)).toEqual(zodEnum(draftShape.syntheticRunStatus!));
    expect(values(AlgorithmAssignmentMode)).toEqual(zodEnum(draftShape.algorithmAssignmentMode!));
    expect(values(CustomAlgorithmMode)).toEqual([...CUSTOM_ALGORITHM_MODES]);
    expect(values(SyntheticLlmCallType)).toEqual(zodEnum(callShape.callType));
    expect(values(SyntheticLlmCallPhase)).toEqual(zodEnum(callShape.phase));
    expect(values(SyntheticLlmCallStatus)).toEqual(zodEnum(callShape.status));
    expect(values(SyntheticLlmCallResultStatus)).toEqual(zodEnum(callShape.resultStatus));
    expect(values(RankingOutcome)).toEqual([...RANKING_OUTCOMES]);
    expect(values(RankingEventSource)).toEqual([...RANKING_EVENT_SOURCES]);
    expect(values(EnvironmentStatus)).toEqual([...ENVIRONMENT_STATUSES]);
    // `none` / `legacy` are the members stored (and served) as "".
    expect(values(RankingReason).map((reason) => rankingReasonWire(reason as RankingReason))).toEqual([...RANKING_FALLBACK_REASONS]);
    expect(RANKING_FALLBACK_REASONS.map(rankingReasonColumn)).toEqual(values(RankingReason));
    expect(values(InvitationDeliveryStatus)).toEqual(['legacy', 'queued', 'not_configured', 'sent', 'failed']);
    for (const status of values(InvitationDeliveryStatus).filter((status) => status !== 'legacy')) {
      expect(INVITATION_STATUSES).toContain(status);
    }
  });

  it('re-emits jsonb draft objects in their schema key order', () => {
    expect([...PERSONA_KEY_ORDER]).toEqual(Object.keys(SyntheticPersonaSchema.shape));
    expect([...QUESTION_KEY_ORDER]).toEqual(Object.keys(ExperimentQuestionSchema.shape));
  });
});

describe('research payloads over jsonb columns', () => {
  let app: FastifyInstance;
  let owner: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  const ownerDatabase = (id: string) =>
    app.inject({ method: 'GET', url: `/api/v1/research/experiments/${id}/database`, headers: owner.headers });

  const llmCall = (experimentId: string, callId: string, parsedAnswer: string) => ({
    experimentId,
    callId,
    participantId: 'synthetic-p1-run-1',
    personaId: 'p1',
    personaName: 'Sam',
    personaRun: 1,
    callType: 'video_feedback',
    phase: 'training',
    sequence: 1,
    videoId: 'video-1',
    recommendationSetId: '',
    model: 'test/model',
    systemPrompt: 'system',
    userPrompt: 'user',
    rawAnswer: '{"rating": 4}',
    parsedAnswer,
    status: parsedAnswer ? 'completed' : 'failed',
    error: '',
    latencyMs: 12,
    resultStatus: 'persisted',
    createdAt: '2025-01-01T00:00:00.000Z',
  });

  const rankingEvent = (experimentId: string, id: string, reason: string, warnings: string) => ({
    id,
    experimentId,
    participantId: 'p1',
    algorithmId: 'popularity',
    outcome: reason ? 'fallback' : 'python',
    reason,
    warnings,
    candidateCount: 3,
    returnedCount: 3,
    latencyMs: 4,
    source: 'participant',
    createdAt: '2025-01-01T00:00:00.000Z',
  });

  it('serves personas, questions and imported JSON text byte-for-byte as before', async () => {
    const personas = [
      { id: 'p1', name: 'Sam', description: 'Likes science', runCount: 2 },
      { id: 'p2', name: 'Alexandra', description: 'Documentaries', runCount: 1 },
    ];
    const questions = [{ id: 'q1', text: 'Relevant?', type: 'likert' }];
    const draft = experimentDraft({
      participantMode: 'synthetic',
      syntheticPersonas: personas,
      participantEmails: ['a@example.test'],
      endFormEnabled: true,
      questions,
      preFilterMethods: ['exclude-seen'],
    });
    const database = {
      ...experimentDatabase(draft, {
        videos: [
          videoRow(draft.id, 'video-1', { metadataJson: '' }),
          videoRow(draft.id, 'video-2', { position: 1, metadataJson: '{"provider":"youtube-oembed","youtubeId":"abc"}' }),
        ],
      }),
      syntheticLlmCalls: [llmCall(draft.id, 'call-1', '{"rating":4}'), llmCall(draft.id, 'call-2', '')],
      rankingEvents: [
        rankingEvent(draft.id, 'rank-1', '', '["slow stage"]'),
        rankingEvent(draft.id, 'rank-2', 'unavailable', 'not json'),
      ],
    };
    const saved = await putExperiment(app, owner, draft, database as ReturnType<typeof experimentDatabase>);
    expect(saved.statusCode, saved.body).toBe(200);

    const response = await ownerDatabase(draft.id);
    expect(response.statusCode).toBe(200);
    // Byte-level: the draft objects keep their written key order.
    expect(response.body).toContain(`"syntheticPersonas":${JSON.stringify(personas)}`);
    expect(response.body).toContain(`"questions":${JSON.stringify(questions)}`);
    expect(response.body).toContain('"participantEmails":["a@example.test"]');

    const body = response.json();
    expect(body.database.experiment.preFilterMethods).toEqual(['exclude-seen']);
    expect(body.database.videos.map((video: { metadataJson: string }) => video.metadataJson)).toEqual([
      '',
      '{"provider":"youtube-oembed","youtubeId":"abc"}',
    ]);
    expect(Object.fromEntries(body.database.syntheticLlmCalls.map((call: { callId: string; parsedAnswer: string }) => [call.callId, call.parsedAnswer])))
      .toEqual({ 'call-1': '{"rating":4}', 'call-2': '' });
    expect(body.database.rankingEvents.map((event: { id: string; reason: string; warnings: string }) => [event.id, event.reason, event.warnings]).sort())
      .toEqual([['rank-1', '', '["slow stage"]'], ['rank-2', 'unavailable', '[]']]);

    const { prisma } = await import('../src/lib/prisma.js');
    const stored = await prisma.researchExperimentVideo.findMany({ where: { experimentId: draft.id }, orderBy: { position: 'asc' } });
    expect(stored.map((video) => video.metadataJson)).toEqual([null, { provider: 'youtube-oembed', youtubeId: 'abc' }]);
    const events = await prisma.researchExperimentRankingEvent.findMany({ where: { experimentId: draft.id }, orderBy: { id: 'asc' } });
    expect(events.map((event) => [event.reason, event.warnings])).toEqual([['none', ['slow stage']], ['unavailable', []]]);
  });

  it('rejects JSON columns that are neither empty nor JSON', async () => {
    const draft = experimentDraft();
    const badMetadata = await putExperiment(app, owner, draft, experimentDatabase(draft, {
      videos: [videoRow(draft.id, 'video-1', { metadataJson: 'provider=youtube' })],
    }));
    expect(badMetadata.statusCode).toBe(400);
    expect(badMetadata.json().error.code).toBe('VALIDATION');

    const nulAnswer = await putExperiment(app, owner, draft, {
      ...experimentDatabase(draft),
      syntheticLlmCalls: [llmCall(draft.id, 'call-nul', '{"text":"a\\u0000b"}')],
    } as ReturnType<typeof experimentDatabase>);
    expect(nulAnswer.statusCode).toBe(400);
    expect(nulAnswer.json().error.message).toMatch(/NUL/);
  });

  it('stores normalized video tags as a text array', async () => {
    const { prisma } = await import('../src/lib/prisma.js');
    const { id } = await createTestVideo({ ownerId: owner.id });
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${id}`,
      headers: owner.headers,
      payload: { tags: ' Jazz, blues ,JAZZ,, ' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().video.tags).toEqual(['jazz', 'blues']);
    expect((await prisma.video.findUniqueOrThrow({ where: { id } })).tags).toEqual(['jazz', 'blues']);
    const cleared = await app.inject({ method: 'PATCH', url: `/api/v1/videos/${id}`, headers: owner.headers, payload: { tags: '' } });
    expect(cleared.json().video.tags).toEqual([]);
  });
});
