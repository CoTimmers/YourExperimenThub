/**
 * One named, fully-typed function per API-CONTRACT.md endpoint.
 * Single-object responses are unwrapped ({ video } -> VideoFull, etc.);
 * list endpoints return Page<T> = { items, nextCursor } verbatim.
 */

import { api, apiPath, endSession, qs, startSession } from './client.ts'
import type { RequestOptions } from './client.ts'
import type {
  AuthResponse,
  Channel,
  ChannelCard,
  Comment,
  CommentLikeResult,
  CommentSort,
  FeedSort,
  HistoryItem,
  Page,
  PublishedAlgorithmDetail,
  PublishedAlgorithmSummary,
  Reaction,
  ReactionResult,
  RegistrationOptions,
  SearchSort,
  SharedResearchDatasetSummary,
  SubscriptionResult,
  User,
  VideoCard,
  VideoFull,
  VideoStudio,
  Visibility,
} from './types.ts'
import type { ExperimentDatabase, ExperimentDraft, ExperimentInteractionRow, ExperimentUserRow } from '../lib/experiments.ts'
import { normalizeResearchCapabilities, type ResearchCapabilities } from '../lib/researchCapabilities.ts'
import {
  MY_EXPERIMENTS_PAGE_LIMIT,
  SYNTHETIC_LIMITS,
  type AlgorithmAssignmentSource,
  type EnvironmentStatus,
  type ExperimentStatus,
  type InvitationStatus,
  type ProjectValidationStage,
  type SyntheticRunStatus,
} from '../lib/experimentContract.ts'

export interface PageParams {
  cursor?: string | null
  limit?: number
}

/* ================= Auth ================= */

export interface RegisterInput {
  email: string
  password: string
  handle: string
  displayName: string
  accountType: 'researcher' | 'participant'
  /** Required for researchers when registration-options says `code`; ignored for participants. */
  researcherSignupCode?: string
}

/** GET /auth/registration-options — whether researchers may self-register here. */
export function getRegistrationOptions(options?: RequestOptions): Promise<RegistrationOptions> {
  return api.get<RegistrationOptions>('/auth/registration-options', options)
}

/**
 * POST /auth/register — starts the session (access token in memory, refresh
 * cookie set by the server). 403 FORBIDDEN when researcher signup is closed or
 * the access code is missing/wrong.
 */
export async function register(input: RegisterInput): Promise<AuthResponse> {
  const res = await api.post<AuthResponse>('/auth/register', input)
  startSession(res.accessToken)
  return res
}

/** POST /auth/login — starts the session. */
export async function login(input: { email: string; password: string }): Promise<AuthResponse> {
  const res = await api.post<AuthResponse>('/auth/login', input)
  startSession(res.accessToken)
  return res
}

/** POST /auth/logout (the refresh cookie is the credential) — best-effort; the local session always ends. */
export function logout(): Promise<void> {
  return endSession()
}

/** GET /auth/me */
export async function me(options?: RequestOptions): Promise<User> {
  const res = await api.get<{ user: User }>('/auth/me', options)
  return res.user
}

/** PATCH /auth/password — revokes every other session and starts a fresh one for this browser. */
export async function changePassword(input: { currentPassword: string; newPassword: string }): Promise<AuthResponse> {
  const res = await api.patch<AuthResponse>('/auth/password', input)
  startSession(res.accessToken)
  return res
}

/* ================= Feed / search / videos ================= */

/** GET /videos — home feed of public videos. */
export function getFeed(
  params: { sort?: FeedSort } & PageParams = {},
  options?: RequestOptions,
): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(
    `/videos${qs({ sort: params.sort, cursor: params.cursor, limit: params.limit })}`,
    options,
  )
}

/** GET /videos/search — offset-paginated under the hood; still cursor-shaped for the client. */
export function search(
  params: { q: string; sort?: SearchSort } & PageParams,
  options?: RequestOptions,
): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(
    `/videos/search${qs({ q: params.q, sort: params.sort, cursor: params.cursor, limit: params.limit })}`,
    options,
  )
}

