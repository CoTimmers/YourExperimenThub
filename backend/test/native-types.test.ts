import type { FastifyInstance } from 'fastify';
import {
  AccountType,
  AlgorithmAssignmentMode,
  CustomAlgorithmMode,
  DatasetMode,
  EnvironmentStatus,
  ExperimentPurpose,
  ExperimentStatus,
  InvitationDeliveryStatus,
  ParticipantLanguage,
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
  VideoFormat,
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

// Native enums, jsonb and text[] columns hold exactly what the API accepts and
// emits, and the hand-written schema objects of the init migration (section 3:
// CHECK constraints, pg_trgm, the tag-text function, storage parameters) exist
// and hold. Prisma does not model those and `db:check` ignores them.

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
    expect(values(DatasetMode)).toEqual(zodEnum(draftShape.datasetMode!));
    expect(values(VideoFormat)).toEqual(zodEnum(draftShape.videoFormat!));
    expect(values(ParticipantMode)).toEqual(zodEnum(draftShape.participantMode!));
    expect(values(ParticipantLanguage)).toEqual(zodEnum(draftShape.participantLanguage!));
    // Run state is server-owned (never part of a save); the frontend contract mirrors the enum.
    expect(values(SyntheticRunStatus)).toEqual(['idle', 'queued', 'running', 'completed', 'failed']);
    expect(values(AlgorithmAssignmentMode)).toEqual(zodEnum(draftShape.algorithmAssignmentMode!));
    expect(values(CustomAlgorithmMode)).toEqual([...CUSTOM_ALGORITHM_MODES]);
    expect(values(SyntheticLlmCallType)).toEqual(zodEnum(callShape.callType));
    expect(values(SyntheticLlmCallPhase)).toEqual(zodEnum(callShape.phase));
    expect(values(SyntheticLlmCallStatus)).toEqual(zodEnum(callShape.status));
    expect(values(SyntheticLlmCallResultStatus)).toEqual(zodEnum(callShape.resultStatus));
    expect(values(RankingOutcome)).toEqual([...RANKING_OUTCOMES]);
    expect(values(RankingEventSource)).toEqual([...RANKING_EVENT_SOURCES]);
    expect(values(EnvironmentStatus)).toEqual([...ENVIRONMENT_STATUSES]);
    // `none` is the member stored (and served) as "".
    expect(values(RankingReason).map((reason) => rankingReasonWire(reason as RankingReason))).toEqual([...RANKING_FALLBACK_REASONS]);
    expect(RANKING_FALLBACK_REASONS.map(rankingReasonColumn)).toEqual(values(RankingReason));
    // Delivery states are invitation statuses; `accepted` / `expired` are derived.
    expect(values(InvitationDeliveryStatus)).toEqual(['queued', 'not_configured', 'sent', 'failed']);
    for (const status of values(InvitationDeliveryStatus)) expect(INVITATION_STATUSES).toContain(status);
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

  const rankingEventInput = (experimentId: string) => ({
    experimentId,
    participantId: 'p1',
    algorithmId: 'popularity',
    candidateCount: 3,
    returnedCount: 3,
    latencyMs: 4,
    source: 'participant' as const,
  });

  it('serves personas, questions and imported JSON text byte-for-byte', async () => {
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
    const database = experimentDatabase(draft, {
      videos: [
        videoRow(draft.id, 'video-1', { metadataJson: '' }),
        videoRow(draft.id, 'video-2', { position: 1, metadataJson: '{"provider":"youtube-oembed","youtubeId":"abc"}' }),
      ],
    });
    const saved = await putExperiment(app, owner, draft, database);
    expect(saved.statusCode, saved.body).toBe(200);
    // Audit rows are server-written (item 8): the LLM calls and ranking events
    // below are inserted the way the runner and the rank route write them.
    const { prisma } = await import('../src/lib/prisma.js');
    const { nullableJson } = await import('../src/modules/research/shared.js');
    for (const [callId, parsedAnswer] of [['call-1', { rating: 4 }], ['call-2', null]] as const) {
      const { parsedAnswer: _text, createdAt, ...call } = llmCall(draft.id, callId, '');
      await prisma.researchExperimentSyntheticLlmCall.create({
        data: { ...call, callType: 'video_feedback', phase: 'training', status: parsedAnswer ? 'completed' : 'failed', resultStatus: 'persisted', parsedAnswer: nullableJson(parsedAnswer), createdAt: new Date(createdAt) },
      });
    }
    const { recordRankingEvent } = await import('../src/modules/research/ranking-events.js');
    await recordRankingEvent({ ...rankingEventInput(draft.id), reason: '', outcome: 'python', warnings: ['slow stage'] });
    await recordRankingEvent({ ...rankingEventInput(draft.id), reason: 'unavailable', outcome: 'fallback', warnings: [] });

    const response = await ownerDatabase(draft.id);
    expect(response.statusCode).toBe(200);
    // Byte-level: the draft objects keep their written key order.
    expect(response.body).toContain(`"syntheticPersonas":${JSON.stringify(personas)}`);
    expect(response.body).toContain(`"questions":${JSON.stringify(questions)}`);
    expect(response.body).toContain('"participantEmails":["a@example.test"]');

    const body = response.json();
    expect(body.database.experiment.preFilterMethods).toEqual(['exclude-seen']);
    const table = async (name: string) => (await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/tables/${name}`,
      headers: owner.headers,
    })).json().items;
    expect((await table('videos')).map((video: { metadataJson: string }) => video.metadataJson)).toEqual([
      '',
      '{"provider":"youtube-oembed","youtubeId":"abc"}',
    ]);
    expect(Object.fromEntries((await table('syntheticLlmCalls')).map((call: { callId: string; parsedAnswer: string }) => [call.callId, call.parsedAnswer])))
      .toEqual({ 'call-1': '{"rating":4}', 'call-2': '' });
    expect((await table('rankingEvents')).map((event: { reason: string; warnings: string }) => [event.reason, event.warnings]).sort())
      .toEqual([['', '["slow stage"]'], ['unavailable', '[]']]);

    const stored = await prisma.researchExperimentVideo.findMany({ where: { experimentId: draft.id }, orderBy: { position: 'asc' } });
    expect(stored.map((video) => video.metadataJson)).toEqual([null, { provider: 'youtube-oembed', youtubeId: 'abc' }]);
    const events = await prisma.researchExperimentRankingEvent.findMany({ where: { experimentId: draft.id }, orderBy: { reason: 'asc' } });
    expect(events.map((event) => [event.reason, event.warnings]).sort()).toEqual([['none', ['slow stage']], ['unavailable', []]]);
  });

  it('rejects JSON columns that are neither empty nor JSON', async () => {
    const draft = experimentDraft();
    const badMetadata = await putExperiment(app, owner, draft, experimentDatabase(draft, {
      videos: [videoRow(draft.id, 'video-1', { metadataJson: 'provider=youtube' })],
    }));
    expect(badMetadata.statusCode).toBe(400);
    expect(badMetadata.json().error.code).toBe('VALIDATION');

    // jsonb cannot store U+0000: refused like any other NUL input.
    const nulMetadata = await putExperiment(app, owner, draft, experimentDatabase(draft, {
      videos: [videoRow(draft.id, 'video-1', { metadataJson: '{"text":"a\\u0000b"}' })],
    }));
    expect(nulMetadata.statusCode).toBe(400);
    expect(nulMetadata.json().error.message).toMatch(/NUL/);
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

describe('hand-written schema objects (init migration, section 3)', () => {
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  const rows = <T>(query: string) => prisma.$queryRawUnsafe<T[]>(query);

  beforeAll(async () => {
    ({ prisma } = await import('../src/lib/prisma.js'));
  });

  it('keeps the native column types', async () => {
    const columns = await rows<{ table_name: string; column_name: string; udt_name: string; is_nullable: string }>(`
      SELECT table_name, column_name, udt_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type IN ('USER-DEFINED', 'jsonb', 'ARRAY')
      ORDER BY table_name, column_name`);
    expect(columns.map((column) => `${column.table_name}.${column.column_name}:${column.udt_name}${column.is_nullable === 'YES' ? '?' : ''}`)).toEqual([
      'AccountDeletionJournal.accountType:AccountType',
      'AccountDeletionJournal.choice:DeletionChoice?',
      'AccountToken.purpose:AccountTokenPurpose',
      'ResearchEnvironment.packages:jsonb',
      'ResearchEnvironment.status:EnvironmentStatus',
      'ResearchExperiment.algorithmAssignmentMode:AlgorithmAssignmentMode',
      'ResearchExperiment.algorithms:jsonb',
      'ResearchExperiment.customAlgorithmMode:CustomAlgorithmMode',
      'ResearchExperiment.customProjectFiles:jsonb',
      'ResearchExperiment.datasetMode:DatasetMode',
      'ResearchExperiment.experimentPurpose:ExperimentPurpose',
      'ResearchExperiment.feedbackTypes:jsonb',
      'ResearchExperiment.participantEmails:jsonb',
      'ResearchExperiment.participantLanguage:ParticipantLanguage',
      'ResearchExperiment.participantMode:ParticipantMode',
      'ResearchExperiment.postFilterMethods:jsonb',
      'ResearchExperiment.preFilterMethods:jsonb',
      'ResearchExperiment.publishedAlgorithms:jsonb',
      'ResearchExperiment.questions:jsonb',
      'ResearchExperiment.status:ExperimentStatus',
      'ResearchExperiment.syntheticPersonas:jsonb',
      'ResearchExperiment.syntheticRunStatus:SyntheticRunStatus',
      'ResearchExperiment.trainingVideoSelection:TrainingVideoSelection',
      'ResearchExperiment.videoFormat:VideoFormat',
      'ResearchExperimentInvitation.deliveryStatus:InvitationDeliveryStatus',
      'ResearchExperimentRankingEvent.outcome:RankingOutcome',
      'ResearchExperimentRankingEvent.reason:RankingReason',
      'ResearchExperimentRankingEvent.source:RankingEventSource',
      'ResearchExperimentRankingEvent.warnings:jsonb',
      'ResearchExperimentSyntheticLlmCall.callType:SyntheticLlmCallType',
      'ResearchExperimentSyntheticLlmCall.parsedAnswer:jsonb?',
      'ResearchExperimentSyntheticLlmCall.phase:SyntheticLlmCallPhase',
      'ResearchExperimentSyntheticLlmCall.resultStatus:SyntheticLlmCallResultStatus',
      'ResearchExperimentSyntheticLlmCall.status:SyntheticLlmCallStatus',
      'ResearchExperimentVideo.metadataJson:jsonb?',
      'User.accountType:AccountType',
      'User.deletionChoice:DeletionChoice?',
      // NOT NULL is hand-written: Prisma creates scalar lists nullable.
      'Video.tags:_text',
      'Video.visibility:VideoVisibility',
      'VideoReaction.type:VideoReactionType',
    ]);
  });

  it('installs pg_trgm, the search indexes, the tag-text function and the Video fillfactor', async () => {
    expect(await rows(`SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'`)).toHaveLength(1);
    const indexes = (await rows<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`))
      .map((row) => row.indexname);
    expect(indexes).toEqual(expect.arrayContaining([
      'Video_tags_idx',
      'Video_title_trgm_idx',
      'Video_description_trgm_idx',
      'Video_tags_text_trgm_idx',
      'User_displayName_trgm_idx',
      'User_handle_trgm_idx',
    ]));
    // Functions of the schema itself (not of an extension).
    const functions = (await rows<{ proname: string }>(`
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`)).map((row) => row.proname);
    expect(functions).toEqual(['video_tags_text']);
    expect(await rows(`SELECT reloptions FROM pg_class WHERE relname = 'Video' AND relkind = 'r'`))
      .toEqual([{ reloptions: ['fillfactor=90'] }]);
  });

  it('declares and enforces the CHECK constraints', async () => {
    const names = (await rows<{ conname: string }>(`
      SELECT c.conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = 'public' AND c.contype = 'c'`)).map((row) => row.conname).sort();
    expect(names).toEqual([
      'AccountDeletionJournal_choice_participants_only',
      'Comment_likeCount_nonnegative',
      'Comment_replyCount_nonnegative',
      'ResearchComputeUsage_cpuMs_nonnegative',
      'ResearchEnvironment_packages_array',
      'ResearchEnvironment_sizeBytes_nonnegative',
      'ResearchExperimentRankingEvent_candidateCount_nonnegative',
      'ResearchExperimentRankingEvent_latencyMs_nonnegative',
      'ResearchExperimentRankingEvent_returnedCount_nonnegative',
      'ResearchExperimentRankingEvent_warnings_array',
      'ResearchExperimentSyntheticLlmCall_parsedAnswer_not_json_null',
      'ResearchExperimentUser_consent_recorded',
      'ResearchExperimentVideo_metadataJson_not_json_null',
      'ResearchExperiment_algorithms_array',
      'ResearchExperiment_customProjectFiles_object',
      'ResearchExperiment_feedbackTypes_array',
      'ResearchExperiment_nextAssignmentIndex_nonnegative',
      'ResearchExperiment_participantCount_nonnegative',
      'ResearchExperiment_participantEmails_array',
      'ResearchExperiment_postFilterMethods_array',
      'ResearchExperiment_preFilterMethods_array',
      'ResearchExperiment_publishedAlgorithms_array',
      'ResearchExperiment_questions_array',
      'ResearchExperiment_syncVersion_nonnegative',
      'ResearchExperiment_syntheticPersonas_array',
      'ResearchExperiment_syntheticRunCompleted_nonnegative',
      'ResearchExperiment_syntheticRunTotal_nonnegative',
      'ResearchInvitationUsage_emailCount_nonnegative',
      'User_authVersion_nonnegative',
      'User_storageUsedBytes_nonnegative',
      'User_subscriberCount_nonnegative',
      'Video_commentCount_nonnegative',
      'Video_dislikeCount_nonnegative',
      'Video_fileSize_nonnegative',
      'Video_likeCount_nonnegative',
      'Video_tags_normalized',
      'Video_viewCount_nonnegative',
    ].sort());

    const owner = await createTestUser({ accountType: 'researcher' });
    const { id: videoId } = await createTestVideo({ ownerId: owner.id });
    await prisma.comment.create({ data: { id: `c-${videoId}`, videoId, authorId: owner.id, text: 'hi' } });
    const draft = experimentDraft();
    await prisma.researchExperiment.create({
      data: {
        id: draft.id, ownerId: owner.id, code: draft.code, name: draft.name, status: 'draft',
        datasetMode: 'existing', datasetName: '', videoFormat: 'long', createdAt: new Date(), updatedAt: new Date(),
      },
    });
    await prisma.researchExperimentVideo.create({
      data: {
        experimentId: draft.id, videoId: 'v1', source: 'imported', sourceId: 'v1', title: 't', url: '', thumbnailUrl: '',
        datasetName: '', position: 0, playable: true, metadataJson: { k: 'v' },
      },
    });
    await prisma.researchEnvironment.create({
      data: { id: `env-${draft.id}`, ownerId: owner.id, name: 'env', baseId: 'base', requirements: '', requirementsHash: 'h' },
    });
    await prisma.researchComputeUsage.create({ data: { ownerId: owner.id, day: '2026-09-29' } });
    await prisma.researchInvitationUsage.create({ data: { ownerId: owner.id, day: '2026-09-29' } });

    const rejects = (statement: string, constraint: RegExp) => expect(prisma.$executeRawUnsafe(statement)).rejects.toThrow(constraint);
    await rejects(`UPDATE "Video" SET "viewCount" = -1 WHERE "id" = '${videoId}'`, /Video_viewCount_nonnegative/);
    await rejects(`UPDATE "Video" SET "tags" = ARRAY['ok', ''] WHERE "id" = '${videoId}'`, /Video_tags_normalized/);
    await rejects(`UPDATE "Video" SET "tags" = NULL WHERE "id" = '${videoId}'`, /Code: `23502`/); // not_null_violation
    await rejects(`UPDATE "Comment" SET "replyCount" = -1 WHERE "videoId" = '${videoId}'`, /Comment_replyCount_nonnegative/);
    await rejects(`UPDATE "User" SET "subscriberCount" = -1 WHERE "id" = '${owner.id}'`, /User_subscriberCount_nonnegative/);
    await rejects(`UPDATE "User" SET "storageUsedBytes" = -1 WHERE "id" = '${owner.id}'`, /User_storageUsedBytes_nonnegative/);
    await rejects(`UPDATE "ResearchExperiment" SET "algorithms" = '{}' WHERE "id" = '${draft.id}'`, /ResearchExperiment_algorithms_array/);
    await rejects(`UPDATE "ResearchExperiment" SET "customProjectFiles" = '[]' WHERE "id" = '${draft.id}'`, /ResearchExperiment_customProjectFiles_object/);
    await rejects(`UPDATE "ResearchExperimentVideo" SET "metadataJson" = 'null' WHERE "experimentId" = '${draft.id}'`, /metadataJson_not_json_null/);
    // A consent is a time and the SHA-256 of the agreed text together, or neither.
    await prisma.researchExperimentUser.create({
      data: {
        experimentId: draft.id, participantId: 'p-1', source: 'open', profile: '', contactAgain: false, algorithmId: 'a',
        assignmentSource: 'single', joinedAt: '',
      },
    });
    await rejects(`UPDATE "ResearchExperimentUser" SET "consentedAt" = now() WHERE "experimentId" = '${draft.id}'`, /ResearchExperimentUser_consent_recorded/);
    await rejects(`UPDATE "ResearchExperimentUser" SET "consentTextHash" = '${'a'.repeat(64)}' WHERE "experimentId" = '${draft.id}'`, /ResearchExperimentUser_consent_recorded/);
    await rejects(`UPDATE "ResearchExperimentUser" SET "consentedAt" = now(), "consentTextHash" = 'not-hex' WHERE "experimentId" = '${draft.id}'`, /ResearchExperimentUser_consent_recorded/);
    await prisma.$executeRawUnsafe(`UPDATE "ResearchExperimentUser" SET "consentedAt" = now(), "consentTextHash" = '${'a'.repeat(64)}' WHERE "experimentId" = '${draft.id}'`);
    await rejects(`UPDATE "ResearchEnvironment" SET "sizeBytes" = -1 WHERE "ownerId" = '${owner.id}'`, /ResearchEnvironment_sizeBytes_nonnegative/);
    await rejects(`UPDATE "ResearchComputeUsage" SET "cpuMs" = -1 WHERE "ownerId" = '${owner.id}'`, /ResearchComputeUsage_cpuMs_nonnegative/);
    await rejects(`UPDATE "ResearchInvitationUsage" SET "emailCount" = -1 WHERE "ownerId" = '${owner.id}'`, /ResearchInvitationUsage_emailCount_nonnegative/);
    await rejects(`UPDATE "Video" SET "visibility" = 'hidden' WHERE "id" = '${videoId}'`, /invalid input value for enum "VideoVisibility"/);
  });
});
