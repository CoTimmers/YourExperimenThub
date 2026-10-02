/**
 * TypeScript mirrors of every shape in API-CONTRACT.md.
 * IDs are opaque UUID strings; timestamps are ISO-8601 strings.
 */

import type { VideoFormat } from '../lib/experimentContract.ts'

export type Visibility = 'public' | 'unlisted' | 'private'
export type Reaction = 'like' | 'dislike' | 'none'
export type FeedSort = 'recommended' | 'latest' | 'popular'
export type SearchSort = 'relevance' | 'date' | 'views'
export type CommentSort = 'top' | 'new'
export type AccountType = 'researcher' | 'participant'

/** Pagination envelope for every list endpoint. `nextCursor` is opaque — echo it verbatim, never parse it. */
export interface Page<T> {
  items: T[]
  nextCursor: string | null
}

/** Research table page (`GET …/tables/:table`, contract C15): a keyset page plus the table's row count. */
export interface TablePage<T> extends Page<T> {
  total: number
}

/** Own user (from /auth/*). Public shapes never include `email`. */
export interface User {
  id: string
  email: string
  handle: string
  displayName: string
  description: string
  avatarColor: string
  /** Server-authoritative product role. */
  accountType: AccountType
  createdAt: string
  /** Participants' "may contact me again for future studies" consent (false for researchers); PATCH /account. */
  contactAgain: boolean
  /** When `contactAgain` was last chosen (null for researchers). */
  contactAgainUpdatedAt: string | null
  /**
   * The owner opened an email confirmation (or password reset) link.
   * Researchers need it for research actions while the server requires it
   * (`GET /capabilities` → `emailVerificationRequired`).
   */
  emailVerified: boolean
  /**
   * A platform administrator (the "Administration" pages, `/admin`). Granted
   * and revoked by the operator only (OPERATIONS.md "Administrators"); the
   * server always sends it, absent counts as false.
   */
  isAdmin?: boolean
  /**
   * The Terms of Use version the account accepted (`''` = none) and when.
   * When it is not the version in force (`TERMS_VERSION` plus the server's
   * optional services, `termsVersionShown`), the app
   * asks for the new terms before anything else (`TermsGate`).
   */
  termsVersion: string
  termsAcceptedAt: string | null
}

export interface PublishedAlgorithmSummary {
  id: string
  name: string
  description: string
  version: number
  authorDisplayName: string
  isOwner?: boolean
  ownedByMe?: boolean
  contractVersion: 'candidate-context-v1'
  createdAt: string
  updatedAt: string
}

/** One catalog version (`GET /research/published-algorithms/:id`), including its full source. */
export interface PublishedAlgorithmDetail extends PublishedAlgorithmSummary {
  source: string
  checksum: string
}

/**
 * A catalog version pinned as an experiment arm (`experiment.publishedAlgorithms[]`).
 * The server schema is strict and re-resolves every reference to the stored
 * version, so these exact keys are sent back; `source` is `''` in participant
 * payloads and in shared datasets whose owner does not share the algorithm.
 */
export interface PublishedAlgorithmSnapshot {
  publicationId: string
  name: string
  version: number
  authorDisplayName: string
  description: string
  source: string
  contractVersion: 'candidate-context-v1'
  /** SHA-256 of the source, 64 lowercase hex characters. */
  checksum: string
}

/** Embedded channel reference on videos/comments (comment `author` has the same shape). */
export interface ChannelRef {
  id: string
  handle: string
  displayName: string
  avatarColor: string
}

/** Full channel page shape (GET /channels/:handle). */
export interface Channel extends ChannelRef {
  description: string
  subscriberCount: number
  videoCount: number
  isSubscribed: boolean
  createdAt: string
}

/** Item of GET /subscriptions ("channel card"). */
export interface ChannelCard extends ChannelRef {
  subscriberCount: number
}

/** Video card — feeds, search, related, channel videos, liked, subs feed. */
export interface VideoCard {
  id: string
  title: string
  thumbnailUrl: string | null
  durationSec: number
  viewCount: number
  publishedAt: string
  channel: ChannelRef
}

/** Channel embedded on the full (watch) video shape. */
export interface WatchChannel extends ChannelRef {
  subscriberCount: number
  isSubscribed: boolean
}

/** Full video shape (GET /videos/:id, POST /videos, PATCH /videos/:id). */
export interface VideoFull extends Omit<VideoCard, 'channel'> {
  description: string
  tags: string[]
  likeCount: number
  dislikeCount: number
  commentCount: number
  visibility: Visibility
  streamUrl: string
  myReaction: Reaction
  channel: WatchChannel
}

/** Studio shape (GET /videos/mine) — card fields + counters, channel omitted. */
export interface VideoStudio extends Omit<VideoCard, 'channel'> {
  visibility: Visibility
  likeCount: number
  dislikeCount: number
  commentCount: number
}

/**
 * One `GET /research/shared-datasets` entry (researchers only). Never carries
 * the study code: for open studies it is a participant credential (contract C15).
 */
export interface SharedResearchDatasetSummary {
  id: string
  name: string
  ownerDisplayName: string
  datasetName: string
  videoFormat: VideoFormat
  participantCount: number
  videoCount: number
  userCount: number
  interactionCount: number
  algorithmCount: number
  updatedAt: string
  createdAt: string
}

/** History item: a video card + when it was watched. */
export interface HistoryItem extends VideoCard {
  watchedAt: string
}

export interface Comment {
  id: string
  videoId: string
  parentId: string | null
  text: string
  likeCount: number
  replyCount: number
  createdAt: string
  edited: boolean
  author: ChannelRef
  myLike: boolean
}

/**
 * POST /auth/register, /auth/login, /auth/refresh, PATCH /auth/password.
 * The refresh token travels in an HttpOnly cookie and never appears here.
 */
export interface AuthResponse {
  user: User
  accessToken: string
}

/** How researchers may self-register on this server (GET /auth/registration-options). */
export type ResearcherSignupMode = 'open' | 'code' | 'closed'

export interface RegistrationOptions {
  researcherSignup: ResearcherSignupMode
}

/** POST /videos/:id/view response: `counted` is false when this viewer's view was already counted in the current 6-hour window. */
export interface ViewResult {
  counted: boolean
}

/** PUT /videos/:id/reaction response. */
export interface ReactionResult {
  myReaction: Reaction
  likeCount: number
  dislikeCount: number
}

/** PUT /subscriptions/:handle response. */
export interface SubscriptionResult {
  subscribed: boolean
  subscriberCount: number
}

/** PUT /comments/:id/like response. */
export interface CommentLikeResult {
  myLike: boolean
  likeCount: number
}

/** Error envelope every non-2xx JSON response uses. */
export interface ApiErrorBody {
  error: { code: string; message: string }
}