/** GET /videos/:id — full shape; 404 for private/missing. */
export async function getVideo(id: string, options?: RequestOptions): Promise<VideoFull> {
  const res = await api.get<{ video: VideoFull }>(apiPath`/videos/${id}`, options)
  return res.video
}

/** GET /videos/:id/related — max 20 public related videos. */
export async function getRelated(id: string, options?: RequestOptions): Promise<VideoCard[]> {
  const res = await api.get<{ items: VideoCard[] } | VideoCard[]>(apiPath`/videos/${id}/related`, options)
  return Array.isArray(res) ? res : (res.items ?? [])
}

export interface UploadVideoInput {
  file: File
  title: string
  description?: string
  /** One comma-separated string, ≤ 10 tags, each ≤ 30 chars. */
  tags?: string
  visibility?: Visibility
}

/** POST /videos (multipart). onProgress: integer percent 0–100. */
export async function uploadVideo(
  input: UploadVideoInput,
  onProgress?: (percent: number) => void,
): Promise<VideoFull> {
  const form = new FormData()
  // Text fields first so the server sees metadata before the file stream.
  form.append('title', input.title)
  if (input.description !== undefined) form.append('description', input.description)
  if (input.tags !== undefined) form.append('tags', input.tags)
  if (input.visibility !== undefined) form.append('visibility', input.visibility)
  form.append('file', input.file)
  const res = await api.upload<{ video: VideoFull }>('/videos', form, onProgress)
  return res.video
}

export interface UpdateVideoInput {
  title?: string
  description?: string
  tags?: string
  visibility?: Visibility
}

/** PATCH /videos/:id (owner). */
export async function updateVideo(id: string, patch: UpdateVideoInput): Promise<VideoFull> {
  const res = await api.patch<{ video: VideoFull }>(apiPath`/videos/${id}`, patch)
  return res.video
}

/** DELETE /videos/:id (owner). */
export function deleteVideo(id: string): Promise<void> {
  return api.del(apiPath`/videos/${id}`)
}

/** POST /videos/:id/view — counts a deduped view; when authed also upserts watch history. */
export function postView(id: string): Promise<void> {
  return api.post<void>(apiPath`/videos/${id}/view`)
}

/** PUT /videos/:id/reaction */
export function setReaction(id: string, type: Reaction): Promise<ReactionResult> {
  return api.put<ReactionResult>(apiPath`/videos/${id}/reaction`, { type })
}

/* ================= Comments ================= */

/** GET /videos/:id/comments — top-level comments. */
export function getComments(
  videoId: string,
  params: { sort?: CommentSort } & PageParams = {},
  options?: RequestOptions,
): Promise<Page<Comment>> {
  return api.get<Page<Comment>>(
    `${apiPath`/videos/${videoId}/comments`}${qs({ sort: params.sort, cursor: params.cursor, limit: params.limit })}`,
    options,
  )
}

/** GET /comments/:id/replies — oldest first. */
export function getReplies(commentId: string, params: PageParams = {}, options?: RequestOptions): Promise<Page<Comment>> {
  return api.get<Page<Comment>>(
    `${apiPath`/comments/${commentId}/replies`}${qs({ cursor: params.cursor, limit: params.limit })}`,
    options,
  )
}

/** POST /videos/:id/comments — top-level, or a reply when parentId is a top-level comment id. */
export async function postComment(videoId: string, input: { text: string; parentId?: string }): Promise<Comment> {
  const res = await api.post<{ comment: Comment }>(apiPath`/videos/${videoId}/comments`, input)
  return res.comment
}

/** PATCH /comments/:id (author) — sets edited: true. */
export async function editComment(id: string, text: string): Promise<Comment> {
  const res = await api.patch<{ comment: Comment }>(apiPath`/comments/${id}`, { text })
  return res.comment
}

/** DELETE /comments/:id (author or video owner). */
export function deleteComment(id: string): Promise<void> {
  return api.del(apiPath`/comments/${id}`)
}

