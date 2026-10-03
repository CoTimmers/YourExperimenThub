/**
 * One named, fully-typed function per API-CONTRACT.md endpoint.
 * Single-object responses are unwrapped ({ video } -> VideoFull, etc.);
 * list endpoints return Page<T> = { items, nextCursor } verbatim.
 */

import { api, apiPath, endSession, qs, startSession } from './client.ts'
import type { DownloadedFile, RequestOptions } from './client.ts'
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
  TablePage,
  User,
  VideoCard,
  VideoFull,
  VideoStudio,
  ViewResult,
  Visibility,
} from './types.ts'
import type {
  ExperimentDefinitionTables,
  ExperimentDraft,
  ParticipantInteractionRow,
  ExperimentQuestionnaireResponseRow,
  ExperimentSaveDraft,
  ExperimentSyncDatabase,
  ExperimentTableCounts,
  ExperimentVideoRow,
  SharedDatasetTableCounts,
} from '../lib/experiments/types.ts'
import { normalizeResearchCapabilities, type ResearchCapabilities } from '../lib/researchCapabilities.ts'
import { normalizePlatformCapabilities, type PlatformCapabilities } from '../lib/platformCapabilities.ts'
import type { AccountDeletionPreview, DeletionChoice } from '../lib/accountContract.ts'
import {
  MY_EXPERIMENTS_PAGE_LIMIT,
  SYNTHETIC_LIMITS,
  type AlgorithmAssignmentSource,
  type EnvironmentStatus,
  type ExperimentStatus,
  type ExportFormat,
  type InteractionSource,
  type InvitationStatus,
  type ParticipantLanguage,
  type ParticipantReference,
  type ProjectValidationStage,
  type RankingEventSource,
  type RankingOutcome,
  type RankingReason,
  type ResearchTableName,
  type SharedResearchTableName,
  type SyntheticRunStatus,
} from '../lib/experimentContract.ts'

export interface PageParams {
  cursor?: string | null
  limit?: number
}

/* ================= Auth ================= */

/**
 * `POST /auth/register` body, strict per account type. A participant registers
 * with credentials only (the server names the account `participant_…`); any
 * other field is a 400. Researchers choose their handle and display name.
 */
export type RegisterInput =
  | {
      accountType: 'participant'
      email: string
      password: string
      /** The required "I have read the privacy notice" box. */
      privacyNoticeAcknowledged: true
      /** The required "I accept the Terms of Use" box: the version the form showed (`termsVersionShown`). */
      termsVersion: string
      /** "May contact me again for future studies" (off unless ticked); changed later with `updateAccount`. */
      contactAgain?: boolean
      /** The study link's language (`?lang=`): the email confirmation is written in it. */
      language?: ParticipantLanguage
      /** reCAPTCHA's token, when the server enabled it (`lib/recaptcha.ts`). */
      captchaToken?: string
    }
  | {
      accountType: 'researcher'
      email: string
      password: string
      handle: string
      displayName: string
      /** Required when registration-options says `code`. */
      researcherSignupCode?: string
      /** The required "I have read the privacy notice" box. */
      privacyNoticeAcknowledged: true
      /** The required "I accept the Terms of Use" box: the version the form showed (`termsVersionShown`). */
      termsVersion: string
      /** reCAPTCHA's token, when the server enabled it (`lib/recaptcha.ts`). */
      captchaToken?: string
    }

/** `GET /capabilities` (public): what this server offers (uploads), validated field by field. */
export async function getPlatformCapabilities(options?: RequestOptions): Promise<PlatformCapabilities> {
  return normalizePlatformCapabilities(await api.get<unknown>('/capabilities', options))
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

/* ================= Account (API-CONTRACT.md "Account") ================= */

/**
 * `PATCH /account` (participants): "may contact me again for future studies".
 * A withdrawal reaches every study the account joined; a grant applies to
 * studies joined from then on.
 */
/**
 * `POST /account/terms` — accepts the Terms of Use `version` (the one this
 * page shows); `409 TERMS_CHANGED` when the server's version is another one.
 */
export async function acceptTerms(version: string): Promise<User> {
  const res = await api.post<{ user: User }>('/account/terms', { version })
  return res.user
}

export async function updateAccount(input: { contactAgain: boolean }): Promise<User> {
  const res = await api.patch<{ user: User }>('/account', input)
  return res.user
}

/** `GET /account/export`: everything the platform holds about the account, as a JSON file. */
/** A complete personal-data export ends with its `"complete": true` member. */
const COMPLETE_EXPORT_TAIL = /"complete"\s*:\s*true\s*}\s*$/

