import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { Prisma } from '@prisma/client';
import { config } from '../../config.js';
import { APP_VERSION } from '../../lib/app-version.js';
import { dataKey } from '../../lib/data-keys.js';
import { badRequest } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { SKIP_EVENT_TYPE } from './completion.js';
import { toRankingEventPayload } from './ranking-events.js';
import {
  INTERACTION_SOURCES,
  SOURCE_FILTER_TABLE_MESSAGE,
  type InteractionSource,
  type ResearchTable,
  type SharedResearchTable,
} from './schemas.js';
import {
  algorithmRowPayload,
  feedbackQuestionPayload,
  interactionRowPayload,
  questionnaireResponsePayload,
  sharedInteractionRow,
  sharedPseudonymizer,
  sharedQuestionnaireRow,
  sharedUserRow,
  sharedVideoRow,
  syntheticLlmCallPayload,
  userRowPayload,
  videoRowPayload,
} from './serializers.js';

// Result tables served page by page (`GET …/tables/:table`) and streamed as
// exports (contract C15): every read is a bounded keyset page on an index, so
// neither a 200 000-row table nor a whole-study export is ever materialized.
// The interactions table can be narrowed to one `source` (`?source=`); that
// view is its own keyset order on its own index, with its own cursors.
//
// Pages and export batches are bounded in bytes as well as rows: a row can be
// large (an LLM call keeps prompts and answers of up to 200 000 characters
// each, a video up to ~50 KB of provider metadata). Each read first asks the
// database for the size of the next rows (cheap: text lengths come from the
// value headers) and then loads only the rows that fit the budget — always at
// least one — so a page may hold fewer rows than `limit` (follow nextCursor).

/** Rows fetched per query while exporting (at most). */
export const EXPORT_BATCH_SIZE = 1_000;
/** Approximate serialized bytes of one export batch (and so of the rows held in memory at once). */
export const EXPORT_BATCH_BYTES = 8 * 1024 * 1024;
/** Approximate serialized bytes of one page of `GET …/tables/:table`. */
export const TABLE_PAGE_BYTES = 8 * 1024 * 1024;
/** Export output is written in chunks of about this many characters. */
const EXPORT_CHUNK_CHARS = 1024 * 1024;

type KeyValue = string | number;
type Row = Record<string, unknown>;

/**
 * The SQL shape of a keyset order, for the size probe: the table, its key
 * columns (same order and direction as `fetch`), an optional `source` filter
 * and an expression estimating the serialized size of a row in bytes.
 */
interface SizeProbe {
  table: string;
  keys: readonly string[];
  /** SQL expressions of the keys when they are not plain columns (shared order). */
  keySql?: readonly string[];
  order: 'asc' | 'desc';
  size: string;
  source?: InteractionSource;
}

interface TableSource<T> {
  /** Stable keyset order; the last element is unique within the experiment. */
  keyTypes: ReadonlyArray<'string' | 'number' | 'date'>;
  fetch(experimentId: string, after: KeyValue[] | null, take: number): Promise<T[]>;
  keyOf(row: T): KeyValue[];
  count(experimentId: string): Promise<number>;
  probe: SizeProbe;
}

/** Sum of the byte lengths of text columns plus a per-row allowance for keys, quoting and escaping. */
function sizeOf(columns: readonly string[], json: readonly string[] = [], overhead = 512): string {
  const parts = [
    ...columns.map((column) => `octet_length("${column}")`),
    // JSON columns are served as JSON text inside the row: count them twice (escaping).
    ...json.map((column) => `2 * COALESCE(octet_length("${column}"::text), 0)`),
  ];
  return `(${overhead} + ${parts.join(' + ')})`;
}

// Keyset predicates: rows strictly after `after` in (a, b) order.
function after2<A extends string, B extends string>(
  a: A, b: B, values: KeyValue[] | null, direction: 'gt' | 'lt',
): Record<string, unknown> {
  if (!values) return {};
  return { OR: [{ [a]: { [direction]: values[0] } }, { [a]: values[0], [b]: { [direction]: values[1] } }] };
}
function after1(a: string, values: KeyValue[] | null): Record<string, unknown> {
  return values ? { [a]: { gt: values[0] } } : {};
}
const asDate = (value: KeyValue) => new Date(value);

