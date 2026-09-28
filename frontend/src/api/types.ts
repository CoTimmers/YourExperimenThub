/**
 * TypeScript mirrors of every shape in API-CONTRACT.md.
 * IDs are opaque UUID strings; timestamps are ISO-8601 strings.
 */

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

/** Immutable source snapshot. Participant responses redact `source`. */
export interface PublishedAlgorithmDetail extends PublishedAlgorithmSummary {
  source: string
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

export interface SharedResearchDatasetSummary {
  id: string
  code: string
  name: string
  ownerDisplayName: string
  datasetName: string
  videoFormat: string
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