/**
 * `GET /account/export`. The server streams the file after answering 200, so
 * a failure part-way leaves a cut-short file: one without the final
 * `"complete": true` is refused here (the caller offers to download again).
 */
export async function downloadPersonalData(options?: RequestOptions): Promise<DownloadedFile> {
  const file = await api.download('/account/export', 'personal-data.json', options)
  const tail = await file.blob.slice(Math.max(0, file.blob.size - 64)).text()
  if (!COMPLETE_EXPORT_TAIL.test(tail)) throw new Error('The personal-data file was cut short; download it again.')
  return file
}

/** `GET /account/deletion-preview`: what deleting the account would remove. */
export function getAccountDeletionPreview(options?: RequestOptions): Promise<AccountDeletionPreview> {
  return api.get<AccountDeletionPreview>('/account/deletion-preview', options)
}

/**
 * `DELETE /account` (password re-authentication): `204` deleted, `202` the
 * deletion finishes in the background — either way every session of the
 * account has ended. A participant chooses what happens to their study data;
 * a researcher sends no choice. Wrong password: `403 INVALID_PASSWORD`.
 */
export async function deleteAccount(input: { password: string; choice?: DeletionChoice }): Promise<'deleted' | 'pending'> {
  const body = await api.del<{ status?: unknown } | undefined>('/account', undefined, input)
  return body && typeof body === 'object' && body.status === 'pending' ? 'pending' : 'deleted'
}

/* ---- Account links (API-CONTRACT.md "Auth"): password reset and email confirmation ---- */

/**
 * `POST /auth/password/forgot`: always `202`, whether or not an account has
 * this address (the email, if any, is written in `language`). `503
 * EMAIL_DELIVERY_UNAVAILABLE` on a server that cannot send email; `400
 * CAPTCHA_FAILED` when reCAPTCHA is on and did not vouch for `captchaToken`.
 */
export async function requestPasswordReset(input: { email: string; language?: ParticipantLanguage; captchaToken?: string }): Promise<void> {
  await api.post<unknown>('/auth/password/forgot', input)
}

/**
 * `POST /auth/password/reset`: the token of a reset link and the new password
 * (`204`; every session of the account ends — the person signs in again; the
 * address gets a "your password was changed" email in `language`).
 * `400 INVALID_TOKEN`: unknown, used, replaced or expired link.
 */
export async function resetPassword(input: { token: string; password: string; language?: ParticipantLanguage }): Promise<void> {
  await api.post<unknown>('/auth/password/reset', input)
}

/**
 * `POST /auth/account-links/check`: whether a link still works, without using
 * it (`200 { valid: true, expiresAt }`). `400 INVALID_TOKEN`: unknown, used,
 * replaced or expired link.
 */
export async function checkAccountLink(input: { token: string; purpose: 'password_reset' | 'email_verification' }): Promise<void> {
  await api.post<unknown>('/auth/account-links/check', input)
}

/** `POST /auth/email/verify`: the token of a confirmation link (no session needed). `400 INVALID_TOKEN` otherwise. */
export async function verifyEmail(token: string): Promise<void> {
  await api.post<unknown>('/auth/email/verify', { token })
}

/**
 * `POST /auth/email/verification`: a new confirmation link for the signed-in
 * account (`202`). `409` already confirmed, `429` too many links this hour,
 * `503 EMAIL_DELIVERY_UNAVAILABLE` on a server that cannot send email.
 */