/** PUT /comments/:id/like */
export function likeComment(id: string, liked: boolean): Promise<CommentLikeResult> {
  return api.put<CommentLikeResult>(apiPath`/comments/${id}/like`, { liked })
}

/* ================= Channels ================= */

/** GET /channels/:handle — handle without the leading '@'. */
export async function getChannel(handle: string, options?: RequestOptions): Promise<Channel> {
  const res = await api.get<{ channel: Channel }>(apiPath`/channels/${handle}`, options)
  return res.channel
}

/** GET /channels/:handle/videos — public videos, latest first. */
export function getChannelVideos(
  handle: string,
  params: PageParams = {},
  options?: RequestOptions,
): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(
    `${apiPath`/channels/${handle}/videos`}${qs({ cursor: params.cursor, limit: params.limit })}`,
    options,
  )
}

/** PATCH /channels/me */
export async function updateMyChannel(patch: { displayName?: string; description?: string }): Promise<Channel> {
  const res = await api.patch<{ channel: Channel }>('/channels/me', patch)
  return res.channel
}

/* ================= Subscriptions & library ================= */

/** PUT /subscriptions/:handle — subscribing to yourself is a 400. */
export function setSubscription(handle: string, subscribed: boolean): Promise<SubscriptionResult> {
  return api.put<SubscriptionResult>(apiPath`/subscriptions/${handle}`, { subscribed })
}

/** GET /subscriptions — channels I subscribe to. */
export function getSubscriptions(params: PageParams = {}, options?: RequestOptions): Promise<Page<ChannelCard>> {
  return api.get<Page<ChannelCard>>(`/subscriptions${qs({ cursor: params.cursor, limit: params.limit })}`, options)
}

/** GET /subscriptions/feed — latest videos from subscribed channels. */
export function getSubscriptionsFeed(params: PageParams = {}, options?: RequestOptions): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(`/subscriptions/feed${qs({ cursor: params.cursor, limit: params.limit })}`, options)
}

/** GET /history — most recent first; items carry watchedAt. */
export function getHistory(params: PageParams = {}, options?: RequestOptions): Promise<Page<HistoryItem>> {
  return api.get<Page<HistoryItem>>(`/history${qs({ cursor: params.cursor, limit: params.limit })}`, options)
}

/** DELETE /history — clears all history. */
export function clearHistory(): Promise<void> {
  return api.del('/history')
}

/** GET /videos/liked */
export function getLiked(params: PageParams = {}, options?: RequestOptions): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(`/videos/liked${qs({ cursor: params.cursor, limit: params.limit })}`, options)
}

/** GET /videos/mine — studio shape, all visibilities. */
export function getMine(params: PageParams = {}, options?: RequestOptions): Promise<Page<VideoStudio>> {
  return api.get<Page<VideoStudio>>(`/videos/mine${qs({ cursor: params.cursor, limit: params.limit })}`, options)
}

/* ================= Research experiments ================= */

/**
 * Wire shapes of the research endpoints. The JSON is typed here for callers,
 * and `lib/experiments.ts` validates/normalises every payload it keeps
 * (`isExperimentDraft`, `isExperimentDatabase`) before it reaches storage or UI.
 */

/** `GET /research/experiments/:id/database`, `GET /research/experiments/code/:code`, shared datasets. */
export interface ResearchExperimentDatabasePayload {
  experiment: ExperimentDraft
  database: ExperimentDatabase
}

export interface ResearchVideoEnrichmentSummary {
  scanned: number
  enriched: number
  partial: number
  skipped: number
  failed: number
  /** Videos still waiting for enrichment after this batch (contract C5). */
  remaining: number
}

/** `POST /research/experiments/:id/videos/enrich` */
export interface ResearchVideoEnrichmentPayload {
  summary: ResearchVideoEnrichmentSummary
  database: ExperimentDatabase
}

