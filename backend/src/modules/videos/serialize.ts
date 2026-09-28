import type { User, Video } from '@prisma/client';
import { toPublicChannel } from '../../lib/serialize.js';
import { signMediaToken } from '../auth/tokens.js';

export { isVisibleTo } from '../../lib/videos.js';

export type Reaction = 'like' | 'dislike' | 'none';

// `authVersion` is only consumed by the media-token mint below; the public
// channel shape never exposes it.
export type CardChannel = Pick<User, 'id' | 'handle' | 'displayName' | 'avatarColor' | 'authVersion'>;
export type FullChannel = CardChannel & Pick<User, 'subscriberCount'>;

/** Tags are stored as a normalized comma-separated string; expose as string[]. */
export function parseTags(tags: string): string[] {
  return tags ? tags.split(',').filter((t) => t.length > 0) : [];
}

// Media URLs are server-minted paths, never storage paths. Private videos get
// a ?t= media token on BOTH urls because <video>/<img> cannot send
// Authorization headers; the token is scoped to this video, its owner and the
// owner's current authVersion.
function mediaUrls(
  v: Pick<Video, 'id' | 'ownerId' | 'visibility' | 'thumbPath'> & { owner: Pick<User, 'authVersion'> },
): { streamUrl: string; thumbnailUrl: string | null } {
  const qs = v.visibility === 'private' ? `?t=${signMediaToken(v.ownerId, v.owner.authVersion, v.id)}` : '';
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
export function toVideoStudio(v: Video & { owner: Pick<User, 'authVersion'> }) {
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
