import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../../config.js';

export const MAX_PYTHON_FILTER_CODE_LENGTH = 50_000;
export const MAX_FILTER_VALIDATION_SAMPLES = 20;
export const MAX_EXPERIMENT_RANK_CANDIDATES = 500;
export const MAX_EXPERIMENT_RANK_INTERACTIONS = 25_000;
export const MAX_PYTHON_REQUEST_BODY_BYTES = 8 * 1024 * 1024;
export const MAX_PYTHON_RESPONSE_BODY_BYTES = 2 * 1024 * 1024;

const BoundedScalarSchema = z.union([
  z.string().max(10_000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

// One nesting level for tabular sample context values (the editor preview
// sends bounded interactions/candidates rows); rows hold scalars only.
const BoundedRowSchema = z
  .record(z.string().min(1).max(80), z.union([BoundedScalarSchema, z.array(BoundedScalarSchema).max(100)]))
  .superRefine((value, ctx) => {
    if (Object.keys(value).length > 100) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'At most 100 fields are allowed' });
    }
  });

const BoundedValueSchema = z.union([
  BoundedScalarSchema,
  z.array(BoundedScalarSchema).max(100),
  z.array(BoundedRowSchema).max(100),
]);

const BoundedRecordSchema = z
  .record(z.string().min(1).max(80), BoundedValueSchema)
  .superRefine((value, ctx) => {
    if (Object.keys(value).length > 100) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'At most 100 fields are allowed' });
    }
  });

export const PythonFilterStageSchema = z.enum(['pre', 'post', 'algorithm']);

export const PythonFilterValidationSampleSchema = z.object({
  id: z.string().min(1).max(120),
  candidate: BoundedRecordSchema,
  context: BoundedRecordSchema,
}).strict();

export const PythonFilterValidationRequestSchema = z.object({
  stage: PythonFilterStageSchema,
  source: z.string().min(1).max(MAX_PYTHON_FILTER_CODE_LENGTH),
  samples: z.array(PythonFilterValidationSampleSchema).max(MAX_FILTER_VALIDATION_SAMPLES).default([]),
}).strict().superRefine((request, ctx) => {
  const ids = new Set(request.samples.map((sample) => sample.id));
  if (ids.size !== request.samples.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['samples'], message: 'Sample IDs must be unique' });
  }
});

const PythonFilterValidationResultSchema = z.object({
  id: z.string().min(1).max(120),
  value: z.union([z.boolean(), z.number().finite()]).optional(),
  error: z.string().min(1).max(2_000).optional(),
}).strict().superRefine((result, ctx) => {
  if ((result.value === undefined) === (result.error === undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'A validation sample result requires exactly one of value or error',
    });
  }
});

export const PythonFilterValidationResponseSchema = z.object({
  valid: z.boolean(),
  error: z.string().min(1).max(2_000).optional(),
  results: z.array(PythonFilterValidationResultSchema).max(MAX_FILTER_VALIDATION_SAMPLES).optional(),
}).strict().superRefine((result, ctx) => {
  if (result.valid && result.error !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'A valid filter cannot include an error' });
  }
  if (!result.valid && result.error === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'An invalid filter requires an error' });
  }
});

const PreFilterMethodSchema = z.enum([
  'exclude-seen',
  'exclude-disliked',
  'recent-content',
  'minimum-engagement',
  'preferred-tags',
]);

const PostFilterMethodSchema = z.enum([
  'mmr-diversity',
  'novelty',
  'serendipity',
  'provider-fairness',
  'freshness',
]);

const PythonCustomComponentSchema = z.object({
  name: z.string().trim().min(1).max(160),
  source: z.string().min(1).max(MAX_PYTHON_FILTER_CODE_LENGTH),
}).strict();

export const PythonExperimentCandidateSchema = z.object({
  videoId: z.string().min(1).max(500),
  title: z.string().max(1_000),
  description: z.string().max(10_000),
  tags: z.array(z.string().max(100)).max(100),
  providerId: z.string().max(1_000),
  publishedAt: z.string().max(80),
  viewCount: z.number().finite().nonnegative(),
  likeCount: z.number().finite().nonnegative(),
  dislikeCount: z.number().finite().nonnegative(),
  commentCount: z.number().finite().nonnegative(),
  position: z.number().int().min(1).max(MAX_EXPERIMENT_RANK_CANDIDATES),
  hasEngagementData: z.boolean(),
}).strict();

