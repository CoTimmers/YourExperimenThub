import type { Prisma, Video } from '@prisma/client';
import { notFound } from './errors.js';
import { prisma } from './prisma.js';

// Video access helpers shared by the videos, comments, channels, subscriptions
// and history modules. Card serialization itself lives in
// modules/videos/serialize.ts (the single owner of the API-CONTRACT.md shapes).

// Owner fields joined into card/full shapes. `authVersion` never leaves the
// server: it is embedded in the media tokens minted for private videos so a
// password change invalidates outstanding media URLs.
export const CARD_OWNER_SELECT = {
  id: true,
  handle: true,
  displayName: true,
  avatarColor: true,
  authVersion: true,
} as const;
export const FULL_OWNER_SELECT = { ...CARD_OWNER_SELECT, subscriberCount: true } as const;

/**
 * Accounts that have a public channel. Participant accounts do not
 * (API-CONTRACT.md "Channels"): their channel pages answer 404 like an
 * unknown handle, nobody can subscribe to them and search never matches
 * their names, so taking part in a study never creates a findable identity.
 */
export const PUBLIC_CHANNEL_ACCOUNT = { accountType: { not: 'participant' } } satisfies Prisma.UserWhereInput;

/**
 * The single visibility rule (API-CONTRACT.md): public and unlisted are
 * reachable by anyone holding the id; private is owner-only and must look
 * like a 404 to everyone else.
 */
export function isVisibleTo(video: Pick<Video, 'visibility' | 'ownerId'>, userId?: string): boolean {
  return video.visibility !== 'private' || video.ownerId === userId;
}

// Visibility convention applied before any per-video action (comments,
// reactions, views, related): private videos 404 for everyone but the owner —
// existence is never revealed.
export async function loadVisibleVideo(videoId: string, userId: string | undefined) {
  const video = await prisma.video.findUnique({
    where: { id: videoId },
    select: {
      id: true,
      ownerId: true,
      visibility: true,
      title: true,
      description: true,
      tags: true,
      publishedAt: true,
      viewCount: true,
      likeCount: true,
      dislikeCount: true,
      commentCount: true,
    },
  });
  if (!video || !isVisibleTo(video, userId)) throw notFound('Video not found');
  return video;
}

/**
 * Whether `userId` has a platform video to build a study on: a public video
 * (anyone's), or one of their own unlisted uploads (unlisted videos play in
 * studies; private ones never do). One indexed probe, no count.
 */
export async function studyPlatformVideosAvailable(userId: string): Promise<boolean> {
  const video = await prisma.video.findFirst({
    where: { OR: [{ visibility: 'public' }, { ownerId: userId, visibility: 'unlisted' }] },
    select: { id: true },
  });
  return video !== null;
}