export interface ResearchSyntheticActivityCall {
  callId: string
  participantId: string
  personaName: string
  personaRun: number
  callType: 'video_feedback' | 'recommendation_choice' | 'questionnaire'
  phase: 'training' | 'warmup' | 'recommendation' | 'questionnaire'
  sequence: number
  attempt: number
  videoId: string
  recommendationSetId: string
  model: string
  systemPrompt: string
  userPrompt: string
  rawAnswer: string
  parsedAnswer: string
  status: 'running' | 'completed' | 'repaired' | 'invalid' | 'failed'
  message: string
  latencyMs: number
  createdAt: string
}

export interface ResearchSyntheticActivity {
  experimentId: string
  name: string
  status: SyntheticRunStatus
  completed: number
  total: number
  callCount: number
  error: string
  updatedAt: string
  calls: ResearchSyntheticActivityCall[]
}

/** One row of `POST /research/experiments/:id/invitations/send` (contract C4). */
export interface ResearchInvitationDelivery {
  email: string
  status: InvitationStatus
  /** Present only for invitations (re)issued by this call: the single moment the raw token is visible. */
  inviteUrl?: string
  error?: string
}

export interface ResearchInvitationDeliveryResult {
  deliveryConfigured: boolean
  invitations: ResearchInvitationDelivery[]
}

/** One row of `GET /research/experiments/:id/invitations` (owner only; no tokens, no links). */
export interface ResearchInvitationStatusRow {
  email: string
  status: InvitationStatus
  error: string | null
  sentAt: string | null
  acceptedAt: string | null
  expiresAt: string | null
}

export interface ResearchInvitationStatusResult {
  deliveryConfigured: boolean
  invitations: ResearchInvitationStatusRow[]
}

export interface AcceptedResearchInvitation {
  experimentId: string
  participantId: string
  code: string
  studyName: string
}

export interface ResearchPythonFilterSample {
  id: string
  candidate: Record<string, string | number | boolean | string[]>
  context: Record<string, string | number | boolean | string[]>
}

export interface ResearchPythonFilterValidation {
  valid: boolean
  error?: string
  results?: Array<{ id: string; value?: number | boolean; error?: string }>
}

export function validateResearchPythonFilter(input: {
  stage: 'pre' | 'algorithm' | 'post'
  source: string
  samples: ResearchPythonFilterSample[]
}): Promise<ResearchPythonFilterValidation> {
  return api.post<ResearchPythonFilterValidation>('/research/python-filters/validate', input)
}

export interface ResearchExperimentRankResult {
  items: Array<{ videoId: string; score?: number; reason?: string }>
  fallback?: boolean
  warnings?: string[]
}

export interface ResearchParticipantAssignment {
  participantId: string
  algorithmId: string
  assignmentSource: AlgorithmAssignmentSource
}

export interface ResearchInteractionAcknowledgement {
  saved?: boolean
  interactionId?: string
  completedVideoCount?: number
  videoPhaseComplete?: boolean
}

/** `PUT /research/experiments/:id/database` answer: the new optimistic-concurrency version (contract C2). */
export interface ResearchExperimentSyncResult {
  syncVersion: number
}

export interface ResearchSyntheticRunStart {
  status: 'queued'
  estimatedCalls: number
}

/**
 * `GET /research/capabilities` (researcher auth, contracts C8 and P5).
 * Normalised so servers without the Python-project fields read as "unavailable".
 */
export async function getResearchCapabilities(options?: RequestOptions): Promise<ResearchCapabilities> {
  return normalizeResearchCapabilities(await api.get<unknown>('/research/capabilities', options))
}

/* ---------- Python projects and environments (contract P5) ---------- */

export interface ResearchEnvironmentPackage {
  name: string
  version: string
}

/** One entry of `GET /research/environment-bases`: a shared read-only image every environment extends. */
export interface ResearchEnvironmentBase {
  id: string
  python: string
  packages: ResearchEnvironmentPackage[]
}

