import type { VideoCard } from '../api/types.ts'
import type { ExperimentDisplayVideoItem } from './experiments.ts'

function metadataNumber(value: string): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0
}

/** Playable study videos (definition rows of the study payload) as feed/related cards. */
export function researcherVideoCards(items: ExperimentDisplayVideoItem[]): VideoCard[] {
  return items
    .filter((item) => item.source !== 'unsupported' && item.playable)
    .map((item) => ({
      id: item.id,
      title: item.title,
      thumbnailUrl: item.thumbnailUrl,
      durationSec: item.durationSeconds,
      viewCount: metadataNumber(item.viewCount),
      publishedAt: item.publishedAt,
      channel: {
        id: `research-${item.source}`,
        handle: `research-${item.source}`,
        displayName: item.channelTitle || (item.source === 'youtube' ? 'YouTube' : 'Research dataset'),
        avatarColor: '#6b7280',
      },
    }))
}
