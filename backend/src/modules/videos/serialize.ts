import type { User, Video } from '@prisma/client';
import { toPublicChannel } from '../../lib/serialize.js';
import { signMediaToken } from '../auth/tokens.js';

export type Reaction = 'like' | 'dislike' | 'none';

export type CardChannel = Pick<User, 'id' | 'handle' | 'displayName' | 'avatarColor'>;
export type FullChannel = CardChannel & Pick<User, 'subscriberCount'>;

/** Tags are stored as a normalized comma-separated string; expose as string[]. */
export function parseTags(tags: string): string[] {
  return tags ? tags.split(',').filter((t) => t.length > 0) : [];
}

/**
 * The single visibility rule (API-CONTRACT.md): public and unlisted are
 * reachable by anyone holding the id; private is owner-only and must look
 * like a 404 to everyone else.
 */
export function isVisibleTo(video: Pick<Video, 'visibility' | 'ownerId'>, userId?: string): boolean {
  return video.visibility !== 'private' || video.ownerId === userId;
}

// Media URLs are server-minted paths, never storage paths. Private videos get
// a ?t= media token on BOTH urls because <video>/<img> cannot send
// Authorization headers; the token is scoped to this video and its owner.
function mediaUrls(v: Pick<Video, 'id' | 'ownerId' | 'visibility' | 'thumbPath'>): {
  streamUrl: string;
  thumbnailUrl: string | null;
} {
  const qs = v.visibility === 'private' ? `?t=${signMediaToken(v.ownerId, v.id)}` : '';
  return {
    streamUrl: `/media/videos/${v.id}/stream${qs}`,
    thumbnailUrl: v.thumbPath ? `/media/videos/${v.id}/thumb${qs}` : null,
  };
}

export function toVideoCard(v: Video & { owner: CardChannel }) {
  return {
    id: v.id,
    title: v.title,
    thumbnailUrl: mediaUrls(v).thumbnailUrl,
    durationSec: v.durationSec,
    viewCount: v.viewCount,
    publishedAt: v.publishedAt,
    channel: toPublicChannel(v.owner),
  };
}

export function toVideoFull(
  v: Video & { owner: FullChannel },
  viewer: { myReaction: Reaction; isSubscribed: boolean },
) {
  const urls = mediaUrls(v);
  return {
    ...toVideoCard(v),
    description: v.description,
    tags: parseTags(v.tags),
    likeCount: v.likeCount,
    dislikeCount: v.dislikeCount,
    commentCount: v.commentCount,
    visibility: v.visibility,
    streamUrl: urls.streamUrl,
    myReaction: viewer.myReaction,
    channel: {
      ...toPublicChannel(v.owner),
      subscriberCount: v.owner.subscriberCount,
      isSubscribed: viewer.isSubscribed,
    },
  };
}

/** Studio shape: card fields + moderation counters, channel omitted (it's yours). */
export function toVideoStudio(v: Video) {
  return {
    id: v.id,
    title: v.title,
    thumbnailUrl: mediaUrls(v).thumbnailUrl,
    durationSec: v.durationSec,
    viewCount: v.viewCount,
    publishedAt: v.publishedAt,
    visibility: v.visibility,
    likeCount: v.likeCount,
    dislikeCount: v.dislikeCount,
    commentCount: v.commentCount,
  };
}
