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

export const PythonExperimentRankingRequestSchema = z.object({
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
  interactions: z.array(PythonExperimentInteractionSchema).max(MAX_EXPERIMENT_RANK_INTERACTIONS),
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
    public readonly kind: 'not-configured' | 'unavailable' | 'busy' | 'invalid-request' | 'invalid-response',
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
  payload: TRequest;
  responseSchema: z.ZodType<TResponse>;
  options?: PythonClientOptions;
}): Promise<TResponse> {
  const baseUrl = input.options?.baseUrl ?? config.RECOMMENDER_URL;
  const timeoutMs = input.options?.timeoutMs ?? config.RESEARCH_PYTHON_TIMEOUT_MS;
  const fetchImpl = input.options?.fetchImpl ?? fetch;
  const url = recommenderEndpoint(input.path, baseUrl);
  const body = JSON.stringify(input.payload);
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

export async function rankExperimentWithPython(
  request: PythonExperimentRankingRequest,
  options?: PythonClientOptions,
): Promise<PythonExperimentRankingResponse> {
  const payload = PythonExperimentRankingRequestSchema.parse(request);
  return postToPython({
    path: '/recommendations/experiment',
    payload,
    responseSchema: PythonExperimentRankingResponseSchema,
    options,
  });
}
