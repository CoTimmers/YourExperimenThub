import type { Video } from '@prisma/client';
import { z } from 'zod';
import { config } from '../../config.js';
import { readExternalResponseJson } from '../../lib/http-response.js';
import { prisma } from '../../lib/prisma.js';

export interface RecommendationCandidate {
  id: string;
  title: string;
  description: string;
  tags: string[];
  channelId: string;
  publishedAt: string;
  viewCount: number;
  likeCount: number;
  dislikeCount: number;
  commentCount: number;
}

export interface RecommendationProfile {
  userId: string | null;
  likedVideoIds: string[];
  dislikedVideoIds: string[];
  watchedVideoIds: string[];
  subscribedChannelIds: string[];
  recentTags: string[];
}

export interface RankedRecommendation {
  videoId: string;
  score?: number;
  reason?: string;
}

type RecommendationVideo = Pick<
  Video,
  | 'id'
  | 'ownerId'
  | 'title'
  | 'description'
  | 'tags'
  | 'publishedAt'
  | 'viewCount'
  | 'likeCount'
  | 'dislikeCount'
  | 'commentCount'
>;

const RankedItemSchema = z.object({
  videoId: z.string().min(1),
  score: z.number().optional(),
  reason: z.string().max(200).optional(),
});

// Recommender contract: at most this many candidates per request (the
// service answers 400 above it). Callers curate far fewer; the cap is a
// guarantee, not a target.
export const MAX_RECOMMENDER_CANDIDATES = 2000;

const RankedResponseSchema = z.object({
  items: z.array(RankedItemSchema).max(500),
  nextCursor: z.string().nullable().optional(),
});

function splitTags(tags: string): string[] {
  return tags ? tags.split(',').filter((tag) => tag.length > 0) : [];
}

export function toRecommendationCandidate(video: RecommendationVideo): RecommendationCandidate {
  return {
    id: video.id,
    title: video.title,
    description: video.description,
    tags: splitTags(video.tags),
    channelId: video.ownerId,
    publishedAt: video.publishedAt.toISOString(),
    viewCount: video.viewCount,
    likeCount: video.likeCount,
    dislikeCount: video.dislikeCount,
    commentCount: video.commentCount,
  };
}

export async function loadRecommendationProfile(userId: string | undefined): Promise<RecommendationProfile> {
  if (!userId) {
    return {
      userId: null,
      likedVideoIds: [],
      dislikedVideoIds: [],
      watchedVideoIds: [],
      subscribedChannelIds: [],
      recentTags: [],
    };
  }

  const [reactions, history, subscriptions] = await Promise.all([
    prisma.videoReaction.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { videoId: 'desc' }],
      take: 80,
      include: { video: { select: { tags: true } } },
    }),
    prisma.watchHistory.findMany({
      where: { userId, video: { visibility: 'public' } },
      orderBy: [{ watchedAt: 'desc' }, { videoId: 'desc' }],
      take: 80,
      include: { video: { select: { tags: true } } },
    }),
    prisma.subscription.findMany({
      where: { subscriberId: userId },
      // The 200 most recent: without an order PostgreSQL may return any 200.
      orderBy: [{ createdAt: 'desc' }, { channelId: 'desc' }],
      select: { channelId: true },
      take: 200,
    }),
  ]);

  const likedVideoIds: string[] = [];
  const dislikedVideoIds: string[] = [];
  const watchedVideoIds = history.map((row) => row.videoId);
  const tagWeights = new Map<string, number>();

  for (const row of reactions) {
    if (row.type === 'like') likedVideoIds.push(row.videoId);
    else if (row.type === 'dislike') dislikedVideoIds.push(row.videoId);
    const weight = row.type === 'like' ? 3 : row.type === 'dislike' ? -2 : 0;
    for (const tag of splitTags(row.video.tags)) {
      tagWeights.set(tag, (tagWeights.get(tag) ?? 0) + weight);
    }
  }

  for (const row of history) {
    for (const tag of splitTags(row.video.tags)) {
      tagWeights.set(tag, (tagWeights.get(tag) ?? 0) + 1);
    }
  }

  const recentTags = Array.from(tagWeights.entries())
    .filter(([, weight]) => weight > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 30)
    .map(([tag]) => tag);

  return {
    userId,
    likedVideoIds,
    dislikedVideoIds,
    watchedVideoIds,
    subscribedChannelIds: subscriptions.map((sub) => sub.channelId),
    recentTags,
  };
}