const videos: TableSource<Prisma.ResearchExperimentVideoGetPayload<{}>> = {
  keyTypes: ['number', 'string'],
  fetch: (experimentId, after, take) => prisma.researchExperimentVideo.findMany({
    where: { experimentId, ...(after2('position', 'videoId', after, 'gt') as Prisma.ResearchExperimentVideoWhereInput) },
    orderBy: [{ position: 'asc' }, { videoId: 'asc' }],
    take,
  }),
  keyOf: (row) => [row.position, row.videoId],
  count: (experimentId) => prisma.researchExperimentVideo.count({ where: { experimentId } }),
  probe: {
    table: 'ResearchExperimentVideo',
    keys: ['position', 'videoId'],
    order: 'asc',
    size: sizeOf([
      'videoId', 'source', 'sourceId', 'title', 'url', 'providerUrl', 'thumbnailUrl', 'description', 'channelTitle',
      'publishedAt', 'viewCount', 'likeCount', 'commentCount', 'tags', 'enrichmentStatus', 'enrichedAt',
      'enrichmentError', 'datasetName',
    ], ['metadataJson']),
  },
};

/** A participant row with its number of videos reported unavailable (REVIEW-1B B2). */
export type UserTableRow = Prisma.ResearchExperimentUserGetPayload<{}> & { skippedVideoCount: number };

/** Distinct study videos each participant reported `video_unavailable` (their own events; imports never count). */
async function skippedVideoCounts(experimentId: string, participantIds: string[]): Promise<Map<string, number>> {
  if (participantIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ participantId: string; count: number }>>`
    SELECT "participantId", COUNT(DISTINCT "videoId")::int AS "count"
    FROM "ResearchExperimentInteraction"
    WHERE "experimentId" = ${experimentId}
      AND "participantId" = ANY(${participantIds}::text[])
      AND "eventType" = ${SKIP_EVENT_TYPE}
      AND "source" <> 'imported'
      AND "videoId" <> ''
    GROUP BY "participantId"`;
  return new Map(rows.map((row) => [row.participantId, row.count]));
}

const users: TableSource<UserTableRow> = {
  keyTypes: ['string'],
  fetch: async (experimentId, after, take) => {
    const rows = await prisma.researchExperimentUser.findMany({
      where: { experimentId, ...(after1('participantId', after) as Prisma.ResearchExperimentUserWhereInput) },
      orderBy: { participantId: 'asc' },
      take,
    });
    const skipped = await skippedVideoCounts(experimentId, rows.map((row) => row.participantId));
    return rows.map((row) => ({ ...row, skippedVideoCount: skipped.get(row.participantId) ?? 0 }));
  },
  keyOf: (row) => [row.participantId],
  count: (experimentId) => prisma.researchExperimentUser.count({ where: { experimentId } }),
  probe: {
    table: 'ResearchExperimentUser',
    keys: ['participantId'],
    order: 'asc',
    size: sizeOf(['participantId', 'externalId', 'source', 'profile', 'algorithmId', 'assignmentSource', 'joinedAt', 'consentTextHash']),
  },
};

const INTERACTION_TEXT_COLUMNS = [
  'interactionId', 'participantId', 'videoId', 'eventType', 'rating', 'liked', 'watchTimeMs', 'algorithmId', 'rank',
  'recommendationSetId', 'recommendedVideoIds', 'recommendationLatencyMs', 'textFeedback', 'createdAt', 'source', 'metadata',
] as const;

const interactions: TableSource<Prisma.ResearchExperimentInteractionGetPayload<{}>> = {
  keyTypes: ['string'],
  fetch: (experimentId, after, take) => prisma.researchExperimentInteraction.findMany({
    where: { experimentId, ...(after1('interactionId', after) as Prisma.ResearchExperimentInteractionWhereInput) },
    orderBy: { interactionId: 'asc' },
    take,
  }),
  keyOf: (row) => [row.interactionId],
  count: (experimentId) => prisma.researchExperimentInteraction.count({ where: { experimentId } }),
  probe: {
    table: 'ResearchExperimentInteraction',
    keys: ['interactionId'],
    order: 'asc',
    size: sizeOf(INTERACTION_TEXT_COLUMNS),
  },
};

/**
 * The interactions of one source, newest first: the order of the
 * (experimentId, source, createdAt DESC, interactionId DESC) index, so every
 * page is one index range scan. `createdAt` is text (imported rows keep the
 * researcher's value); the `lte` bound lets the scan start at the cursor.
 */