export interface ResearchEnvironment {
  id: string
  name: string
  baseId: string
  /** The pinned requirements as submitted, one per line. */
  requirements: string
  status: EnvironmentStatus
  sizeBytes: number
  packages: ResearchEnvironmentPackage[]
  /** Build failure message; empty otherwise. */
  error: string
  createdAt: string
  updatedAt: string
}

export interface ResearchEnvironmentUsage {
  environments: number
  totalBytes: number
  computeSecondsToday: number
}

export interface ResearchEnvironmentList {
  items: ResearchEnvironment[]
  usage: ResearchEnvironmentUsage
}

/** `GET /research/environments/:id`: the record plus the (bounded) build log. */
export interface ResearchEnvironmentDetail {
  environment: ResearchEnvironment
  log: string
}

export interface ResearchProjectRankedItem {
  videoId: string
  score: number
}

/** `POST /research/projects/validate` (contract P4 result shape). */
export interface ResearchProjectValidation {
  valid: boolean
  /** Where the run stopped when `valid` is false. */
  stage?: ProjectValidationStage
  error?: string
  /** Traceback limited to the project's own frames (failures only). */
  traceback?: string
  /** `file:line` of the failing project line (failures only). */
  location?: string
  ranking?: ResearchProjectRankedItem[]
  /** Captured print()/stderr output, bounded by the executor. */
  output: string
  durationMs: number
  cpuMs: number
}

export function getResearchEnvironmentBases(options?: RequestOptions): Promise<{ items: ResearchEnvironmentBase[] }> {
  return api.get<{ items: ResearchEnvironmentBase[] }>('/research/environment-bases', options)
}

export function getResearchEnvironments(options?: RequestOptions): Promise<ResearchEnvironmentList> {
  return api.get<ResearchEnvironmentList>('/research/environments', options)
}

/**
 * `POST /research/environments` → 202 while the build runs. 400 VALIDATION
 * names the offending requirement line; 409 ENVIRONMENT_QUOTA_EXCEEDED when
 * the per-researcher count or bytes are exhausted.
 */
export async function createResearchEnvironment(input: {
  name: string
  baseId: string
  requirements: string
}): Promise<ResearchEnvironment> {
  const response = await api.post<{ environment: ResearchEnvironment }>('/research/environments', input)
  return response.environment
}

export function getResearchEnvironment(id: string, options?: RequestOptions): Promise<ResearchEnvironmentDetail> {
  return api.get<ResearchEnvironmentDetail>(apiPath`/research/environments/${id}`, options)
}

/** `POST /research/environments/:id/rebuild` — failed builds only. */
export async function rebuildResearchEnvironment(id: string): Promise<ResearchEnvironment> {
  const response = await api.post<{ environment: ResearchEnvironment }>(apiPath`/research/environments/${id}/rebuild`)
  return response.environment
}

/** `DELETE /research/environments/:id` — 409 ENVIRONMENT_IN_USE while a non-archived experiment references it. */
export function deleteResearchEnvironment(id: string): Promise<void> {
  return api.del(apiPath`/research/environments/${id}`)
}

/**
 * `POST /research/projects/validate`: runs the project once in a sandbox on a
 * sample built from the experiment's videos (when `experimentId` names a saved
 * experiment) or a built-in sample. Rate limited (30/min) and charged to the
 * daily compute budget (409 COMPUTE_QUOTA_EXCEEDED).
 */
export function validateResearchProject(
  input: { files: Record<string, string>; environmentId: string; experimentId?: string },
  options?: RequestOptions,
): Promise<ResearchProjectValidation> {
  const body: { files: Record<string, string>; environmentId: string; experimentId?: string } = {
    files: input.files,
    environmentId: input.environmentId,
  }
  if (input.experimentId) body.experimentId = input.experimentId
  return api.post<ResearchProjectValidation>('/research/projects/validate', body, options)
}

export function getPublishedAlgorithms(): Promise<Page<PublishedAlgorithmSummary>> {
  return api.get<Page<PublishedAlgorithmSummary>>('/research/published-algorithms')
}

