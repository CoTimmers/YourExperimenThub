/**
 * One named, fully-typed function per API-CONTRACT.md endpoint.
 * Single-object responses are unwrapped ({ video } -> VideoFull, etc.);
 * list endpoints return Page<T> = { items, nextCursor } verbatim.
 */

import { api, clearTokens, getRefreshToken, qs, setTokens } from './client.ts'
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
  SearchSort,
  SharedResearchDatasetSummary,
  SubscriptionResult,
  User,
  VideoCard,
  VideoFull,
  VideoStudio,
  Visibility,
} from './types.ts'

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
}

/** POST /auth/register — stores the returned tokens. */
export async function register(input: RegisterInput): Promise<AuthResponse> {
  const res = await api.post<AuthResponse>('/auth/register', input)
  setTokens(res.accessToken, res.refreshToken)
  return res
}

/** POST /auth/login — stores the returned tokens. */
export async function login(input: { email: string; password: string }): Promise<AuthResponse> {
  const res = await api.post<AuthResponse>('/auth/login', input)
  setTokens(res.accessToken, res.refreshToken)
  return res
}

/** POST /auth/logout (refresh token is the credential) — best-effort, always clears local tokens. */
export async function logout(): Promise<void> {
  const refreshToken = getRefreshToken()
  if (refreshToken) {
    try {
      await api.post<void>('/auth/logout', { refreshToken })
    } catch {
      /* revocation is best-effort; local logout proceeds */
    }
  }
  clearTokens()
}

/** GET /auth/me */
export async function me(): Promise<User> {
  const res = await api.get<{ user: User }>('/auth/me')
  return res.user
}

/* ================= Feed / search / videos ================= */

/** GET /videos — home feed of public videos. */
export function getFeed(params: { sort?: FeedSort } & PageParams = {}): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(`/videos${qs({ sort: params.sort, cursor: params.cursor, limit: params.limit })}`)
}

/** GET /videos/search — offset-paginated under the hood; still cursor-shaped for the client. */
export function search(params: { q: string; sort?: SearchSort } & PageParams): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(
    `/videos/search${qs({ q: params.q, sort: params.sort, cursor: params.cursor, limit: params.limit })}`,
  )
}

/** GET /videos/:id — full shape; 404 for private/missing. */
export async function getVideo(id: string): Promise<VideoFull> {
  const res = await api.get<{ video: VideoFull }>(`/videos/${id}`)
  return res.video
}

/** GET /videos/:id/related — max 20 public related videos. */
export async function getRelated(id: string): Promise<VideoCard[]> {
  const res = await api.get<{ items: VideoCard[] } | VideoCard[]>(`/videos/${id}/related`)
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
  const res = await api.patch<{ video: VideoFull }>(`/videos/${id}`, patch)
  return res.video
}

/** DELETE /videos/:id (owner). */
export function deleteVideo(id: string): Promise<void> {
  return api.del(`/videos/${id}`)
}

/** POST /videos/:id/view — counts a deduped view; when authed also upserts watch history. */
export function postView(id: string): Promise<void> {
  return api.post<void>(`/videos/${id}/view`)
}

/** PUT /videos/:id/reaction */
export function setReaction(id: string, type: Reaction): Promise<ReactionResult> {
  return api.put<ReactionResult>(`/videos/${id}/reaction`, { type })
}

/* ================= Comments ================= */

/** GET /videos/:id/comments — top-level comments. */
export function getComments(
  videoId: string,
  params: { sort?: CommentSort } & PageParams = {},
): Promise<Page<Comment>> {
  return api.get<Page<Comment>>(
    `/videos/${videoId}/comments${qs({ sort: params.sort, cursor: params.cursor, limit: params.limit })}`,
  )
}

/** GET /comments/:id/replies — oldest first. */
export function getReplies(commentId: string, params: PageParams = {}): Promise<Page<Comment>> {
  return api.get<Page<Comment>>(`/comments/${commentId}/replies${qs({ cursor: params.cursor, limit: params.limit })}`)
}

/** POST /videos/:id/comments — top-level, or a reply when parentId is a top-level comment id. */
export async function postComment(videoId: string, input: { text: string; parentId?: string }): Promise<Comment> {
  const res = await api.post<{ comment: Comment }>(`/videos/${videoId}/comments`, input)
  return res.comment
}