function interactionsOfSource(source: InteractionSource): TableSource<Prisma.ResearchExperimentInteractionGetPayload<{}>> {
  return {
    keyTypes: ['string', 'string'],
    fetch: (experimentId, after, take) => prisma.researchExperimentInteraction.findMany({
      where: {
        experimentId,
        source,
        ...(after
          ? {
              createdAt: { lte: after[0] as string },
              OR: [{ createdAt: { lt: after[0] as string } }, { interactionId: { lt: after[1] as string } }],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { interactionId: 'desc' }],
      take,
    }),
    keyOf: (row) => [row.createdAt, row.interactionId],
    count: (experimentId) => prisma.researchExperimentInteraction.count({ where: { experimentId, source } }),
    probe: {
      table: 'ResearchExperimentInteraction',
      keys: ['createdAt', 'interactionId'],
      order: 'desc',
      size: sizeOf(INTERACTION_TEXT_COLUMNS),
      source,
    },
  };
}

const INTERACTIONS_BY_SOURCE = Object.fromEntries(
  INTERACTION_SOURCES.map((source) => [source, interactionsOfSource(source)]),
) as Record<InteractionSource, TableSource<Prisma.ResearchExperimentInteractionGetPayload<{}>>>;

const questionnaireResponses: TableSource<Prisma.ResearchExperimentQuestionnaireResponseGetPayload<{}>> = {
  keyTypes: ['string', 'string'],
  fetch: (experimentId, after, take) => prisma.researchExperimentQuestionnaireResponse.findMany({
    where: {
      experimentId,
      ...(after2('participantId', 'questionId', after, 'gt') as Prisma.ResearchExperimentQuestionnaireResponseWhereInput),
    },
    orderBy: [{ participantId: 'asc' }, { questionId: 'asc' }],
    take,
  }),
  keyOf: (row) => [row.participantId, row.questionId],
  count: (experimentId) => prisma.researchExperimentQuestionnaireResponse.count({ where: { experimentId } }),
  probe: {
    table: 'ResearchExperimentQuestionnaireResponse',
    keys: ['participantId', 'questionId'],
    order: 'asc',
    size: sizeOf(['participantId', 'questionId', 'questionText', 'questionType', 'answerText', 'submissionId']),
  },
};

const syntheticLlmCalls: TableSource<Prisma.ResearchExperimentSyntheticLlmCallGetPayload<{}>> = {
  keyTypes: ['date', 'string'],
  fetch: (experimentId, after, take) => prisma.researchExperimentSyntheticLlmCall.findMany({
    where: {
      experimentId,
      ...(after
        ? { OR: [{ createdAt: { gt: asDate(after[0]!) } }, { createdAt: asDate(after[0]!), callId: { gt: after[1] as string } }] }
        : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { callId: 'asc' }],
    take,
  }),
  keyOf: (row) => [row.createdAt.toISOString(), row.callId],
  count: (experimentId) => prisma.researchExperimentSyntheticLlmCall.count({ where: { experimentId } }),
  probe: {
    table: 'ResearchExperimentSyntheticLlmCall',
    keys: ['createdAt', 'callId'],
    order: 'asc',
    size: sizeOf([
      'callId', 'participantId', 'personaId', 'personaName', 'videoId', 'recommendationSetId', 'model', 'systemPrompt',
      'userPrompt', 'rawAnswer', 'error',
    ], ['parsedAnswer']),
  },
};

// Newest first, like the audit views.
const rankingEvents: TableSource<Prisma.ResearchExperimentRankingEventGetPayload<{}>> = {
  keyTypes: ['date', 'string'],
  fetch: (experimentId, after, take) => prisma.researchExperimentRankingEvent.findMany({
    where: {
      experimentId,
      ...(after
        ? { OR: [{ createdAt: { lt: asDate(after[0]!) } }, { createdAt: asDate(after[0]!), id: { lt: after[1] as string } }] }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
  }),
  keyOf: (row) => [row.createdAt.toISOString(), row.id],
  count: (experimentId) => prisma.researchExperimentRankingEvent.count({ where: { experimentId } }),
  probe: {
    table: 'ResearchExperimentRankingEvent',
    keys: ['createdAt', 'id'],
    order: 'desc',
    size: sizeOf(['id', 'participantId', 'algorithmId', 'slateId'], ['warnings']),
  },
};

const algorithms: TableSource<Prisma.ResearchExperimentAlgorithmGetPayload<{}>> = {
  keyTypes: ['string'],
  fetch: (experimentId, after, take) => prisma.researchExperimentAlgorithm.findMany({
    where: { experimentId, ...(after1('algorithmId', after) as Prisma.ResearchExperimentAlgorithmWhereInput) },
    orderBy: { algorithmId: 'asc' },
    take,
  }),
  keyOf: (row) => [row.algorithmId],
  count: (experimentId) => prisma.researchExperimentAlgorithm.count({ where: { experimentId } }),
  probe: {
    table: 'ResearchExperimentAlgorithm',
    keys: ['algorithmId'],
    order: 'asc',
    size: sizeOf(['algorithmId', 'label', 'source']),
  },
};

const feedbackQuestions: TableSource<Prisma.ResearchExperimentFeedbackQuestionGetPayload<{}>> = {
  keyTypes: ['number', 'string'],
  fetch: (experimentId, after, take) => prisma.researchExperimentFeedbackQuestion.findMany({
    where: {
      experimentId,
      ...(after2('position', 'questionId', after, 'gt') as Prisma.ResearchExperimentFeedbackQuestionWhereInput),
    },
    orderBy: [{ position: 'asc' }, { questionId: 'asc' }],
    take,
  }),
  keyOf: (row) => [row.position, row.questionId],
  count: (experimentId) => prisma.researchExperimentFeedbackQuestion.count({ where: { experimentId } }),
  probe: {
    table: 'ResearchExperimentFeedbackQuestion',
    keys: ['position', 'questionId'],
    order: 'asc',
    size: sizeOf(['questionId', 'text', 'type']),
  },
};

// ---- shared order (REVIEW-1B risk 5) ------------------------------------------
//
// A shared dataset shows pseudonyms, so its rows must not come in the order of
// the raw ids (someone who knows most raw ids could map pseudonyms by rank).
// Shared users, interactions and questionnaire responses are ordered by a
// keyed hash of the raw id instead: md5(salt || id), the salt an HMAC of the
// data key (DATA_KEY_SECRET) over the experiment and its incarnation (`dataEpoch`), so the
// order is unpredictable and differs between incarnations. The raw id stays
// the (sealed) tie-break. Each page scans the experiment's rows (no index on
// the hash): shared reads are rate-limited and tables hold ≤ a few 100 000 rows.

function sharedOrderSalt(experimentId: string, dataEpoch: string): string {
  // Hex only, so it is inlined into SQL as a plain literal.
  return createHmac('sha256', dataKey('research-shared-order-v1')).update(`${experimentId}:${dataEpoch}`).digest('hex');
}

function orderHash(salt: string, id: string): string {
  return createHash('md5').update(`${salt}${id}`, 'utf8').digest('hex');
}

function hashedKeyset(keySql: readonly string[], after: KeyValue[] | null): Prisma.Sql {
  if (!after) return Prisma.empty;
  return Prisma.sql`AND (${Prisma.raw(keySql.join(', '))}) > (${Prisma.join(after.map((value) => Prisma.sql`${String(value)}`))})`;
}

function sharedOrderSources(experimentId: string, dataEpoch: string): Partial<Record<ResearchTable, AnySource>> {
  const salt = sharedOrderSalt(experimentId, dataEpoch);
  const hashOf = (column: string) => `md5('${salt}' || "${column}")`;
  const usersKeys = [hashOf('participantId'), '"participantId"'];
  const sharedUsers: TableSource<UserTableRow> = {
    keyTypes: ['string', 'string'],
    fetch: async (id, after, take) => {
      const rows = await prisma.$queryRaw<Array<Prisma.ResearchExperimentUserGetPayload<{}>>>`
        SELECT * FROM "ResearchExperimentUser"
        WHERE "experimentId" = ${id} ${hashedKeyset(usersKeys, after)}
        ORDER BY ${Prisma.raw(usersKeys.join(', '))}
        LIMIT ${take}`;
      const skipped = await skippedVideoCounts(id, rows.map((row) => row.participantId));
      return rows.map((row) => ({ ...row, skippedVideoCount: skipped.get(row.participantId) ?? 0 }));
    },
    keyOf: (row) => [orderHash(salt, row.participantId), row.participantId],
    count: users.count,
    probe: { ...users.probe, keys: ['participantId', 'participantId'], keySql: usersKeys },
  };
  const interactionKeys = [hashOf('interactionId'), '"interactionId"'];
  const sharedInteractions: TableSource<Prisma.ResearchExperimentInteractionGetPayload<{}>> = {
    keyTypes: ['string', 'string'],
    fetch: (id, after, take) => prisma.$queryRaw<Array<Prisma.ResearchExperimentInteractionGetPayload<{}>>>`
      SELECT * FROM "ResearchExperimentInteraction"
      WHERE "experimentId" = ${id} ${hashedKeyset(interactionKeys, after)}
      ORDER BY ${Prisma.raw(interactionKeys.join(', '))}
      LIMIT ${take}`,
    keyOf: (row) => [orderHash(salt, row.interactionId), row.interactionId],
    count: interactions.count,
    probe: { ...interactions.probe, keys: ['interactionId', 'interactionId'], keySql: interactionKeys },
  };
  const responseKeys = [hashOf('participantId'), '"participantId"', '"questionId"'];
  const sharedResponses: TableSource<Prisma.ResearchExperimentQuestionnaireResponseGetPayload<{}>> = {
    keyTypes: ['string', 'string', 'string'],
    fetch: (id, after, take) => prisma.$queryRaw<Array<Prisma.ResearchExperimentQuestionnaireResponseGetPayload<{}>>>`
      SELECT * FROM "ResearchExperimentQuestionnaireResponse"
      WHERE "experimentId" = ${id} ${hashedKeyset(responseKeys, after)}
      ORDER BY ${Prisma.raw(responseKeys.join(', '))}
      LIMIT ${take}`,
    keyOf: (row) => [orderHash(salt, row.participantId), row.participantId, row.questionId],
    count: questionnaireResponses.count,
    probe: {
      ...questionnaireResponses.probe,
      keys: ['participantId', 'participantId', 'questionId'],
      keySql: responseKeys,
    },
  };
  return { users: sharedUsers, interactions: sharedInteractions, questionnaireResponses: sharedResponses };
}

/** Any table's source: rows are opaque outside their own serializer. */
interface AnySource {
  keyTypes: ReadonlyArray<'string' | 'number' | 'date'>;
  fetch(experimentId: string, after: KeyValue[] | null, take: number): Promise<unknown[]>;
  keyOf(row: never): KeyValue[];
  count(experimentId: string): Promise<number>;
  probe: SizeProbe;
}

const SOURCES: Record<ResearchTable, AnySource> = {
  videos,
  users,
  interactions,
  questionnaireResponses,
  syntheticLlmCalls,
  rankingEvents,
  algorithms,
  feedbackQuestions,
};

/** Optional narrowing of a table read (`?source=`, interactions only). */
export interface TableFilter {
  source?: InteractionSource | undefined;
}

/** The rows a read covers (a cursor only resumes the same view). */
interface TableView {
  table: ResearchTable;
  /** The interaction source filter, or null. */
  filter: InteractionSource | null;
  source: AnySource;
}

/** The incarnation whose shared order a read uses (shared datasets only). */
export interface SharedOrder {
  experimentId: string;
  dataEpoch: string;
}

function tableView(table: ResearchTable, filter: TableFilter = {}, shared: SharedOrder | null = null): TableView {
  if (filter.source === undefined) {
    const hashed = shared ? sharedOrderSources(shared.experimentId, shared.dataEpoch)[table] : undefined;
    return { table, filter: null, source: hashed ?? SOURCES[table] };
  }
  if (table !== 'interactions') throw badRequest(`source: ${SOURCE_FILTER_TABLE_MESSAGE}`);
  return { table, filter: filter.source, source: INTERACTIONS_BY_SOURCE[filter.source] };
}

/**
 * How many of the next rows (at most `take`) fit `budget` bytes — always at
 * least one when a row exists — and whether rows remain after them. One
 * index-ordered query on the same keyset as `fetch`, returning only sizes.
 */
async function rowsWithinBudget(
  view: TableView,
  experimentId: string,
  after: KeyValue[] | null,
  take: number,
  budget: number,
): Promise<{ fit: number; more: boolean }> {
  const { probe, keyTypes } = view.source;
  const keySql = probe.keySql ?? probe.keys.map((key) => `"${key}"`);
  const keys = Prisma.raw(keySql.join(', '));
  const direction = Prisma.raw(probe.order === 'asc' ? 'ASC' : 'DESC');
  const orderBy = Prisma.join(keySql.map((key) => Prisma.sql`${Prisma.raw(key)} ${direction}`));
  const bound = after
    ? Prisma.sql`AND (${keys}) ${Prisma.raw(probe.order === 'asc' ? '>' : '<')} (${Prisma.join(after.map((value, index) =>
        keyTypes[index] === 'date' ? Prisma.sql`${String(value)}::timestamp(3)` : Prisma.sql`${value}`))})`
    : Prisma.empty;
  const sourceFilter = probe.source ? Prisma.sql`AND "source" = ${probe.source}` : Prisma.empty;
  const rows = await prisma.$queryRaw<Array<{ size: number }>>`
    SELECT (${Prisma.raw(probe.size)})::float8 AS "size"
    FROM ${Prisma.raw(`"${probe.table}"`)}
    WHERE "experimentId" = ${experimentId} ${sourceFilter} ${bound}
    ORDER BY ${orderBy}
    LIMIT ${take + 1}`;
  let fit = 0;
  let used = 0;
  for (const row of rows.slice(0, take)) {
    if (fit > 0 && used + row.size > budget) break;
    used += row.size;
    fit += 1;
  }
  return { fit, more: rows.length > fit };
}

/** CSV header of every table, in the order of its JSON rows. */
export const OWNER_TABLE_COLUMNS: Record<ResearchTable, readonly string[]> = {
  videos: [
    'experimentId', 'videoId', 'source', 'sourceId', 'title', 'url', 'providerUrl', 'thumbnailUrl', 'description',
    'channelTitle', 'publishedAt', 'durationSeconds', 'viewCount', 'likeCount', 'commentCount', 'tags', 'metadataJson',
    'enrichmentStatus', 'enrichedAt', 'enrichmentError', 'datasetName', 'position', 'playable', 'inDataset',
  ],
  users: [
    'experimentId', 'userId', 'externalId', 'source', 'profile', 'contactAgain', 'algorithmId', 'assignmentSource', 'joinedAt',
    'consentedAt', 'consentTextHash', 'skippedVideoCount',
  ],
  interactions: [
    'experimentId', 'interactionId', 'userId', 'videoId', 'eventType', 'rating', 'liked', 'watchTimeMs', 'algorithmId',
    'rank', 'recommendationSetId', 'recommendedVideoIds', 'recommendationLatencyMs', 'textFeedback', 'createdAt',
    'source', 'metadata',
  ],
  questionnaireResponses: [
    'experimentId', 'participantId', 'questionId', 'questionText', 'questionType', 'answerText', 'answerValue',
    'submissionId', 'submittedAt',
  ],
  syntheticLlmCalls: [
    'experimentId', 'callId', 'participantId', 'personaId', 'personaName', 'personaRun', 'callType', 'phase', 'sequence',
    'attempt', 'videoId', 'recommendationSetId', 'model', 'systemPrompt', 'userPrompt', 'rawAnswer', 'parsedAnswer',
    'status', 'error', 'latencyMs', 'resultStatus', 'createdAt',
  ],
  rankingEvents: [
    'id', 'experimentId', 'participantId', 'algorithmId', 'outcome', 'reason', 'warnings', 'candidateCount',
    'returnedCount', 'latencyMs', 'source', 'slateId', 'createdAt',
  ],
  algorithms: ['experimentId', 'algorithmId', 'label', 'source', 'shared', 'trainBeforeStart', 'warmupInteractions'],
  feedbackQuestions: ['experimentId', 'questionId', 'text', 'type', 'position'],
};

export const SHARED_TABLE_COLUMNS: Record<SharedResearchTable, readonly string[]> = {
  videos: OWNER_TABLE_COLUMNS.videos,
  users: OWNER_TABLE_COLUMNS.users.filter((column) => column !== 'externalId'),
  interactions: OWNER_TABLE_COLUMNS.interactions,
  questionnaireResponses: OWNER_TABLE_COLUMNS.questionnaireResponses,
  algorithms: OWNER_TABLE_COLUMNS.algorithms,
  feedbackQuestions: OWNER_TABLE_COLUMNS.feedbackQuestions,
};

export type RowSerializer = (row: never) => Row;

/** Owner row shapes: today's database table rows. */
export function ownerRowSerializer(table: ResearchTable): (row: never) => Row {
  switch (table) {
    case 'videos': return videoRowPayload as RowSerializer;
    case 'users': return userRowPayload as RowSerializer;
    case 'interactions': return interactionRowPayload as RowSerializer;
    case 'questionnaireResponses': return questionnaireResponsePayload as RowSerializer;
    case 'syntheticLlmCalls': return syntheticLlmCallPayload as RowSerializer;
    case 'rankingEvents': return toRankingEventPayload as RowSerializer;
    case 'algorithms': return algorithmRowPayload as RowSerializer;
    case 'feedbackQuestions': return feedbackQuestionPayload as RowSerializer;
  }
}

/** Shared (public) row shapes: explicit allow-lists with stable pseudonyms. */
export function sharedRowSerializer(table: SharedResearchTable, experiment: { id: string; dataEpoch: string }): (row: never) => Row {
  const pseudonym = sharedPseudonymizer(experiment);
  switch (table) {
    case 'videos': return sharedVideoRow as RowSerializer;
    case 'users': return ((row: Parameters<typeof sharedUserRow>[0]) => sharedUserRow(row, pseudonym)) as RowSerializer;
    case 'interactions':
      return ((row: Parameters<typeof sharedInteractionRow>[0]) => sharedInteractionRow(row, pseudonym)) as RowSerializer;
    case 'questionnaireResponses':
      return ((row: Parameters<typeof sharedQuestionnaireRow>[0]) => sharedQuestionnaireRow(row, pseudonym)) as RowSerializer;
    case 'algorithms': return algorithmRowPayload as RowSerializer;
    case 'feedbackQuestions': return feedbackQuestionPayload as RowSerializer;
  }
}

// ---- cursors ------------------------------------------------------------------

// A cursor carries the raw keyset values of the last row (participant and
// interaction ids among them), which shared datasets only ever show
// pseudonymized: cursors are sealed (AES-256-GCM, key derived from the server
// secret) so they are opaque and cannot be forged. Every replica shares the
// secret, so a cursor resumes anywhere.
//
// A cursor is also bound to the exact read it came from — experiment id and
// incarnation (`dataEpoch`, so a recreated id does not match), scope (the
// owner's tables or the shared dataset), table and source filter — and is
// refused (400) anywhere else. Otherwise a cursor from one experiment,
// replayed on another experiment's keyset, would compare the raw ids it seals
// with that experiment's rows: an ordering oracle that de-anonymizes shared
// datasets (REVIEW-1 H1).
const CURSOR_IV_BYTES = 12;
const CURSOR_TAG_BYTES = 16;

/** Whose view of an experiment's tables a read is. */
export type TableScope = 'owner' | 'shared';

/** The experiment (and incarnation) and scope a read serves. */
export interface TableTarget {
  experimentId: string;
  dataEpoch: string;
  scope: TableScope;
}

interface SealedCursor {
  e: string;
  d: string;
  s: TableScope;
  t: ResearchTable;
  f: InteractionSource | null;
  k: KeyValue[];
}

function cursorKey(): Buffer {
  // Cursors seal raw row ids (a shared dataset's tie-break): the data key, not the session secret.
  return dataKey('research-table-cursor-v2');
}

function encodeTableCursor(target: TableTarget, view: TableView, key: KeyValue[]): string {
  const payload: SealedCursor = {
    e: target.experimentId,
    d: target.dataEpoch,
    s: target.scope,
    t: view.table,
    f: view.filter,
    k: key,
  };
  const iv = randomBytes(CURSOR_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', cursorKey(), iv);
  const sealed = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
}

function openTableCursor(raw: string): string {
  const bytes = Buffer.from(raw, 'base64url');
  if (bytes.length <= CURSOR_IV_BYTES + CURSOR_TAG_BYTES) throw new Error('short');
  const decipher = createDecipheriv('aes-256-gcm', cursorKey(), bytes.subarray(0, CURSOR_IV_BYTES));
  decipher.setAuthTag(bytes.subarray(CURSOR_IV_BYTES, CURSOR_IV_BYTES + CURSOR_TAG_BYTES));
  return Buffer.concat([decipher.update(bytes.subarray(CURSOR_IV_BYTES + CURSOR_TAG_BYTES)), decipher.final()]).toString('utf8');
}

function decodeTableCursor(target: TableTarget, view: TableView, raw: string | undefined): KeyValue[] | null {
  if (!raw) return null;
  const types = view.source.keyTypes;
  try {
    const parsed = JSON.parse(openTableCursor(raw)) as Partial<Record<keyof SealedCursor, unknown>>;
    if (
      parsed.e !== target.experimentId
      || parsed.d !== target.dataEpoch
      || parsed.s !== target.scope
      || parsed.t !== view.table
      || parsed.f !== view.filter
    ) {
      throw new Error('foreign');
    }
    if (!Array.isArray(parsed.k) || parsed.k.length !== types.length) throw new Error('shape');
    return parsed.k.map((value, index) => {
      const type = types[index];
      if (type === 'number') {
        if (typeof value !== 'number' || !Number.isInteger(value) || Math.abs(value) > 2_147_483_647) throw new Error('number');
        return value;
      }
      if (typeof value !== 'string' || value.length > 1_000) throw new Error('string');
      if (type === 'date' && Number.isNaN(new Date(value).getTime())) throw new Error('date');
      return value;
    });
  } catch {
    throw badRequest('Invalid cursor');
  }
}

export interface TablePage {
  items: Row[];
  nextCursor: string | null;
  total: number;
}

/**
 * One keyset page of at most `limit` rows and about TABLE_PAGE_BYTES (at
 * least one row); `total` counts the rows of the (filtered) view. The cursor
 * must come from the same target and view.
 */
export async function readTablePage(
  table: ResearchTable,
  target: TableTarget,
  options: { limit: number; cursor?: string; serialize: (row: never) => Row; filter?: TableFilter; pageBytes?: number },
): Promise<TablePage> {
  const view = tableView(table, options.filter, target.scope === 'shared' ? target : null);
  const after = decodeTableCursor(target, view, options.cursor);
  const [window, total] = await Promise.all([
    rowsWithinBudget(view, target.experimentId, after, options.limit, options.pageBytes ?? TABLE_PAGE_BYTES),
    view.source.count(target.experimentId),
  ]);
  const page = window.fit > 0 ? await view.source.fetch(target.experimentId, after, window.fit) : [];
  const last = page.at(-1);
  return {
    items: page.map((row) => options.serialize(row as never)),
    nextCursor: window.more && last ? encodeTableCursor(target, view, view.source.keyOf(last as never)) : null,
    total,
  };
}

export function countTable(table: ResearchTable, experimentId: string): Promise<number> {
  return SOURCES[table].count(experimentId);
}

/**
 * Every row of a table (or filtered view) in keyset order, one batch of at
 * most EXPORT_BATCH_SIZE rows and about `batchBytes` at a time (at least one
 * row), so memory stays bounded whatever the rows hold.
 */
export async function* tableRows(
  table: ResearchTable,
  experimentId: string,
  serialize: (row: never) => Row,
  filter: TableFilter = {},
  batchBytes = EXPORT_BATCH_BYTES,
  shared: SharedOrder | null = null,
): AsyncGenerator<Row[]> {
  const view = tableView(table, filter, shared);
  let after: KeyValue[] | null = null;
  for (;;) {
    const window = await rowsWithinBudget(view, experimentId, after, EXPORT_BATCH_SIZE, batchBytes);
    if (window.fit === 0) return;
    const rows = await view.source.fetch(experimentId, after, window.fit);
    if (rows.length === 0) return;
    yield rows.map((row) => serialize(row as never));
    if (!window.more) return;
    after = view.source.keyOf(rows.at(-1) as never);
  }
}

// ---- export encodings -----------------------------------------------------------

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/**
 * One CSV cell (RFC 4180): quoted when it holds a comma, quote, CR or LF;
 * cells a spreadsheet would run as a formula (= + - @ TAB CR first) are
 * prefixed with an apostrophe.
 */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : typeof value === 'string' ? value : String(value);
  if (FORMULA_PREFIX.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csvLine(columns: readonly string[], row: Row): string {
  return `${columns.map((column) => csvCell(row[column])).join(',')}\r\n`;
}

/** Joins encoded rows into chunks of about EXPORT_CHUNK_CHARS (the stream flushes each chunk). */
function* boundedChunks(parts: Iterable<string>): Generator<string> {
  let buffer: string[] = [];
  let size = 0;
  for (const part of parts) {
    buffer.push(part);
    size += part.length;
    if (size >= EXPORT_CHUNK_CHARS) {
      yield buffer.join('');
      buffer = [];
      size = 0;
    }
  }
  if (buffer.length > 0) yield buffer.join('');
}

/** A CSV export: UTF-8 BOM, header line, CRLF rows. */
export async function* csvChunks(columns: readonly string[], batches: AsyncIterable<Row[]>): AsyncGenerator<string> {
  yield `﻿${columns.map(csvCell).join(',')}\r\n`;
  for await (const rows of batches) yield* boundedChunks(rows.map((row) => csvLine(columns, row)));
}

/** A JSON array streamed batch by batch. */
export async function* jsonArrayChunks(batches: AsyncIterable<Row[]>): AsyncGenerator<string> {
  yield '[';
  let first = true;
  for await (const rows of batches) {
    if (rows.length === 0) continue;
    yield* boundedChunks(rows.map((row, index) => `${first && index === 0 ? '' : ','}${JSON.stringify(row)}`));
    first = false;
  }
  yield ']';
}

/** `meta.format` and `meta.exportFormatVersion` of the whole-study JSON export (docs/CODEBOOK.md "meta"). */
export const STUDY_EXPORT_FORMAT = 'yourexperimenthub-study-export';
export const STUDY_EXPORT_FORMAT_VERSION = 1;

/**
 * The provenance block of a whole-study JSON export (docs/CODEBOOK.md
 * "meta"): what produced the file, when, from which incarnation and save of
 * the study, and where its columns are documented. A shared dataset's never
 * names the study code (a participant credential), nor the platform's
 * version and commit (the deployed build is the operator's business, not
 * every researcher's).
 */
export function studyExportMeta(
  scope: TableScope,
  experiment: { id: string; code: string; dataEpoch: string; syncVersion: number },
  generatedAt: Date,
) {
  return {
    format: STUDY_EXPORT_FORMAT,
    exportFormatVersion: STUDY_EXPORT_FORMAT_VERSION,
    scope,
    generatedAt: generatedAt.toISOString(),
    studyId: experiment.id,
    studyCode: scope === 'owner' ? experiment.code : '',
    dataEpoch: experiment.dataEpoch,
    syncVersion: experiment.syncVersion,
    appVersion: scope === 'owner' ? APP_VERSION.version : '',
    appCommit: scope === 'owner' ? APP_VERSION.commit : '',
    codebook: `${config.PUBLIC_APP_URL.replace(/\/+$/, '')}/guide/codebook`,
  };
}

/** `{ "meta": …, "experiment": …, "tables": { name: [...] } }` streamed table by table. */
export async function* studyJsonChunks(
  meta: unknown,
  experiment: unknown,
  tables: ReadonlyArray<{ name: string; batches: () => AsyncIterable<Row[]> }>,
): AsyncGenerator<string> {
  yield `{"meta":${JSON.stringify(meta)},"experiment":${JSON.stringify(experiment)},"tables":{`;
  for (const [index, table] of tables.entries()) {
    yield `${index === 0 ? '' : ','}${JSON.stringify(table.name)}:`;
    yield* jsonArrayChunks(table.batches());
  }
  yield '}}';
}

export function exportStream(chunks: AsyncIterable<string>): Readable {
  return Readable.from(chunks, { objectMode: false });
}

/** The UTC time of an export as it appears in its file name: `20261001T143005Z`. */
export function exportFileTimestamp(at: Date): string {
  return at.toISOString().replace(/\.\d{3}Z$/, 'Z').replaceAll('-', '').replaceAll(':', '');
}

export function attachmentName(parts: string[], extension: 'csv' | 'json'): string {
  const base = parts.map((part) => part.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 80)).filter(Boolean).join('-') || 'export';
  return `${base}.${extension}`;
}