function recommenderEndpoint(path: string): string | null {
  if (!config.RECOMMENDER_URL) return null;
  try {
    return new URL(path, config.RECOMMENDER_URL.endsWith('/') ? config.RECOMMENDER_URL : `${config.RECOMMENDER_URL}/`)
      .toString();
  } catch {
    return null;
  }
}

async function postToRecommender(path: string, payload: unknown): Promise<RankedRecommendation[] | null> {
  const url = recommenderEndpoint(path);
  if (!url) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.RECOMMENDER_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const parsed = RankedResponseSchema.safeParse(await readExternalResponseJson<unknown>(res));
    return parsed.success ? parsed.data.items : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function rankCandidatesLocally(
  profile: RecommendationProfile,
  candidates: RecommendationCandidate[],
): RankedRecommendation[] {
  const liked = new Set(profile.likedVideoIds);
  const disliked = new Set(profile.dislikedVideoIds);
  const watched = new Set(profile.watchedVideoIds);
  const subscribed = new Set(profile.subscribedChannelIds);
  const recentTags = new Set(profile.recentTags);
  const now = Date.now();

  const scored = candidates.map((video) => {
    const ageDays = Math.max(0, (now - Date.parse(video.publishedAt)) / 86_400_000);
    const freshness = 1 / (1 + ageDays / 14);
    const engagement =
      Math.log1p(video.viewCount) * 0.45 +
      Math.log1p(video.likeCount) * 0.95 +
      Math.log1p(video.commentCount) * 0.55 -
      Math.log1p(video.dislikeCount) * 0.35;
    const tagOverlap = video.tags.filter((tag) => recentTags.has(tag)).length;
    let score = engagement + freshness * 1.2;
    if (subscribed.has(video.channelId)) score += 2;
    if (tagOverlap > 0) score += tagOverlap * 1.1;
    if (liked.has(video.id)) score += 0.8;
    if (disliked.has(video.id)) score -= 2.5;
    if (watched.has(video.id)) score -= 1.2;
    return { videoId: video.id, score };
  });

  return scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.videoId.localeCompare(b.videoId));
}

export function orderCandidatesByRank<T extends { id: string }>(
  rows: T[],
  ranked: RankedRecommendation[],
): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const ordered: T[] = [];
  for (const item of ranked) {
    const row = byId.get(item.videoId);
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    ordered.push(row);
  }
  for (const row of rows) {
    if (!seen.has(row.id)) ordered.push(row);
  }
  return ordered;
}

function boundedCandidates<T extends { candidates: RecommendationCandidate[] }>(input: T): T {
  return input.candidates.length > MAX_RECOMMENDER_CANDIDATES
    ? { ...input, candidates: input.candidates.slice(0, MAX_RECOMMENDER_CANDIDATES) }
    : input;
}

export function rankHomeWithRecommender(input: {
  profile: RecommendationProfile;
  candidates: RecommendationCandidate[];
  limit: number;
  offset: number;
}): Promise<RankedRecommendation[] | null> {
  return postToRecommender('/recommendations/home', boundedCandidates(input));
}

export function rankRelatedWithRecommender(input: {
  profile: RecommendationProfile;
  sourceVideo: RecommendationCandidate;
  candidates: RecommendationCandidate[];
  limit: number;
}): Promise<RankedRecommendation[] | null> {
  return postToRecommender('/recommendations/related', boundedCandidates(input));
}