export const PythonExperimentInteractionSchema = z.object({
  userId: z.string().max(500),
  videoId: z.string().max(500),
  eventType: z.string().max(120),
  rating: z.string().max(120),
  liked: z.string().max(120),
  watchTimeMs: z.string().max(120),
  createdAt: z.string().max(80),
  metadata: z.string().max(10_000),
}).strict();

/**
 * Everything a ranking request carries except its interaction history, which
 * travels through the dataset protocol (see `rankExperimentWithPython`).
 */
export const PythonExperimentRankingRequestSchema = z.object({
  /** The experiment owner: the recommender scopes its dataset cache by it (REVIEW-2 C-3). */
  tenantId: z.string().min(1).max(200),
  experimentId: z.string().min(1).max(120),
  participantId: z.string().min(1).max(500),
  algorithmId: z.string().min(1).max(160),
  sourceVideoId: z.string().min(1).max(500).optional(),
  limit: z.number().int().min(1).max(MAX_EXPERIMENT_RANK_CANDIDATES),
  preFilterMethods: z.array(PreFilterMethodSchema).max(5),
  postFilterMethods: z.array(PostFilterMethodSchema).max(5),
  customAlgorithm: PythonCustomComponentSchema.nullable(),
  customPreFilter: PythonCustomComponentSchema.nullable(),
  customPostFilter: PythonCustomComponentSchema.nullable(),
  candidates: z.array(PythonExperimentCandidateSchema).min(1).max(MAX_EXPERIMENT_RANK_CANDIDATES),
}).strict();

export const PythonRankedItemSchema = z.object({
  videoId: z.string().min(1).max(500),
  score: z.number().finite().optional(),
  reason: z.string().max(500).optional(),
}).strict();

export const PythonExperimentRankingResponseSchema = z.object({
  items: z.array(PythonRankedItemSchema).max(MAX_EXPERIMENT_RANK_CANDIDATES),
  warnings: z.array(z.string().min(1).max(500)).max(20).optional(),
}).strict();

export type PythonFilterValidationRequest = z.infer<typeof PythonFilterValidationRequestSchema>;
export type PythonFilterValidationResponse = z.infer<typeof PythonFilterValidationResponseSchema>;
export type PythonExperimentCandidate = z.infer<typeof PythonExperimentCandidateSchema>;
export type PythonExperimentInteraction = z.infer<typeof PythonExperimentInteractionSchema>;
export type PythonExperimentRankingRequest = z.infer<typeof PythonExperimentRankingRequestSchema>;
export type PythonExperimentRankingResponse = z.infer<typeof PythonExperimentRankingResponseSchema>;
export type PythonRankedItem = z.infer<typeof PythonRankedItemSchema>;

export class PythonRecommenderClientError extends Error {
  constructor(
    public readonly kind: 'not-configured' | 'unavailable' | 'busy' | 'dataset-cold' | 'invalid-request' | 'invalid-response',
    message: string,
    public readonly requestId?: string,
    /** Suggested wait before retrying (from Retry-After), only for `busy`. */
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'PythonRecommenderClientError';
  }
}

/** The recommender refused the call because its global concurrency slots were taken (503 RECOMMENDER_BUSY). */
export function isRecommenderBusyError(error: unknown): error is PythonRecommenderClientError {
  return error instanceof PythonRecommenderClientError && error.kind === 'busy';
}

export interface PythonClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function recommenderEndpoint(path: string, baseUrl: string): string {
  if (!baseUrl.trim()) {
    throw new PythonRecommenderClientError('not-configured', 'The Python recommender service is not configured');
  }
  try {
    return new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
  } catch {
    throw new PythonRecommenderClientError('not-configured', 'The Python recommender service URL is invalid');
  }
}