/** PATCH /comments/:id (author) — sets edited: true. */
export async function editComment(id: string, text: string): Promise<Comment> {
  const res = await api.patch<{ comment: Comment }>(`/comments/${id}`, { text })
  return res.comment
}

/** DELETE /comments/:id (author or video owner). */
export function deleteComment(id: string): Promise<void> {
  return api.del(`/comments/${id}`)
}

/** PUT /comments/:id/like */
export function likeComment(id: string, liked: boolean): Promise<CommentLikeResult> {
  return api.put<CommentLikeResult>(`/comments/${id}/like`, { liked })
}

/* ================= Channels ================= */

/** GET /channels/:handle — handle without the leading '@'. */
export async function getChannel(handle: string): Promise<Channel> {
  const res = await api.get<{ channel: Channel }>(`/channels/${handle}`)
  return res.channel
}

/** GET /channels/:handle/videos — public videos, latest first. */
export function getChannelVideos(handle: string, params: PageParams = {}): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(`/channels/${handle}/videos${qs({ cursor: params.cursor, limit: params.limit })}`)
}

/** PATCH /channels/me */
export async function updateMyChannel(patch: { displayName?: string; description?: string }): Promise<Channel> {
  const res = await api.patch<{ channel: Channel }>('/channels/me', patch)
  return res.channel
}

/* ================= Subscriptions & library ================= */

/** PUT /subscriptions/:handle — subscribing to yourself is a 400. */
export function setSubscription(handle: string, subscribed: boolean): Promise<SubscriptionResult> {
  return api.put<SubscriptionResult>(`/subscriptions/${handle}`, { subscribed })
}

/** GET /subscriptions — channels I subscribe to. */
export function getSubscriptions(params: PageParams = {}): Promise<Page<ChannelCard>> {
  return api.get<Page<ChannelCard>>(`/subscriptions${qs({ cursor: params.cursor, limit: params.limit })}`)
}

/** GET /subscriptions/feed — latest videos from subscribed channels. */
export function getSubscriptionsFeed(params: PageParams = {}): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(`/subscriptions/feed${qs({ cursor: params.cursor, limit: params.limit })}`)
}

/** GET /history — most recent first; items carry watchedAt. */
export function getHistory(params: PageParams = {}): Promise<Page<HistoryItem>> {
  return api.get<Page<HistoryItem>>(`/history${qs({ cursor: params.cursor, limit: params.limit })}`)
}

/** DELETE /history — clears all history. */
export function clearHistory(): Promise<void> {
  return api.del('/history')
}

/** GET /videos/liked */
export function getLiked(params: PageParams = {}): Promise<Page<VideoCard>> {
  return api.get<Page<VideoCard>>(`/videos/liked${qs({ cursor: params.cursor, limit: params.limit })}`)
}

/** GET /videos/mine — studio shape, all visibilities. */
export function getMine(params: PageParams = {}): Promise<Page<VideoStudio>> {
  return api.get<Page<VideoStudio>>(`/videos/mine${qs({ cursor: params.cursor, limit: params.limit })}`)
}

/* ================= Research experiments ================= */

export interface ResearchExperimentDatabasePayload {
  experiment: unknown
  database: unknown
}

export interface ResearchVideoEnrichmentPayload {
  summary: unknown
  database: unknown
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
  status: 'idle' | 'queued' | 'running' | 'completed' | 'failed'
  completed: number
  total: number
  callCount: number
  error: string
  updatedAt: string
  calls: ResearchSyntheticActivityCall[]
}

export interface ResearchInvitationDelivery {
  email: string
  inviteUrl: string
  status: 'sent' | 'not_configured' | 'failed'
  error?: string
}

export interface ResearchInvitationDeliveryResult {
  deliveryConfigured: boolean
  invitations: ResearchInvitationDelivery[]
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
  assignmentSource: 'manual' | 'roundRobin' | 'single' | 'fallback' | 'unassigned'
}

export interface ResearchInteractionAcknowledgement {
  saved?: boolean
  interactionId?: string
  completedVideoCount?: number
  videoPhaseComplete?: boolean
}

export function getPublishedAlgorithms(): Promise<Page<PublishedAlgorithmSummary>> {
  return api.get<Page<PublishedAlgorithmSummary>>('/research/published-algorithms')
}

