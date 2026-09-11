import type { PromptVideo } from './synthetic-prompts.js';

export interface SyntheticHistoryEntry {
  videoId: string;
  title: string;
  rating?: number;
  liked?: boolean;
  watchTimeMs?: number;
  clicked?: boolean;
  textFeedback?: string;
}

export interface RankingInteraction {
  participantId: string;
  videoId: string;
  eventType: string;
  rating: string;
  liked: string;
  watchTimeMs: string;
  metadata: string;
  createdAt?: string | Date;
}

function stableHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export interface SyntheticRankableVideo extends PromptVideo {
  publishedAt: string;
  viewCount: string;
  likeCount: string;
  commentCount: string;
  position: number;
}

export function stableSyntheticVideoOrder<T extends { videoId: string }>(videos: T[], seed: string): T[] {
  return [...videos].sort(
    (left, right) => stableHash(`${seed}:${left.videoId}`) - stableHash(`${seed}:${right.videoId}`),
  );
}