async function readBoundedResponseText(response: Response, requestId: string): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length');
  const contentLength = contentLengthHeader && /^\d+$/.test(contentLengthHeader)
    ? Number(contentLengthHeader)
    : null;
  if (contentLength !== null && contentLength > MAX_PYTHON_RESPONSE_BODY_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new PythonRecommenderClientError(
      'invalid-response',
      `The Python recommender response exceeds the ${MAX_PYTHON_RESPONSE_BODY_BYTES}-byte limit (request ${requestId})`,
      requestId,
    );
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PYTHON_RESPONSE_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new PythonRecommenderClientError(
          'invalid-response',
          `The Python recommender response exceeds the ${MAX_PYTHON_RESPONSE_BODY_BYTES}-byte limit (request ${requestId})`,
          requestId,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function postToPython<TRequest, TResponse>(input: {
  path: string;
  /** The request object, or its already-serialized JSON body. */
  payload: TRequest | { serializedBody: string };
  responseSchema: z.ZodType<TResponse>;
  options?: PythonClientOptions;
}): Promise<TResponse> {
  const baseUrl = input.options?.baseUrl ?? config.RECOMMENDER_URL;
  const timeoutMs = input.options?.timeoutMs ?? config.RESEARCH_PYTHON_TIMEOUT_MS;
  const fetchImpl = input.options?.fetchImpl ?? fetch;
  const url = recommenderEndpoint(input.path, baseUrl);
  const serialized = input.payload as { serializedBody?: unknown };
  const body = typeof serialized.serializedBody === 'string' ? serialized.serializedBody : JSON.stringify(input.payload);
  if (Buffer.byteLength(body, 'utf8') > MAX_PYTHON_REQUEST_BODY_BYTES) {
    throw new PythonRecommenderClientError(
      'invalid-request',
      'The Python recommender request exceeds the internal payload limit',
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const requestId = randomUUID();

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Request-ID': requestId },
      body,
      signal: controller.signal,
    });
    const responseRequestId = response.headers.get('x-request-id') ?? requestId;
    const responseText = await readBoundedResponseText(response, responseRequestId);
    if (!response.ok) {
      let detail = '';
      let code = '';
      try {
        const raw = JSON.parse(responseText) as { error?: { message?: unknown; code?: unknown } };
        if (typeof raw.error?.message === 'string') detail = `: ${raw.error.message.slice(0, 500)}`;
        if (typeof raw.error?.code === 'string') code = raw.error.code;
      } catch { /* preserve the status-only diagnostic */ }
      if (response.status === 409 && code === 'DATASET_COLD') {
        throw new PythonRecommenderClientError(
          'dataset-cold',
          `The Python recommender does not hold this dataset (request ${responseRequestId})`,
          responseRequestId,
        );
      }
      if (response.status === 503 && code === 'RECOMMENDER_BUSY') {
        const retryAfterSeconds = Number(response.headers.get('retry-after'));
        throw new PythonRecommenderClientError(
          'busy',
          `The Python recommender is busy${detail} (request ${responseRequestId})`,
          responseRequestId,
          Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
            ? Math.min(60_000, Math.ceil(retryAfterSeconds * 1_000))
            : undefined,
        );
      }
      throw new PythonRecommenderClientError(
        'unavailable',
        `The Python recommender returned HTTP ${response.status}${detail} (request ${responseRequestId})`,
        responseRequestId,
      );
    }

    let raw: unknown;
    try {
      raw = JSON.parse(responseText);
    } catch {
      throw new PythonRecommenderClientError(
        'invalid-response',
        `The Python recommender returned invalid JSON (request ${responseRequestId})`,
        responseRequestId,
      );
    }
    const parsed = input.responseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new PythonRecommenderClientError(
        'invalid-response',
        `The Python recommender returned an invalid response: ${parsed.error.issues[0]?.message ?? 'unknown error'} (request ${responseRequestId})`,
        responseRequestId,
      );
    }
    return parsed.data;
  } catch (error) {
    if (error instanceof PythonRecommenderClientError) throw error;
    const message = error instanceof Error && error.name === 'AbortError'
      ? `The Python recommender request timed out (request ${requestId})`
      : `The Python recommender could not be reached (request ${requestId})`;
    throw new PythonRecommenderClientError('unavailable', message, requestId);
  } finally {
    clearTimeout(timer);
  }
}