export async function getPublishedAlgorithm(id: string, version?: number): Promise<PublishedAlgorithmDetail> {
  const response = await api.get<{ algorithm: PublishedAlgorithmDetail }>(
    `/research/published-algorithms/${encodeURIComponent(id)}${qs({ version })}`,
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
  return api.del(`/research/published-algorithms/${encodeURIComponent(id)}`)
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
    `/research/experiments/code/${encodeURIComponent(code)}/rank`,
    input,
  )
}

export function getMyResearchExperiments(): Promise<Page<unknown>> {
  return api.get<Page<unknown>>('/research/experiments/mine')
}

export function assignResearchExperimentParticipant(
  id: string,
  input: { participantId: string; profile?: string; contactAgain?: boolean },
): Promise<ResearchParticipantAssignment> {
  return api.post<ResearchParticipantAssignment>(`/research/experiments/${id}/assignment`, input)
}

export function saveResearchExperimentDatabase(id: string, payload: ResearchExperimentDatabasePayload): Promise<void> {
  return api.put<void>(`/research/experiments/${id}/database`, payload)
}

export function appendResearchExperimentInteraction(
  id: string,
  payload: { user: unknown; interaction: unknown },
): Promise<ResearchInteractionAcknowledgement> {
  return api.post<ResearchInteractionAcknowledgement>(`/research/experiments/${id}/interactions`, payload)
}

export function submitResearchExperimentQuestionnaire(
  id: string,
  payload: { user: unknown; responses: unknown[] },
): Promise<{ responses: unknown[] }> {
  return api.post<{ responses: unknown[] }>(`/research/experiments/${id}/questionnaire-responses`, payload)
}

export function getResearchExperimentDatabase(id: string): Promise<ResearchExperimentDatabasePayload> {
  return api.get<ResearchExperimentDatabasePayload>(`/research/experiments/${id}/database`)
}

export function getResearchExperimentByCode(code: string): Promise<ResearchExperimentDatabasePayload> {
  return api.get<ResearchExperimentDatabasePayload>(`/research/experiments/code/${encodeURIComponent(code)}`)
}

export function sendResearchExperimentInvitations(
  id: string,
  appBaseUrl: string,
): Promise<ResearchInvitationDeliveryResult> {
  return api.post<ResearchInvitationDeliveryResult>(`/research/experiments/${id}/invitations/send`, { appBaseUrl })
}

export function acceptResearchExperimentInvitation(token: string): Promise<AcceptedResearchInvitation> {
  return api.post<AcceptedResearchInvitation>(`/research/invitations/${encodeURIComponent(token)}/accept`)
}

export function startResearchSyntheticRuns(
  id: string,
  openRouterApiKey: string,
): Promise<{ status: 'queued' }> {
  return api.post<{ status: 'queued' }>(`/research/experiments/${id}/synthetic-runs`, { openRouterApiKey })
}

export function getResearchSyntheticActivity(id: string, limit = 40): Promise<ResearchSyntheticActivity> {
  return api.get<ResearchSyntheticActivity>(`/research/experiments/${id}/synthetic-activity?limit=${limit}`)
}

export function enrichResearchExperimentVideos(
  id: string,
  payload: { force?: boolean; limit?: number; youtubeApiKey?: string } = {},
): Promise<ResearchVideoEnrichmentPayload> {
  return api.post<ResearchVideoEnrichmentPayload>(`/research/experiments/${id}/videos/enrich`, payload)
}

export function patchResearchExperiment(
  id: string,
  patch: { status?: string; shareData?: boolean; shareAlgorithm?: boolean; participantCount?: number; updatedAt?: string },
): Promise<{ experiment: unknown }> {
  return api.patch<{ experiment: unknown }>(`/research/experiments/${id}`, patch)
}

export function deleteResearchExperiment(id: string): Promise<void> {
  return api.del(`/research/experiments/${id}`)
}

export function getSharedResearchDatasets(): Promise<Page<SharedResearchDatasetSummary>> {
  return api.get<Page<SharedResearchDatasetSummary>>('/research/shared-datasets')
}

export function getSharedResearchDatasetDatabase(id: string): Promise<ResearchExperimentDatabasePayload> {
  return api.get<ResearchExperimentDatabasePayload>(`/research/shared-datasets/${id}/database`)
}
