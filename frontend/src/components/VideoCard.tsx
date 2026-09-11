import { Link } from 'react-router-dom'
import type { VideoCard as VideoCardData } from '../api/types.ts'
import { formatDuration, formatViews, timeAgo } from '../lib/format.ts'
import { withResearchPreview } from '../lib/researchPreview.ts'
import Avatar from './Avatar.tsx'

interface VideoCardProps {
  video: VideoCardData
  /** 'grid' (default): vertical card with channel avatar. 'row': compact horizontal card for related/sidebar lists. */
  variant?: 'grid' | 'row'
  experimentCode?: string
  /** One-based position in the recommendation set, persisted with participant feedback. */
  rank?: number
  /** Keeps researcher previews read-only while navigating between study videos. */
  preview?: boolean
}

export default function VideoCard({ video, variant = 'grid', experimentCode, rank, preview = false }: VideoCardProps) {
  const isExternalExperimentVideo = Boolean(experimentCode && video.id.includes(':'))
  const baseWatchUrl = isExternalExperimentVideo
    ? `/experiment/${encodeURIComponent(experimentCode ?? '')}?video=${encodeURIComponent(video.id)}`
    : experimentCode
    ? `/watch/${video.id}?experiment=${encodeURIComponent(experimentCode)}`
    : `/watch/${video.id}`
  const rankedWatchUrl = experimentCode && rank && rank > 0
    ? `${baseWatchUrl}${baseWatchUrl.includes('?') ? '&' : '?'}rank=${rank}`
    : baseWatchUrl
  const watchUrl = withResearchPreview(rankedWatchUrl, preview)
  const channelUrl = isExternalExperimentVideo ? watchUrl : `/channel/${video.channel.handle}`
  const views = `${formatViews(video.viewCount)} ${video.viewCount === 1 ? 'view' : 'views'}`
  const age = timeAgo(video.publishedAt)
  const stats = [views, age].filter(Boolean).join(' · ')

  return (
    <div className={variant === 'row' ? 'video-card video-card--row' : 'video-card'}>
      <Link to={watchUrl} className="video-card__thumb" tabIndex={-1}>
        {video.thumbnailUrl ? (
          <img src={video.thumbnailUrl} alt="" loading="lazy" />
        ) : (
          <div className="video-card__thumb-placeholder">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M8 5.5v13l11-6.5-11-6.5Z" />
            </svg>
          </div>
        )}
        <span className="video-card__duration">{formatDuration(video.durationSec)}</span>
      </Link>
      <div className="video-card__meta">
        {variant === 'grid' && (
          <Link to={channelUrl} aria-label={video.channel.displayName}>
            <Avatar name={video.channel.displayName} color={video.channel.avatarColor} size={36} />
          </Link>
        )}
        <div className="video-card__text">
          <Link to={watchUrl}>
            <h3 className="video-card__title" title={video.title}>
              {video.title}
            </h3>
          </Link>
          <Link to={channelUrl} className="video-card__channel">
            {video.channel.displayName}
          </Link>
          <div className="video-card__stats">
            {stats}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Shimmer placeholder matching the grid card layout. */
export function VideoCardSkeleton() {
  return (
    <div className="video-card" aria-hidden="true">
      <div className="skeleton" style={{ aspectRatio: '16 / 9', borderRadius: 'var(--radius)' }} />
      <div className="video-card__meta">
        <div className="skeleton" style={{ width: 36, height: 36, borderRadius: '50%', flexShrink: 0 }} />
        <div className="video-card__text">
          <div className="skeleton" style={{ height: 16, width: '90%', marginBottom: 8 }} />
          <div className="skeleton" style={{ height: 13, width: '60%' }} />
        </div>
      </div>
    </div>
  )
}