export async function validatePythonFilter(
  request: PythonFilterValidationRequest,
  options?: PythonClientOptions,
): Promise<PythonFilterValidationResponse> {
  const payload = PythonFilterValidationRequestSchema.parse(request);
  return postToPython({
    path: '/filters/validate',
    payload,
    responseSchema: PythonFilterValidationResponseSchema,
    options,
  });
}

/** Interactions already serialized as JSON array elements (comma-joined, no brackets). */
export interface SerializedInteractions {
  json: string;
  count: number;
  /** Start offset of each element in `json` (lets the newest rows be sliced without re-parsing). */
  offsets: number[];
}

/** Serializes interaction rows (every field is already bounded) as `SerializedInteractions`. */
export function serializeInteractions(rows: readonly PythonExperimentInteraction[]): SerializedInteractions {
  const parts: string[] = new Array(rows.length);
  const offsets: number[] = new Array(rows.length);
  let offset = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const part = JSON.stringify(rows[index]);
    parts[index] = part;
    offsets[index] = offset;
    offset += part.length + 1;
  }
  return { json: parts.join(','), count: rows.length, offsets };
}

/** The newest `count` elements (all when `count` >= the total). */
export function newestSerialized(rows: SerializedInteractions, count: number): SerializedInteractions {
  const take = Math.max(0, Math.min(count, rows.count));
  if (take === rows.count) return rows;
  if (take === 0) return { json: '', count: 0, offsets: [] };
  const start = rows.offsets[rows.count - take]!;
  return { json: rows.json.slice(start), count: take, offsets: rows.offsets.slice(rows.count - take).map((value) => value - start) };
}

/**
 * The newest elements (at most `maxCount`) whose comma-joined JSON takes at
 * most `maxBytes` UTF-8 bytes — the size limits are in bytes, and a row's
 * metadata can make it several KB (or 3 bytes per character). Walks from the
 * newest row and stops at the first that does not fit, so the result is a
 * contiguous newest window.
 */
export function newestSerializedWithin(rows: SerializedInteractions, maxCount: number, maxBytes: number): SerializedInteractions {
  const limit = Math.max(0, Math.min(maxCount, rows.count));
  let take = 0;
  let bytes = 0;
  for (let index = rows.count - 1; index >= rows.count - limit; index -= 1) {
    const start = rows.offsets[index]!;
    const end = index + 1 < rows.count ? rows.offsets[index + 1]! - 1 : rows.json.length;
    const size = Buffer.byteLength(rows.json.slice(start, end), 'utf8') + (take > 0 ? 1 : 0);
    if (bytes + size > maxBytes) break;
    bytes += size;
    take += 1;
  }
  return newestSerialized(rows, take);
}

/**
 * The interaction history of one ranking, split for the recommender's
 * dataset protocol: the researcher-imported history is large (up to
 * MAX_EXPERIMENT_RANK_INTERACTIONS rows, several MB) and identical for every
 * participant of an experiment version, so it travels once per recommender
 * process under `datasetKey` and is loaded here only when the recommender
 * answers `409 DATASET_COLD`. Every ranking carries the participant's own
 * rows. The recommender uses the newest imported rows that fit beside them
 * (MAX_EXPERIMENT_RANK_INTERACTIONS in total), oldest first.
 */
export interface RankingHistory {
  /**
   * Stable for identical content and unique per experiment incarnation (the
   * API uses `importedDatasetKey`: `<experimentId>:<dataEpoch>:<syncVersion>`);
   * the recommender scopes it by tenantId and experimentId.
   */
  datasetKey: string;
  own: SerializedInteractions;
  loadDataset: () => Promise<SerializedInteractions>;
}

function rankingBody(headJson: string, fields: Array<[string, string]>): string {
  const extra = fields.map(([key, value]) => `${JSON.stringify(key)}:${value}`).join(',');
  return `${headJson.slice(0, -1)}${headJson.length > 2 ? ',' : ''}${extra}}`;
}