export async function getPublishedAlgorithm(id: string, version?: number): Promise<PublishedAlgorithmDetail> {
  const response = await api.get<{ algorithm: PublishedAlgorithmDetail }>(
    apiPath`/research/published-algorithms/${id}` + qs({ version }),
  )
  return response.algorithm
}

export async function publishResearchAlgorithm(input: {
  id?: string
  name: string
  description: string
  source: string
}): Promise<PublishedAlgorithmDetail> {
  const response = await api.post<{ algorithm: PublishedAlgorithmDetail }>(
    '/research/published-algorithms',
    input,
  )
  return response.algorithm
}

export function unpublishResearchAlgorithm(id: string): Promise<void> {
  return api.del(apiPath`/research/published-algorithms/${id}`)
}

export function rankResearchExperiment(
  code: string,
  input: {
    participantId: string
    algorithmId: string
    candidateIds: string[]
    sourceVideoId?: string
    limit: number
  },
): Promise<ResearchExperimentRankResult> {
  return api.post<ResearchExperimentRankResult>(
    apiPath`/research/experiments/code/${code}/rank`,
    input,
  )
}

/** `GET /research/experiments/mine?limit&cursor` — one page (updatedAt desc, id desc). */
export function getMyResearchExperiments(params: PageParams = {}, options?: RequestOptions): Promise<Page<ExperimentDraft>> {
  return api.get<Page<ExperimentDraft>>(`/research/experiments/mine${qs({ cursor: params.cursor, limit: params.limit })}`, options)
}

/** Follows `nextCursor` until it is null (contract C2). Bounded so a misbehaving cursor cannot loop forever. */
export async function listAllMyResearchExperiments(options?: RequestOptions): Promise<ExperimentDraft[]> {
  const items: ExperimentDraft[] = []
  let cursor: string | null = null
  const seenCursors = new Set<string>()
  for (let page = 0; page < 200; page += 1) {
    const result: Page<ExperimentDraft> = await getMyResearchExperiments({
      cursor,
      limit: MY_EXPERIMENTS_PAGE_LIMIT.max,
    }, options)
    items.push(...(Array.isArray(result.items) ? result.items : []))
    cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : null
    if (!cursor || seenCursors.has(cursor)) break
    seenCursors.add(cursor)
  }
  return items
}

export function assignResearchExperimentParticipant(
  id: string,
  input: { participantId: string; profile?: string; contactAgain?: boolean },
): Promise<ResearchParticipantAssignment> {
  return api.post<ResearchParticipantAssignment>(apiPath`/research/experiments/${id}/assignment`, input)
}

/** Requires `experiment.syncVersion` to match the stored value; 409 CONFLICT otherwise (contract C2). */
export function saveResearchExperimentDatabase(
  id: string,
  payload: ResearchExperimentDatabasePayload,
): Promise<ResearchExperimentSyncResult> {
  return api.put<ResearchExperimentSyncResult>(apiPath`/research/experiments/${id}/database`, payload)
}

export function appendResearchExperimentInteraction(
  id: string,
  payload: { user: ExperimentUserRow; interaction: ExperimentInteractionRow },
): Promise<ResearchInteractionAcknowledgement> {
  return api.post<ResearchInteractionAcknowledgement>(
    apiPath`/research/experiments/${id}/interactions`,
    payload,
  )
}

export function submitResearchExperimentQuestionnaire(
  id: string,
  payload: {
    user: ExperimentUserRow
    responses: Array<{ questionId: string; answerText: string; answerValue: number | null }>
  },
): Promise<{ responses: unknown[] }> {
  return api.post<{ responses: unknown[] }>(
    apiPath`/research/experiments/${id}/questionnaire-responses`,
    payload,
  )
}

export function getResearchExperimentDatabase(id: string, options?: RequestOptions): Promise<ResearchExperimentDatabasePayload> {
  return api.get<ResearchExperimentDatabasePayload>(apiPath`/research/experiments/${id}/database`, options)
}

