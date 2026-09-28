import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { toRankingEventPayload } from '../src/modules/research/ranking-events.js';
import { includeOwnerDatabase, toDatabase, toDraft } from '../src/modules/research/serializers.js';
import { databaseUrl, dropDatabase, quoteIdentifier, withAdminClient } from './setup/postgres.js';

// Proof of the hand-written native_types migration on data written by the
// previous schema. A scratch database is migrated with the committed history
// *up to* native_types only (an existing installation), filled with legacy
// rows through raw SQL — empty strings, odd tag spacing/case, corrupt and
// mistyped JSON, every enum value — and then upgraded with `prisma migrate
// deploy`, exactly as the Compose `migrate` service does.

const execFileAsync = promisify(execFile);
const backendRoot = resolve(import.meta.dirname, '..');
const migrationsRoot = join(backendRoot, 'prisma', 'migrations');
const prismaBin = join(backendRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'prisma.cmd' : 'prisma');
const migrations = readdirSync(migrationsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const NATIVE_TYPES = migrations.find((name) => name.endsWith('_native_types'))!;
const BEFORE_NATIVE_TYPES = migrations.slice(0, migrations.indexOf(NATIVE_TYPES));

const { adminUrl, runPrefix } = inject('testDatabase');

/** An empty database of this test run plus a private copy of chosen migrations. */
class ScratchDatabase {
  readonly name = `${runPrefix}nt_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  readonly url = databaseUrl(adminUrl, this.name);
  private readonly dir = mkdtempSync(join(tmpdir(), 'yeh-native-types-'));
  private client: PrismaClient | null = null;

  async create(): Promise<void> {
    await withAdminClient(adminUrl, (admin) => admin.$executeRawUnsafe(`CREATE DATABASE ${quoteIdentifier(this.name)}`));
    mkdirSync(join(this.dir, 'prisma', 'migrations'), { recursive: true });
    copyFileSync(join(backendRoot, 'prisma', 'schema.prisma'), join(this.dir, 'prisma', 'schema.prisma'));
    copyFileSync(join(migrationsRoot, 'migration_lock.toml'), join(this.dir, 'prisma', 'migrations', 'migration_lock.toml'));
  }

  /** Adds `names` to the private history and runs `prisma migrate deploy`. */
  async deploy(names: readonly string[]): Promise<void> {
    await this.disconnect(); // no cached plans across a type change
    for (const name of names) cpSync(join(migrationsRoot, name), join(this.dir, 'prisma', 'migrations', name), { recursive: true });
    await execFileAsync(prismaBin, ['migrate', 'deploy', '--schema', join(this.dir, 'prisma', 'schema.prisma')], {
      cwd: backendRoot,
      env: { ...process.env, DATABASE_URL: this.url, PRISMA_HIDE_UPDATE_MESSAGE: '1', CHECKPOINT_DISABLE: '1' },
      shell: process.platform === 'win32',
    });
  }

  get db(): PrismaClient {
    this.client ??= new PrismaClient({ datasourceUrl: this.url });
    return this.client;
  }

  sql(statement: string): Promise<number> {
    return this.db.$executeRawUnsafe(statement);
  }

  rows<T>(query: string): Promise<T[]> {
    return this.db.$queryRawUnsafe<T[]>(query);
  }

  async disconnect(): Promise<void> {
    await this.client?.$disconnect();
    this.client = null;
  }

  async drop(): Promise<void> {
    await this.disconnect();
    await withAdminClient(adminUrl, (admin) => dropDatabase(admin, this.name));
    rmSync(this.dir, { recursive: true, force: true });
  }
}

// Every value of every converted enum column, as the legacy text.
const EXPERIMENT_ENUMS: Record<string, readonly string[]> = {
  status: ['draft', 'published', 'archived'],
  experimentPurpose: ['recommender', 'training'],
  trainingVideoSelection: ['random', 'predefined'],
  participantMode: ['openCode', 'emailInvites', 'synthetic'],
  syntheticRunStatus: ['idle', 'queued', 'running', 'completed', 'failed'],
  algorithmAssignmentMode: ['roundRobin', 'manual'],
  customAlgorithmMode: ['function', 'project'],
};
const CALL_ENUMS: Record<string, readonly string[]> = {
  callType: ['video_feedback', 'recommendation_choice', 'questionnaire'],
  phase: ['training', 'warmup', 'recommendation', 'questionnaire'],
  status: ['running', 'completed', 'repaired', 'invalid', 'failed'],
  resultStatus: ['pending', 'persisted', 'discarded'],
};
const REASONS = ['', 'unavailable', 'unusable_result', 'capacity', 'stage_errors', 'project_error'];

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

function experimentInsert(id: string, columns: Record<string, string | number>): string {
  const values: Record<string, string | number> = {
    id,
    ownerId: 'u-res',
    code: id.toUpperCase(),
    name: id,
    status: 'draft',
    datasetMode: 'platform',
    datasetName: '',
    videoFormat: 'long',
    ...columns,
  };
  const names = Object.keys(values);
  return `INSERT INTO "ResearchExperiment" (${names.map((name) => `"${name}"`).join(', ')}, "createdAt", "updatedAt", "syncedAt")
    VALUES (${names.map((name) => (typeof values[name] === 'number' ? String(values[name]) : quote(String(values[name])))).join(', ')}, now(), now(), now())`;
}

const PERSONAS_TEXT = '[{"id":"p1","name":"Sam","description":"Science fan","runCount":2},{"id":"p2","name":"Alex","description":"Docs","runCount":1}]';
const QUESTIONS_TEXT = '[{"id":"q1","text":"Relevant?","type":"likert"},{"id":"q2","text":"Why?","type":"text"}]';
const SNAPSHOT = {
  publicationId: 'pub-1',
  name: 'Community',
  version: 2,
  authorDisplayName: 'Someone',
  description: 'Frozen.',
  source: 'def score_candidate(c, ctx):\n    return 1',
  contractVersion: 'candidate-context-v1',
  checksum: 'a'.repeat(64),
};

async function insertLegacyRows(db: ScratchDatabase): Promise<void> {
  await db.sql(`INSERT INTO "User" ("id", "email", "passwordHash", "handle", "displayName", "avatarColor", "accountType", "subscriberCount", "storageUsedBytes")
    VALUES ('u-res', 'res@x.test', 'h', 'res', 'Researcher', '#000', 'researcher', 2, 10),
           ('u-par', 'par@x.test', 'h', 'par', 'Participant', '#000', 'participant', 0, 0),
           ('u-legacy', 'legacy@x.test', 'h', 'legacy', 'Legacy', '#000', '', -3, -5)`);
  await db.sql(`INSERT INTO "Video" ("id", "ownerId", "title", "tags", "visibility", "filePath", "mimeType", "fileSize", "viewCount", "likeCount")
    VALUES ('v-spacing', 'u-res', 'Spacing', ' Art, art ,MUSIC,, jazz ', 'public', 'f', 'video/mp4', 1, 5, 0),
           ('v-empty', 'u-res', 'Empty', '', 'unlisted', 'f', 'video/mp4', 1, 0, 0),
           ('v-private', 'u-res', 'Private', 'a,b', 'private', 'f', 'video/mp4', 1, 0, -1),
           ('v-unknown', 'u-res', 'Unknown', ',,', 'Public', 'f', 'video/mp4', 1, -7, 0)`);
  await db.sql(`INSERT INTO "VideoReaction" ("userId", "videoId", "type")
    VALUES ('u-par', 'v-spacing', 'like'), ('u-legacy', 'v-spacing', 'dislike'), ('u-res', 'v-spacing', 'love')`);
  await db.sql(`INSERT INTO "Comment" ("id", "videoId", "authorId", "text", "likeCount", "replyCount")
    VALUES ('c-1', 'v-spacing', 'u-par', 'hi', -1, -2)`);

  // Every enum value of the experiment columns, cycled over five rows.
  for (let index = 0; index < 5; index += 1) {
    const columns = Object.fromEntries(Object.entries(EXPERIMENT_ENUMS).map(([column, values]) => [column, values[index % values.length]!]));
    await db.sql(experimentInsert(`exp-enum-${index}`, columns));
  }
  await db.sql(experimentInsert('exp-json', {
    participantEmails: '["a@x.test","b@x.test"]',
    syntheticPersonas: PERSONAS_TEXT,
    algorithms: '["popularity","recency"]',
    publishedAlgorithms: JSON.stringify([SNAPSHOT]),
    customProjectFiles: '{"recommender.py":"class Recommender: ...","lib/util.py":"X = 1"}',
    preFilterMethods: '["exclude-seen"]',
    postFilterMethods: '["novelty","freshness"]',
    feedbackTypes: '["rating","text"]',
    questions: QUESTIONS_TEXT,
    participantCount: 3,
  }));
  await db.sql(experimentInsert('exp-legacy', {
    status: 'Published',
    experimentPurpose: '',
    trainingVideoSelection: 'all',
    participantMode: '',
    syntheticRunStatus: '',
    algorithmAssignmentMode: 'weighted',
    customAlgorithmMode: '',
    participantEmails: '',
    syntheticPersonas: 'not json',
    algorithms: '{"popularity":true}',
    publishedAlgorithms: '',
    customProjectFiles: '["recommender.py"]',
    preFilterMethods: '[',
    postFilterMethods: 'null',
    feedbackTypes: '"rating"',
    questions: '',
    participantCount: -1,
    syncVersion: -2,
  }));

  await db.sql(`INSERT INTO "ResearchExperimentInvitation" ("id", "experimentId", "email", "participantId", "tokenHash", "deliveryStatus")
    VALUES ('inv-legacy', 'exp-json', 'l@x.test', 'p-l', 't-l', ''),
           ('inv-queued', 'exp-json', 'q@x.test', 'p-q', 't-q', 'queued'),
           ('inv-nc', 'exp-json', 'n@x.test', 'p-n', 't-n', 'not_configured'),
           ('inv-sent', 'exp-json', 's@x.test', 'p-s', 't-s', 'sent'),
           ('inv-failed', 'exp-json', 'f@x.test', 'p-f', 't-f', 'failed'),
           ('inv-weird', 'exp-json', 'w@x.test', 'p-w', 't-w', 'bounced')`);

  // metadataJson: empty, JSON, not JSON, a \\u0000 escape (jsonb cannot store
  // it), JSON null. Research-video tags and enrichment statuses stay text.
  await db.sql(`INSERT INTO "ResearchExperimentVideo" ("experimentId", "videoId", "source", "sourceId", "title", "url", "thumbnailUrl", "datasetName", "position", "playable", "metadataJson", "tags", "enrichmentStatus")
    VALUES ('exp-json', 'rv-empty', 'directurl', 's', 't', 'u', '', 'd', 0, true, '', 'a|b', 'pending'),
           ('exp-json', 'rv-json', 'youtube', 's', 't', 'u', '', 'd', 1, true, '{"provider":"youtube-oembed","youtubeId":"abc"}', ' X, y ', 'complete'),
           ('exp-json', 'rv-bad', 'directurl', 's', 't', 'u', '', 'd', 2, true, 'not json', '', 'imported-status'),
           ('exp-json', 'rv-nul', 'directurl', 's', 't', 'u', '', 'd', 3, true, '{"s":"a\\u0000b"}', '', ''),
           ('exp-json', 'rv-null', 'directurl', 's', 't', 'u', '', 'd', 4, true, 'null', '', 'error')`);

  const parsedAnswers = ['', '{"rating":4,"rationale":"Good"}', 'garbage', 'null', '[{"questionId":"q1","answerValue":4}]'];
  for (let index = 0; index < 5; index += 1) {
    const enums = Object.fromEntries(Object.entries(CALL_ENUMS).map(([column, values]) => [column, values[index % values.length]!]));
    await db.sql(`INSERT INTO "ResearchExperimentSyntheticLlmCall" ("experimentId", "callId", "participantId", "personaId", "personaName", "personaRun", "callType", "phase", "sequence", "videoId", "recommendationSetId", "model", "systemPrompt", "userPrompt", "rawAnswer", "parsedAnswer", "status", "error", "latencyMs", "resultStatus")
      VALUES ('exp-json', 'call-${index}', 'synthetic-p1-run-1', 'p1', 'Sam', 1, ${quote(enums.callType!)}, ${quote(enums.phase!)}, ${index + 1}, '', '', 'm', 's', 'u', 'raw', ${quote(parsedAnswers[index]!)}, ${quote(enums.status!)}, '', 5, ${quote(enums.resultStatus!)})`);
  }

  const warnings = ['["w1","w2"]', '', 'nope', '{"a":1}', '[]', '["x", 7, ""]'];
  for (let index = 0; index < REASONS.length; index += 1) {
    await db.sql(`INSERT INTO "ResearchExperimentRankingEvent" ("id", "experimentId", "participantId", "algorithmId", "outcome", "reason", "warnings", "candidateCount", "returnedCount", "latencyMs", "source", "createdAt")
      VALUES ('rank-${index}', 'exp-json', 'p1', 'popularity', ${quote(index % 2 === 0 ? 'python' : 'fallback')}, ${quote(REASONS[index]!)}, ${quote(warnings[index]!)}, ${index === 1 ? -5 : 4}, 2, ${index === 2 ? -1 : 9}, ${quote(index % 2 === 0 ? 'participant' : 'synthetic')}, now() - interval '${index} minutes')`);
  }

  await db.sql(`INSERT INTO "ResearchEnvironment" ("id", "ownerId", "name", "baseId", "requirements", "requirementsHash", "status", "packages", "sizeBytes", "updatedAt")
    VALUES ('env-building', 'u-res', 'b', 'base', '', 'h1', 'building', '', 0, now()),
           ('env-ready', 'u-res', 'r', 'base', 'numpy==2.0', 'h2', 'ready', '[{"name":"numpy","version":"2.0"}]', 1024, now()),
           ('env-failed', 'u-res', 'f', 'base', '', 'h3', 'failed', 'x', -1, now()),
           ('env-weird', 'u-res', 'w', 'base', '', 'h4', 'stuck', '{}', 0, now())`);
  await db.sql(`INSERT INTO "ResearchComputeUsage" ("ownerId", "day", "cpuMs", "updatedAt") VALUES ('u-res', '2026-01-01', -10, now())`);
}

describe(`migration ${NATIVE_TYPES} on legacy data`, () => {
  const scratch = new ScratchDatabase();

  beforeAll(async () => {
    expect(BEFORE_NATIVE_TYPES.length).toBeGreaterThan(0);
    await scratch.create();
    await scratch.deploy(BEFORE_NATIVE_TYPES);
    await insertLegacyRows(scratch);
    await scratch.deploy([NATIVE_TYPES]);
  }, 120_000);

  afterAll(async () => {
    await scratch.drop();
  });

  it('converts every enum column in place, keeping every value and mapping unknown ones to what the API served', async () => {
    const users = await scratch.rows<{ id: string; accountType: string; subscriberCount: number; storageUsedBytes: bigint }>(
      'SELECT "id", "accountType"::text, "subscriberCount", "storageUsedBytes" FROM "User" ORDER BY "id"',
    );
    expect(users.map(({ id, accountType, subscriberCount, storageUsedBytes }) => [id, accountType, subscriberCount, Number(storageUsedBytes)])).toEqual([
      ['u-legacy', 'researcher', 0, 0],
      ['u-par', 'participant', 0, 0],
      ['u-res', 'researcher', 2, 10],
    ]);

    const experiments = await scratch.rows<Record<string, string>>(
      `SELECT "id", ${Object.keys(EXPERIMENT_ENUMS).map((column) => `"${column}"::text`).join(', ')} FROM "ResearchExperiment" ORDER BY "id"`,
    );
    for (let index = 0; index < 5; index += 1) {
      const row = experiments.find((experiment) => experiment.id === `exp-enum-${index}`)!;
      for (const [column, values] of Object.entries(EXPERIMENT_ENUMS)) {
        expect(row[column], `exp-enum-${index}.${column}`).toBe(values[index % values.length]);
      }
    }
    expect(experiments.find((experiment) => experiment.id === 'exp-legacy')).toEqual({
      id: 'exp-legacy',
      status: 'draft',
      experimentPurpose: 'recommender',
      trainingVideoSelection: 'random',
      participantMode: 'openCode',
      syntheticRunStatus: 'idle',
      algorithmAssignmentMode: 'roundRobin',
      customAlgorithmMode: 'function',
    });

    const invitations = await scratch.rows<{ id: string; deliveryStatus: string }>(
      'SELECT "id", "deliveryStatus"::text FROM "ResearchExperimentInvitation" ORDER BY "id"',
    );
    expect(Object.fromEntries(invitations.map((row) => [row.id, row.deliveryStatus]))).toEqual({
      'inv-failed': 'failed',
      'inv-legacy': '',
      'inv-nc': 'not_configured',
      'inv-queued': 'queued',
      'inv-sent': 'sent',
      'inv-weird': '',
    });

    const calls = await scratch.rows<Record<string, string>>(
      `SELECT "callId", ${Object.keys(CALL_ENUMS).map((column) => `"${column}"::text`).join(', ')} FROM "ResearchExperimentSyntheticLlmCall" ORDER BY "callId"`,
    );
    calls.forEach((row, index) => {
      for (const [column, values] of Object.entries(CALL_ENUMS)) expect(row[column], `call-${index}.${column}`).toBe(values[index % values.length]);
    });

    const events = await scratch.rows<{ id: string; outcome: string; reason: string; source: string }>(
      'SELECT "id", "outcome"::text, "reason"::text, "source"::text FROM "ResearchExperimentRankingEvent" ORDER BY "id"',
    );
    expect(events.map((event) => event.reason)).toEqual(REASONS);
    expect(events.map((event) => event.outcome)).toEqual(['python', 'fallback', 'python', 'fallback', 'python', 'fallback']);
    expect(events.map((event) => event.source)).toEqual(['participant', 'synthetic', 'participant', 'synthetic', 'participant', 'synthetic']);

    const environments = await scratch.rows<{ id: string; status: string }>(
      'SELECT "id", "status"::text FROM "ResearchEnvironment" ORDER BY "id"',
    );
    expect(environments).toEqual([
      { id: 'env-building', status: 'building' },
      { id: 'env-failed', status: 'failed' },
      { id: 'env-ready', status: 'ready' },
      { id: 'env-weird', status: 'building' },
    ]);

    const columnTypes = await scratch.rows<{ table_name: string; column_name: string; udt_name: string }>(`
      SELECT table_name, column_name, udt_name FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type IN ('USER-DEFINED', 'jsonb', 'ARRAY')
      ORDER BY table_name, column_name`);
    expect(columnTypes.map((column) => `${column.table_name}.${column.column_name}:${column.udt_name}`)).toEqual([
      'ResearchEnvironment.packages:jsonb',
      'ResearchEnvironment.status:EnvironmentStatus',
      'ResearchExperiment.algorithmAssignmentMode:AlgorithmAssignmentMode',
      'ResearchExperiment.algorithms:jsonb',
      'ResearchExperiment.customAlgorithmMode:CustomAlgorithmMode',
      'ResearchExperiment.customProjectFiles:jsonb',
      'ResearchExperiment.experimentPurpose:ExperimentPurpose',
      'ResearchExperiment.feedbackTypes:jsonb',
      'ResearchExperiment.participantEmails:jsonb',
      'ResearchExperiment.participantMode:ParticipantMode',
      'ResearchExperiment.postFilterMethods:jsonb',
      'ResearchExperiment.preFilterMethods:jsonb',
      'ResearchExperiment.publishedAlgorithms:jsonb',
      'ResearchExperiment.questions:jsonb',
      'ResearchExperiment.status:ExperimentStatus',
      'ResearchExperiment.syntheticPersonas:jsonb',
      'ResearchExperiment.syntheticRunStatus:SyntheticRunStatus',
      'ResearchExperiment.trainingVideoSelection:TrainingVideoSelection',
      'ResearchExperimentInvitation.deliveryStatus:InvitationDeliveryStatus',
      'ResearchExperimentRankingEvent.outcome:RankingOutcome',
      'ResearchExperimentRankingEvent.reason:RankingReason',
      'ResearchExperimentRankingEvent.source:RankingEventSource',
      'ResearchExperimentRankingEvent.warnings:jsonb',
      'ResearchExperimentSyntheticLlmCall.callType:SyntheticLlmCallType',
      'ResearchExperimentSyntheticLlmCall.parsedAnswer:jsonb',
      'ResearchExperimentSyntheticLlmCall.phase:SyntheticLlmCallPhase',
      'ResearchExperimentSyntheticLlmCall.resultStatus:SyntheticLlmCallResultStatus',
      'ResearchExperimentSyntheticLlmCall.status:SyntheticLlmCallStatus',
      'ResearchExperimentVideo.metadataJson:jsonb',
      'User.accountType:AccountType',
      'Video.tags:_text',
      'Video.visibility:VideoVisibility',
      'VideoReaction.type:VideoReactionType',
    ]);
  });

  it('normalizes tags, visibilities and reactions, and clamps negative counters', async () => {
    const videos = await scratch.db.video.findMany({ orderBy: { id: 'asc' }, select: { id: true, tags: true, visibility: true, viewCount: true, likeCount: true } });
    expect(videos).toEqual([
      { id: 'v-empty', tags: [], visibility: 'unlisted', viewCount: 0, likeCount: 0 },
      { id: 'v-private', tags: ['a', 'b'], visibility: 'private', viewCount: 0, likeCount: 0 },
      { id: 'v-spacing', tags: ['art', 'music', 'jazz'], visibility: 'public', viewCount: 5, likeCount: 0 },
      { id: 'v-unknown', tags: [], visibility: 'unlisted', viewCount: 0, likeCount: 0 },
    ]);
    // A reaction of an unknown type was served as "none"; it is gone.
    expect(await scratch.db.videoReaction.findMany({ orderBy: { userId: 'asc' }, select: { userId: true, type: true } })).toEqual([
      { userId: 'u-legacy', type: 'dislike' },
      { userId: 'u-par', type: 'like' },
    ]);
    expect(await scratch.db.comment.findUniqueOrThrow({ where: { id: 'c-1' }, select: { likeCount: true, replyCount: true } }))
      .toEqual({ likeCount: 0, replyCount: 0 });
    expect((await scratch.db.researchComputeUsage.findFirstOrThrow()).cpuMs).toBe(0);
  });

  it('converts JSON text to jsonb with the fallbacks the readers applied', async () => {
    const byId = async (id: string) => scratch.db.researchExperiment.findUniqueOrThrow({ where: { id } });
    const current = await byId('exp-json');
    expect(current).toMatchObject({
      participantEmails: ['a@x.test', 'b@x.test'],
      syntheticPersonas: JSON.parse(PERSONAS_TEXT),
      algorithms: ['popularity', 'recency'],
      publishedAlgorithms: [SNAPSHOT],
      customProjectFiles: { 'recommender.py': 'class Recommender: ...', 'lib/util.py': 'X = 1' },
      preFilterMethods: ['exclude-seen'],
      postFilterMethods: ['novelty', 'freshness'],
      feedbackTypes: ['rating', 'text'],
      questions: JSON.parse(QUESTIONS_TEXT),
      participantCount: 3,
    });
    expect(await byId('exp-legacy')).toMatchObject({
      participantEmails: [],
      syntheticPersonas: [],
      algorithms: [],
      publishedAlgorithms: [],
      customProjectFiles: {},
      preFilterMethods: [],
      postFilterMethods: [],
      feedbackTypes: [],
      questions: [],
      participantCount: 0,
      syncVersion: 0,
    });

    const videos = await scratch.db.researchExperimentVideo.findMany({
      orderBy: { position: 'asc' },
      select: { videoId: true, metadataJson: true, tags: true, enrichmentStatus: true },
    });
    expect(videos).toEqual([
      { videoId: 'rv-empty', metadataJson: null, tags: 'a|b', enrichmentStatus: 'pending' },
      { videoId: 'rv-json', metadataJson: { provider: 'youtube-oembed', youtubeId: 'abc' }, tags: ' X, y ', enrichmentStatus: 'complete' },
      { videoId: 'rv-bad', metadataJson: null, tags: '', enrichmentStatus: 'imported-status' },
      { videoId: 'rv-nul', metadataJson: { s: 'a�b' }, tags: '', enrichmentStatus: '' },
      { videoId: 'rv-null', metadataJson: null, tags: '', enrichmentStatus: 'error' },
    ]);
    const nullCount = await scratch.rows<{ n: bigint }>('SELECT count(*) AS n FROM "ResearchExperimentVideo" WHERE "metadataJson" IS NULL');
    expect(Number(nullCount[0]!.n)).toBe(3); // SQL NULL, never JSON null

    const calls = await scratch.db.researchExperimentSyntheticLlmCall.findMany({ orderBy: { callId: 'asc' }, select: { parsedAnswer: true } });
    expect(calls.map((call) => call.parsedAnswer)).toEqual([
      null,
      { rating: 4, rationale: 'Good' },
      null,
      null,
      [{ questionId: 'q1', answerValue: 4 }],
    ]);

    const events = await scratch.db.researchExperimentRankingEvent.findMany({ orderBy: { id: 'asc' } });
    expect(events.map((event) => event.warnings)).toEqual([['w1', 'w2'], [], [], [], [], ['x', 7, '']]);
    expect(events.map((event) => [event.candidateCount, event.latencyMs])).toEqual([[4, 9], [0, 9], [4, 0], [4, 9], [4, 9], [4, 9]]);

    const environments = await scratch.db.researchEnvironment.findMany({ orderBy: { id: 'asc' }, select: { packages: true, sizeBytes: true } });
    expect(environments.map((environment) => [environment.packages, Number(environment.sizeBytes)])).toEqual([
      [[], 0],
      [[], 0],
      [[{ name: 'numpy', version: '2.0' }], 1024],
      [[], 0],
    ]);
  });

  it('serves the converted rows exactly as the API served the legacy text', async () => {
    const current = await scratch.db.researchExperiment.findUniqueOrThrow({ where: { id: 'exp-json' }, include: includeOwnerDatabase });
    const draft = toDraft(current);
    // Byte-level: object keys come back in their written order, not jsonb's.
    expect(JSON.stringify(draft.syntheticPersonas)).toBe(PERSONAS_TEXT);
    expect(JSON.stringify(draft.questions)).toBe(QUESTIONS_TEXT);
    expect(JSON.stringify(draft.publishedAlgorithms)).toBe(JSON.stringify([SNAPSHOT]));
    expect(draft).toMatchObject({ participantEmails: ['a@x.test', 'b@x.test'], algorithms: ['popularity', 'recency'] });

    const database = toDatabase(current);
    expect(database.videos.map((video) => video.metadataJson)).toEqual([
      '',
      '{"provider":"youtube-oembed","youtubeId":"abc"}',
      '',
      '{"s":"a�b"}',
      '',
    ]);
    expect(database.syntheticLlmCalls.map((call) => call.parsedAnswer).sort()).toEqual([
      '',
      '',
      '',
      '[{"questionId":"q1","answerValue":4}]',
      '{"rating":4,"rationale":"Good"}',
    ].sort());
    const payloads = (await scratch.db.researchExperimentRankingEvent.findMany({ orderBy: { id: 'asc' } })).map(toRankingEventPayload);
    expect(payloads.map((event) => event.reason)).toEqual(REASONS);
    // Warnings stay a JSON-encoded string on the wire (bounded: blanks and non-strings dropped).
    expect(payloads.map((event) => event.warnings)).toEqual(['["w1","w2"]', '[]', '[]', '[]', '[]', '["x"]']);

    const legacy = toDraft(await scratch.db.researchExperiment.findUniqueOrThrow({ where: { id: 'exp-legacy' } }));
    expect(legacy).toMatchObject({
      experimentPurpose: 'recommender',
      trainingVideoSelection: 'random',
      participantMode: 'openCode',
      algorithmAssignmentMode: 'roundRobin',
      customAlgorithmMode: 'function',
      participantEmails: [],
      syntheticPersonas: [],
      customProjectFiles: {},
      publishedAlgorithms: [],
    });
  });

  it('recreates defaults and enforces the new CHECK constraints', async () => {
    await scratch.sql(`INSERT INTO "Video" ("id", "ownerId", "title", "filePath", "mimeType", "fileSize") VALUES ('v-defaults', 'u-res', 'd', 'f', 'video/mp4', 1)`);
    await scratch.sql(`INSERT INTO "ResearchExperimentRankingEvent" ("id", "experimentId", "participantId", "algorithmId", "outcome", "candidateCount", "returnedCount", "latencyMs", "source")
      VALUES ('rank-defaults', 'exp-json', 'p1', 'a', 'python', 1, 1, 1, 'participant')`);
    const [defaults] = await scratch.rows<{ tags: string[]; visibility: string; reason: string; warnings: unknown; accountType: string }>(`
      SELECT v."tags", v."visibility"::text, e."reason"::text, e."warnings",
             (SELECT column_default FROM information_schema.columns WHERE table_name = 'User' AND column_name = 'accountType') AS "accountType"
      FROM "Video" v, "ResearchExperimentRankingEvent" e WHERE v."id" = 'v-defaults' AND e."id" = 'rank-defaults'`);
    expect(defaults).toEqual({ tags: [], visibility: 'public', reason: '', warnings: [], accountType: "'researcher'::\"AccountType\"" });

    const rejects = async (statement: string, constraint: RegExp) => expect(scratch.sql(statement)).rejects.toThrow(constraint);
    await rejects(`UPDATE "Video" SET "viewCount" = -1 WHERE "id" = 'v-empty'`, /Video_viewCount_nonnegative/);
    await rejects(`UPDATE "Video" SET "tags" = ARRAY['ok', ''] WHERE "id" = 'v-empty'`, /Video_tags_normalized/);
    await rejects(`UPDATE "Comment" SET "replyCount" = -1`, /Comment_replyCount_nonnegative/);
    await rejects(`UPDATE "User" SET "subscriberCount" = -1 WHERE "id" = 'u-res'`, /User_subscriberCount_nonnegative/);
    await rejects(`UPDATE "ResearchExperiment" SET "algorithms" = '{}' WHERE "id" = 'exp-json'`, /ResearchExperiment_algorithms_array/);
    await rejects(`UPDATE "ResearchExperiment" SET "customProjectFiles" = '[]' WHERE "id" = 'exp-json'`, /ResearchExperiment_customProjectFiles_object/);
    await rejects(`UPDATE "ResearchExperimentVideo" SET "metadataJson" = 'null' WHERE "videoId" = 'rv-json'`, /metadataJson_not_json_null/);
    await rejects(`UPDATE "ResearchEnvironment" SET "sizeBytes" = -1`, /ResearchEnvironment_sizeBytes_nonnegative/);
    await rejects(`UPDATE "ResearchComputeUsage" SET "cpuMs" = -1`, /ResearchComputeUsage_cpuMs_nonnegative/);
    await rejects(`UPDATE "Video" SET "visibility" = 'hidden'`, /invalid input value for enum "VideoVisibility"/);
  });

  it('installs pg_trgm and the search indexes, and leaves no migration helper behind', async () => {
    expect(await scratch.rows<{ extname: string }>(`SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'`)).toHaveLength(1);
    const indexes = (await scratch.rows<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`)).map((row) => row.indexname);
    expect(indexes).toEqual(expect.arrayContaining([
      'Video_tags_idx',
      'Video_title_trgm_idx',
      'Video_description_trgm_idx',
      'Video_tags_text_trgm_idx',
      'User_displayName_trgm_idx',
      'User_handle_trgm_idx',
    ]));
    const functions = (await scratch.rows<{ proname: string }>(`
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
        AND p.proname NOT IN (SELECT p2.proname FROM pg_proc p2 JOIN pg_depend d ON d.objid = p2.oid AND d.deptype = 'e')`)).map((row) => row.proname);
    expect(functions).toEqual(['video_tags_text']);
  });
});

describe(`migration ${NATIVE_TYPES} guard`, () => {
  const scratch = new ScratchDatabase();

  beforeAll(async () => {
    await scratch.create();
    await scratch.deploy(BEFORE_NATIVE_TYPES);
  }, 120_000);

  afterAll(async () => {
    await scratch.drop();
  });

  it('refuses to guess audit enum values and leaves the database untouched', async () => {
    await scratch.sql(`INSERT INTO "User" ("id", "email", "passwordHash", "handle", "displayName", "avatarColor") VALUES ('u', 'u@x.test', 'h', 'u', 'U', '#000')`);
    await scratch.sql(experimentInsert('exp', { ownerId: 'u' }));
    await scratch.sql(`INSERT INTO "ResearchExperimentSyntheticLlmCall" ("experimentId", "callId", "participantId", "personaId", "personaName", "personaRun", "callType", "phase", "sequence", "videoId", "recommendationSetId", "model", "systemPrompt", "userPrompt", "rawAnswer", "parsedAnswer", "status", "error", "latencyMs")
      VALUES ('exp', 'call', 'p', 'p', 'P', 1, 'video_feedback', 'bonus_round', 1, '', '', 'm', '', '', '', '', 'completed', '', 1)`);

    const failure = await scratch.deploy([NATIVE_TYPES]).then(() => null, (error: { stdout?: string; stderr?: string }) => `${error.stdout ?? ''}${error.stderr ?? ''}`);
    expect(failure).toMatch(/audit rows hold values outside their enum: ResearchExperimentSyntheticLlmCall\.phase = 'bonus_round' \(1 rows\)/);

    // The whole migration ran in one transaction: nothing was converted.
    const types = await scratch.rows<{ column_name: string; data_type: string }>(`
      SELECT column_name, data_type FROM information_schema.columns
      WHERE table_name IN ('ResearchExperimentSyntheticLlmCall', 'Video') AND column_name IN ('phase', 'tags') ORDER BY column_name`);
    expect(types).toEqual([{ column_name: 'phase', data_type: 'text' }, { column_name: 'tags', data_type: 'text' }]);
    expect(await scratch.rows(`SELECT 1 FROM pg_type WHERE typname = 'VideoVisibility'`)).toHaveLength(0);
  }, 120_000);
});