/**
 * `POST /recommendations/experiment`. The first attempt sends only the
 * dataset key and the participant's own rows; on `409 DATASET_COLD` the
 * imported history is loaded and the request is resent once with it
 * (`datasetInteractions`), which the recommender caches for the next
 * rankings. Should that body exceed the payload limit, only the newest
 * imported rows that fit — in rows beside the participant's own and in BYTES
 * beside the rest of the body — are sent, flagged `datasetPartial` (used
 * once, not cached), so the resend always fits the recommender's limit.
 */
export async function rankExperimentWithPython(
  request: PythonExperimentRankingRequest,
  history: RankingHistory,
  options?: PythonClientOptions,
): Promise<PythonExperimentRankingResponse> {
  const head = PythonExperimentRankingRequestSchema.parse(request);
  if (!history.datasetKey || history.datasetKey.length > 200) {
    throw new PythonRecommenderClientError('invalid-request', 'Invalid ranking dataset key');
  }
  if (history.own.count > MAX_EXPERIMENT_RANK_INTERACTIONS) {
    throw new PythonRecommenderClientError('invalid-request', 'Too many ranking interactions');
  }
  const headJson = JSON.stringify(head);
  const keyJson = JSON.stringify(history.datasetKey);
  // The participant's own rows never make the request oversized: when the
  // head leaves less room than they take, only the newest rows that fit go.
  const ownRoom = MAX_PYTHON_REQUEST_BODY_BYTES - Buffer.byteLength(
    rankingBody(headJson, [['datasetKey', keyJson], ['ownInteractions', '[]']]),
    'utf8',
  );
  if (ownRoom < 0) {
    throw new PythonRecommenderClientError('invalid-request', 'The ranking request exceeds the payload limit even without any interaction history');
  }
  const own = Buffer.byteLength(history.own.json, 'utf8') <= ownRoom
    ? history.own
    : newestSerializedWithin(history.own, MAX_EXPERIMENT_RANK_INTERACTIONS, ownRoom);
  const ownJson = `[${own.json}]`;
  const post = (serializedBody: string) => postToPython({
    path: '/recommendations/experiment',
    payload: { serializedBody },
    responseSchema: PythonExperimentRankingResponseSchema,
    options,
  });
  try {
    return await post(rankingBody(headJson, [['datasetKey', keyJson], ['ownInteractions', ownJson]]));
  } catch (error) {
    if (!(error instanceof PythonRecommenderClientError) || error.kind !== 'dataset-cold') throw error;
  }
  const dataset = await history.loadDataset();
  if (dataset.count > MAX_EXPERIMENT_RANK_INTERACTIONS) {
    throw new PythonRecommenderClientError('invalid-request', 'Too many imported ranking interactions');
  }
  let body = rankingBody(headJson, [
    ['datasetKey', keyJson],
    ['datasetInteractions', `[${dataset.json}]`],
    ['ownInteractions', ownJson],
  ]);
  if (Buffer.byteLength(body, 'utf8') > MAX_PYTHON_REQUEST_BODY_BYTES) {
    const partialBody = (rows: string) => rankingBody(headJson, [
      ['datasetKey', keyJson],
      ['datasetInteractions', `[${rows}]`],
      ['datasetPartial', 'true'],
      ['ownInteractions', ownJson],
    ]);
    const room = MAX_PYTHON_REQUEST_BODY_BYTES - Buffer.byteLength(partialBody(''), 'utf8');
    if (room < 0) {
      throw new PythonRecommenderClientError('invalid-request', 'The ranking request exceeds the payload limit even without the imported history');
    }
    body = partialBody(newestSerializedWithin(dataset, MAX_EXPERIMENT_RANK_INTERACTIONS - own.count, room).json);
  }
  try {
    return await post(body);
  } catch (error) {
    if (error instanceof PythonRecommenderClientError && error.kind === 'dataset-cold') {
      throw new PythonRecommenderClientError('unavailable', error.message, error.requestId);
    }
    throw error;
  }
}