export async function sendEmailVerification(input: { language?: ParticipantLanguage } = {}): Promise<void> {
  await api.post<unknown>('/auth/email/verification', input)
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

/** GET /videos/:id/related — `{ items }`, max 20 public related videos. */
export async function getRelated(id: string, options?: RequestOptions): Promise<VideoCard[]> {
  const res = await api.get<{ items: VideoCard[] }>(apiPath`/videos/${id}/related`, options)
  return Array.isArray(res?.items) ? res.items : []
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

/**
 * POST /videos/:id/view — counts a view deduped per viewer per 6 h (`counted`
 * says whether this call counted one); when authed also upserts watch history.
 */
export function postView(id: string): Promise<ViewResult> {
  return api.post<ViewResult>(apiPath`/videos/${id}/view`)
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
 * Wire shapes of the research endpoints. The JSON is typed here for callers;
 * `lib/experiments/*` validates and normalises every payload it keeps
 * (`isExperimentDraft`, `isExperimentDefinitionTables`) before it reaches the UI.
 */

/** Owner `GET /research/experiments/:id/database`: the complete draft, definition tables and row counts (contract C15). */
/** A video participants reported they could not play (`video_unavailable`; skipped for them). */
export interface ResearchUnavailableVideo {
  videoId: string
  participants: number
  lastReportedAt: string
}

export interface ResearchStudySummaryPayload {
  experiment: ExperimentDraft
  database: ExperimentDefinitionTables
  counts: ExperimentTableCounts
  /** Most reported first, at most 200. */
  unavailableVideos: ResearchUnavailableVideo[]
}

/** `DELETE …/synthetic-results` answer: the rows removed; the study stays locked when other data exists. */
export interface ResearchSyntheticResultsCleared {
  deleted: { users: number; interactions: number; questionnaireResponses: number; syntheticLlmCalls: number; rankingEvents: number }
  locked: boolean
}

/**
 * Removes a synthetic study's results (participants, interactions, answers, LLM
 * calls, ranking events) and resets its run state, so an obsolete or failed
 * run no longer locks the structure. 409 SYNTHETIC_RUN_ACTIVE while a run is
 * queued or running.
 */
export function clearResearchSyntheticResults(id: string): Promise<ResearchSyntheticResultsCleared> {
  return api.del<ResearchSyntheticResultsCleared>(apiPath`/research/experiments/${id}/synthetic-results`)
}

/** `GET /research/shared-datasets/:id/database`: the anonymized summary. */
export interface SharedDatasetSummaryPayload {
  experiment: ExperimentDraft
  database: ExperimentDefinitionTables
  counts: SharedDatasetTableCounts
}

/** Participant `GET /research/experiments/code/:code` (ETag-cached per study version). */
export interface ResearchParticipantStudyPayload {
  experiment: ExperimentDraft
  database: ExperimentDefinitionTables
}

/** `PUT /research/experiments/:id/database` body (strict: API-CONTRACT.md "Saving a study"). */
export interface ResearchExperimentSyncPayload {
  experiment: ExperimentSaveDraft
  database: ExperimentSyncDatabase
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

/** `POST /research/experiments/:id/videos/enrich`: the batch summary and the full rows it enriched (≤ 200). */
export interface ResearchVideoEnrichmentPayload {
  summary: ResearchVideoEnrichmentSummary
  videos: ExperimentVideoRow[]
}

/** One video of an imported YouTube playlist: its bare YouTube id, its title and its 0-based playlist position. */
export interface YouTubePlaylistItem {
  videoId: string
  title: string
  position: number
}

/** `POST /research/youtube/playlist-items`: the playlist's playable videos, in playlist order. */
export interface YouTubePlaylistImport {
  playlistId: string
  title?: string
  items: YouTubePlaylistItem[]
  /** Entries left out: private or deleted videos, and repeats of a video already listed. */
  skipped: { private: number; deleted: number; duplicate: number }
  /** The playlist has more videos than one import returns (the study limit, or the import's time limit). */
  truncated: boolean
  /** Entries in the playlist as YouTube counts them. */
  total: number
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
  /** `''` when there is no delivery error. */
  error: string
  sentAt: string | null
  acceptedAt: string | null
  /** Every invitation is issued with an expiry. */
  expiresAt: string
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
  /** The study's participant language: the invitation and study pages speak it. */
  participantLanguage: ParticipantLanguage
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

/**
 * `POST /research/experiments/code/:code/rank` body (contract C13). Omit
 * `candidateIds` to let the server rank every playable study video the
 * participant has not completed; `preview` (owner only) needs `algorithmId`
 * and records nothing.
 */
export interface ResearchRankRequest {
  participantId?: string
  algorithmId?: string
  candidateIds?: string[]
  sourceVideoId?: string
  limit: number
  preview?: boolean
}

/** `POST …/rank` answer: `slateId` is reused as the impressions' `recommendationSetId`. */
export interface ResearchRankResult {
  slateId: string
  algorithmId: string
  items: Array<{ videoId: string; score?: number }>
  fallback: boolean
  warnings: string[]
}

/** Server-side progress of one participant (contract C12), the source of truth for resuming. */
export interface ResearchParticipantProgress {
  /** Oldest completion first. */
  completedVideoIds: string[]
  completedVideoCount: number
  /** Videos the participant reported unavailable and did not complete (resolved: never shown or ranked again). */
  skippedVideoIds: string[]
  videoPhaseComplete: boolean
  questionnaireSubmitted: boolean
  completed: boolean
}

/**
 * `POST /research/experiments/:id/assignment` body: the participant id is
 * always server-assigned. This is the only request that sets the participant
 * row's `profile`; the contact consent is the account's (`updateAccount`).
 */
export interface ResearchAssignmentRequest {
  /** Recruitment id (e.g. a Prolific PID), or the imported participant id to claim in manual mode. */
  externalId?: string
  profile?: string
  /**
   * The participant's agreement to the study's consent text: the payload's
   * `consentTextHash`, required by the first join of a study that has one
   * (`409 CONSENT_REQUIRED` without it, `409 CONSENT_CHANGED` for an older text).
   */
  consentTextHash?: string
}

export interface ResearchParticipantAssignment {
  participantId: string
  externalId: string
  algorithmId: string
  assignmentSource: AlgorithmAssignmentSource
  progress: ResearchParticipantProgress
  /** The participant's own completion link once `progress.completed` (see `ResearchProgressResult`); "" before. */
  completionUrl: string
  /** The experiment owner joined outside preview: the rows are real study data. */
  ownerParticipant: boolean
}

/** `GET /research/experiments/:id/progress`; an owner without a binding gets `preview: true` and an empty progress. */
export interface ResearchProgressResult {
  participantId: string
  progress: ResearchParticipantProgress
  preview: boolean
  /**
   * Where the participant goes now (API-CONTRACT.md "Completion URL"): the
   * study's completion URL with their values filled in, only once the server
   * counts their study as completed; "" before, without a URL and in a preview.
   */
  completionUrl: string
}

export interface ResearchInteractionAcknowledgement {
  saved: boolean
  interactionId: string
  createdAt: string
  completedVideoCount: number
  skippedVideoCount: number
  videoPhaseComplete: boolean
}

/** `PUT /research/experiments/:id/database` answer: the new optimistic-concurrency version (contract C2). */
export interface ResearchExperimentSyncResult {
  syncVersion: number
  /**
   * The stored status after the save: a save never changes the status of an
   * existing experiment (only PATCH publishes, unpublishes or archives); a new
   * experiment starts with the status it was created with.
   */
  status: ExperimentStatus
  /** Server timestamps (a save never sends them). */
  createdAt: string
  updatedAt: string
  /** Non-blocking notes (`RESEARCH_SAVE_WARNING_CODES`), e.g. guessable manual-mode participant ids. */
  warnings: Array<{ code: string; message: string }>
}

export interface ResearchSyntheticRunStart {
  status: 'queued'
  estimatedCalls: number
}

/** `GET /research/capabilities` (researcher auth), validated field by field. */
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
 * names the offending requirement line; 409 ENVIRONMENT_QUOTA_EXCEEDED /
 * COMPUTE_QUOTA_EXCEEDED; 503 EXECUTOR_BUSY (Retry-After) / EXECUTOR_UNAVAILABLE;
 * 507 ENV_STORAGE_FULL.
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

/** `DELETE /research/environments/:id` — 409 ENVIRONMENT_IN_USE while any experiment (archived included) references it. */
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

export function getPublishedAlgorithms(params: PageParams = {}, options?: RequestOptions): Promise<Page<PublishedAlgorithmSummary>> {
  return api.get<Page<PublishedAlgorithmSummary>>(`/research/published-algorithms${qs({ cursor: params.cursor, limit: params.limit })}`, options)
}

/** Lists `readAllPages` stopped at its page cap while the server had more (`isTruncatedList`). */
const truncatedLists = new WeakSet<readonly unknown[]>()

/** True when this list (as returned by a `listAll…` helper) was cut at the page cap: the UI says so. */
export function isTruncatedList(list: readonly unknown[] | null | undefined): boolean {
  return Boolean(list) && truncatedLists.has(list as readonly unknown[])
}

/** Pages a listing to its end, bounded (`maxPages`) against a cursor that never ends. */
export async function readAllPages<T>(readPage: (cursor: string | null) => Promise<Page<T>>, maxPages = 40): Promise<T[]> {
  const items: T[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  for (let page = 0; page < maxPages; page += 1) {
    const result: Page<T> = await readPage(cursor)
    items.push(...(Array.isArray(result.items) ? result.items : []))
    cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : null
    if (!cursor || seen.has(cursor)) {
      cursor = null
      break
    }
    seen.add(cursor)
  }
  // The cap was reached with a next page still announced: the list is incomplete.
  if (cursor) truncatedLists.add(items)
  return items
}

/** The whole published-algorithm catalog (`nextCursor` followed; 100 per page, at most 40 pages). */
export function listAllPublishedAlgorithms(options?: RequestOptions): Promise<PublishedAlgorithmSummary[]> {
  return readAllPages((cursor) => getPublishedAlgorithms({ cursor, limit: 100 }, options))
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

/**
 * `POST /research/experiments/code/:code/rank` (contract C13). Undefined fields
 * are left out of the body (the schema is strict). 429 RATE_LIMITED carries
 * `retryAfterSeconds` on the thrown ApiError.
 */
export function rankResearchExperiment(code: string, input: ResearchRankRequest, options?: RequestOptions): Promise<ResearchRankResult> {
  const body: ResearchRankRequest = { limit: input.limit }
  if (input.participantId) body.participantId = input.participantId
  if (input.algorithmId) body.algorithmId = input.algorithmId
  if (input.candidateIds) body.candidateIds = input.candidateIds
  if (input.sourceVideoId) body.sourceVideoId = input.sourceVideoId
  if (input.preview) body.preview = true
  return api.post<ResearchRankResult>(apiPath`/research/experiments/code/${code}/rank`, body, options)
}

/** `GET /research/experiments/mine?limit&cursor` — one page of draft summaries (updatedAt desc, id desc). */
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

/**
 * `POST /research/experiments/:id/assignment` (contract C12). Idempotent:
 * joining again returns the same binding and fresh progress. Undefined fields
 * are left out (an omitted profile keeps the stored value).
 */
export function assignResearchExperimentParticipant(
  id: string,
  input: ResearchAssignmentRequest = {},
  options?: RequestOptions,
): Promise<ResearchParticipantAssignment> {
  const body: ResearchAssignmentRequest = {}
  if (input.externalId?.trim()) body.externalId = input.externalId.trim()
  if (input.profile !== undefined) body.profile = input.profile
  if (input.consentTextHash) body.consentTextHash = input.consentTextHash
  return api.post<ResearchParticipantAssignment>(apiPath`/research/experiments/${id}/assignment`, body, options)
}

/** `GET /research/experiments/:id/progress` — 403 before joining. */
export function getResearchExperimentProgress(id: string, options?: RequestOptions): Promise<ResearchProgressResult> {
  return api.get<ResearchProgressResult>(apiPath`/research/experiments/${id}/progress`, options)
}

/** Requires `experiment.syncVersion` to match the stored value; 409 CONFLICT otherwise (contract C2). */
export function saveResearchExperimentDatabase(
  id: string,
  payload: ResearchExperimentSyncPayload,
): Promise<ResearchExperimentSyncResult> {
  return api.put<ResearchExperimentSyncResult>(apiPath`/research/experiments/${id}/database`, payload)
}

/**
 * `POST …/interactions`: `user` is the participant reference only (`profile`/`contactAgain` → 400).
 * Idempotent per `interaction.interactionId`: re-sending the same id stores nothing new.
 */
export function appendResearchExperimentInteraction(
  id: string,
  payload: { user: ParticipantReference; interaction: ParticipantInteractionRow },
  options?: RequestOptions,
): Promise<ResearchInteractionAcknowledgement> {
  return api.post<ResearchInteractionAcknowledgement>(
    apiPath`/research/experiments/${id}/interactions`,
    payload,
    options,
  )
}

/**
 * `POST …/questionnaire-responses` — stored once per participant (contract
 * C12). Re-posting the same `submissionId` is an idempotent 200; any other
 * second submission is 409 QUESTIONNAIRE_ALREADY_SUBMITTED.
 */
export function submitResearchExperimentQuestionnaire(
  id: string,
  payload: {
    user: ParticipantReference
    submissionId: string
    responses: Array<{ questionId: string; answerText: string; answerValue: number | null }>
  },
  options?: RequestOptions,
): Promise<{ responses: ExperimentQuestionnaireResponseRow[] }> {
  return api.post<{ responses: ExperimentQuestionnaireResponseRow[] }>(
    apiPath`/research/experiments/${id}/questionnaire-responses`,
    payload,
    options,
  )
}

/** Owner study summary (contract C15): complete draft, definition tables, row counts. */
export function getResearchExperimentDatabase(id: string, options?: RequestOptions): Promise<ResearchStudySummaryPayload> {
  return api.get<ResearchStudySummaryPayload>(apiPath`/research/experiments/${id}/database`, options)
}

export interface TablePageParams {
  cursor?: string | null
  limit?: number
  /** Interactions table only: the rows of one source, newest first (its own cursors). */
  source?: InteractionSource
}

/** `GET /research/experiments/:id/tables/:table?limit&cursor` (owner): one keyset page plus the row count. */
export function getResearchExperimentTable<T = Record<string, unknown>>(
  id: string,
  table: ResearchTableName,
  params: TablePageParams = {},
  options?: RequestOptions,
): Promise<TablePage<T>> {
  return api.get<TablePage<T>>(
    `${apiPath`/research/experiments/${id}/tables/${table}`}${qs({ limit: params.limit, cursor: params.cursor, source: params.source })}`,
    options,
  )
}

/** One (arm, source, outcome, reason) group of an experiment's ranking events. */
export interface ResearchRankingSummaryGroup {
  algorithmId: string
  source: RankingEventSource
  outcome: RankingOutcome
  /** `''` when the attempt did not fall back and no custom stage failed. */
  reason: RankingReason
  count: number
  /** Events of the group whose `warnings` list is not empty. */
  withWarnings: number
  /** Sum of the group's `latencyMs` (average = latencyMsTotal / count). */
  latencyMsTotal: number
}

/**
 * `GET /research/experiments/:id/ranking-summary` (owner): every ranking event
 * of the experiment aggregated by the server (no row limit).
 */
export interface ResearchRankingSummary {
  total: number
  /** Oldest and newest event time (ISO), null without events. */
  firstAt: string | null
  lastAt: string | null
  groups: ResearchRankingSummaryGroup[]
  /** The most frequent warning texts (at most five), most frequent first. */
  topWarnings: Array<{ message: string; count: number }>
}

export function getResearchRankingSummary(id: string, options?: RequestOptions): Promise<ResearchRankingSummary> {
  return api.get<ResearchRankingSummary>(apiPath`/research/experiments/${id}/ranking-summary`, options)
}

/**
 * `GET /research/experiments/:id/export?format&table` (owner): the server
 * streams the attachment (CSV with a UTF-8 BOM and formula-injection guard, or
 * JSON); without `table`, JSON only, the whole study.
 */
export function downloadResearchExperimentExport(
  id: string,
  input: { format: ExportFormat; table?: ResearchTableName },
  options?: RequestOptions,
): Promise<DownloadedFile> {
  return api.download(
    `${apiPath`/research/experiments/${id}/export`}${qs({ format: input.format, table: input.table })}`,
    `${input.table ?? 'study'}.${input.format}`,
    options,
  )
}

/**
 * Participant view of a published study (contract C15). Sent with an ETag
 * (`cache-control: private, no-cache`): the browser revalidates and serves the
 * cached body on `304`, so nothing here may defeat its HTTP cache.
 */
export function getResearchExperimentByCode(code: string, options?: RequestOptions): Promise<ResearchParticipantStudyPayload> {
  return api.get<ResearchParticipantStudyPayload>(apiPath`/research/experiments/code/${code}`, options)
}

/**
 * `POST /research/experiments/:id/invitations/send` (contract C4/C16). Answers
 * fast; delivery happens in the background. `resendPending` re-issues every
 * unaccepted invitation (token rotated). 409 INVITATION_QUOTA_EXCEEDED when the
 * researcher's daily email cap would be exceeded (nothing is issued then).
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

/**
 * Reads a YouTube playlist with the researcher's own YouTube Data API key
 * (sent with this request only; the server never stores it). Errors:
 * `400 YOUTUBE_KEY_INVALID`, `404 PLAYLIST_NOT_FOUND`, `429 YOUTUBE_QUOTA_EXCEEDED`,
 * `503 YOUTUBE_UNAVAILABLE`, `403 EMAIL_NOT_VERIFIED`, `400 VALIDATION` (the link).
 */
export function importYouTubePlaylist(
  input: { playlist: string; youtubeApiKey: string },
  options?: RequestOptions,
): Promise<YouTubePlaylistImport> {
  return api.post<YouTubePlaylistImport>(
    '/research/youtube/playlist-items',
    { playlist: input.playlist.trim(), youtubeApiKey: input.youtubeApiKey.trim() },
    options,
  )
}

/** `PATCH /research/experiments/:id` (strict body) → the updated draft summary (no raw import fields). */
export function patchResearchExperiment(
  id: string,
  patch: { status?: ExperimentStatus; shareData?: boolean; shareAlgorithm?: boolean },
): Promise<{ experiment: ExperimentDraft }> {
  const body: { status?: ExperimentStatus; shareData?: boolean; shareAlgorithm?: boolean } = {}
  if (patch.status !== undefined) body.status = patch.status
  if (patch.shareData !== undefined) body.shareData = patch.shareData
  if (patch.shareAlgorithm !== undefined) body.shareAlgorithm = patch.shareAlgorithm
  return api.patch<{ experiment: ExperimentDraft }>(apiPath`/research/experiments/${id}`, body)
}

export function deleteResearchExperiment(id: string): Promise<void> {
  return api.del(apiPath`/research/experiments/${id}`)
}

/** `GET /research/shared-datasets` (researchers only; no study codes). */
export function getSharedResearchDatasets(params: PageParams = {}, options?: RequestOptions): Promise<Page<SharedResearchDatasetSummary>> {
  return api.get<Page<SharedResearchDatasetSummary>>(
    `/research/shared-datasets${qs({ cursor: params.cursor, limit: params.limit })}`,
    options,
  )
}

/** Every shared dataset (`nextCursor` followed; 50 per page, at most 40 pages). */
export function listAllSharedResearchDatasets(options?: RequestOptions): Promise<SharedResearchDatasetSummary[]> {
  return readAllPages((cursor) => getSharedResearchDatasets({ cursor, limit: 50 }, options))
}

/** Anonymized summary of a shared dataset (definition tables + counts). */
export function getSharedResearchDatasetDatabase(id: string, options?: RequestOptions): Promise<SharedDatasetSummaryPayload> {
  return api.get<SharedDatasetSummaryPayload>(apiPath`/research/shared-datasets/${id}/database`, options)
}

/** One keyset page of a shared (anonymized) table. */
export function getSharedResearchDatasetTable<T = Record<string, unknown>>(
  id: string,
  table: SharedResearchTableName,
  params: TablePageParams = {},
  options?: RequestOptions,
): Promise<TablePage<T>> {
  return api.get<TablePage<T>>(
    `${apiPath`/research/shared-datasets/${id}/tables/${table}`}${qs({ limit: params.limit, cursor: params.cursor, source: params.source })}`,
    options,
  )
}

/** Streamed export of a shared dataset (anonymized rows; whole-study JSON without `table`). */
export function downloadSharedResearchDatasetExport(
  id: string,
  input: { format: ExportFormat; table?: SharedResearchTableName },
  options?: RequestOptions,
): Promise<DownloadedFile> {
  return api.download(
    `${apiPath`/research/shared-datasets/${id}/export`}${qs({ format: input.format, table: input.table })}`,
    `shared-${input.table ?? 'dataset'}.${input.format}`,
    options,
  )
}