export function getResearchExperimentByCode(code: string, options?: RequestOptions): Promise<ResearchExperimentDatabasePayload> {
  return api.get<ResearchExperimentDatabasePayload>(apiPath`/research/experiments/code/${code}`, options)
}

/**
 * `POST /research/experiments/:id/invitations/send` (contract C4). Answers fast;
 * delivery happens in the background. `resendPending` re-issues every
 * unaccepted invitation (token rotated).
 */
export function sendResearchExperimentInvitations(
  id: string,
  input: { resendPending?: boolean } = {},
): Promise<ResearchInvitationDeliveryResult> {
  return api.post<ResearchInvitationDeliveryResult>(
    apiPath`/research/experiments/${id}/invitations/send`,
    input,
  )
}

/** `GET /research/experiments/:id/invitations` — owner-only delivery status, never tokens. */
export function getResearchExperimentInvitations(id: string, options?: RequestOptions): Promise<ResearchInvitationStatusResult> {
  return api.get<ResearchInvitationStatusResult>(apiPath`/research/experiments/${id}/invitations`, options)
}

/** `POST /research/invitations/accept` — the token travels in the JSON body, never in a URL. */
export function acceptResearchExperimentInvitation(token: string): Promise<AcceptedResearchInvitation> {
  return api.post<AcceptedResearchInvitation>('/research/invitations/accept', { token })
}

/**
 * `POST /research/experiments/:id/synthetic-runs` (contract C3). Existing
 * results without `replaceExistingResults: true` → 409 `SYNTHETIC_RESULTS_EXIST`;
 * failed preconditions → 400 `VALIDATION` with a precise message.
 */
export function startResearchSyntheticRuns(
  id: string,
  input: { openRouterApiKey?: string; replaceExistingResults?: boolean } = {},
): Promise<ResearchSyntheticRunStart> {
  const body: { openRouterApiKey?: string; replaceExistingResults?: boolean } = {}
  if (input.openRouterApiKey?.trim()) body.openRouterApiKey = input.openRouterApiKey.trim()
  if (input.replaceExistingResults) body.replaceExistingResults = true
  return api.post<ResearchSyntheticRunStart>(apiPath`/research/experiments/${id}/synthetic-runs`, body)
}

export function getResearchSyntheticActivity(
  id: string,
  limit = SYNTHETIC_LIMITS.activityLimit.default,
  options?: RequestOptions,
): Promise<ResearchSyntheticActivity> {
  return api.get<ResearchSyntheticActivity>(apiPath`/research/experiments/${id}/synthetic-activity` + qs({ limit }), options)
}

/** One bounded enrichment batch (contract C5). Callers loop while `summary.remaining > 0`. */
export function enrichResearchExperimentVideos(
  id: string,
  payload: { force?: boolean; limit?: number; youtubeApiKey?: string } = {},
): Promise<ResearchVideoEnrichmentPayload> {
  return api.post<ResearchVideoEnrichmentPayload>(apiPath`/research/experiments/${id}/videos/enrich`, payload)
}

export function patchResearchExperiment(
  id: string,
  patch: { status?: ExperimentStatus; shareData?: boolean; shareAlgorithm?: boolean },
): Promise<{ experiment: ExperimentDraft }> {
  return api.patch<{ experiment: ExperimentDraft }>(apiPath`/research/experiments/${id}`, patch)
}

export function deleteResearchExperiment(id: string): Promise<void> {
  return api.del(apiPath`/research/experiments/${id}`)
}

export function getSharedResearchDatasets(options?: RequestOptions): Promise<Page<SharedResearchDatasetSummary>> {
  return api.get<Page<SharedResearchDatasetSummary>>('/research/shared-datasets', options)
}

export function getSharedResearchDatasetDatabase(id: string, options?: RequestOptions): Promise<ResearchExperimentDatabasePayload> {
  return api.get<ResearchExperimentDatabasePayload>(apiPath`/research/shared-datasets/${id}/database`, options)
}
