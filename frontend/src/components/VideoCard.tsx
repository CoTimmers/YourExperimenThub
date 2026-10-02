import { Link } from 'react-router-dom'
import type { VideoCard as VideoCardData } from '../api/types.ts'
import { formatDuration, formatViews, timeAgo } from '../lib/format.ts'
import { formatCompactCount, formatTimeAgo, useParticipantLanguage, useParticipantStrings } from '../lib/i18n/participant.ts'
import { withResearchPreview } from '../lib/researchPreview.ts'
import Avatar from './Avatar.tsx'

/** Navigation state a study card hands the watch page (verified there against the slates this tab received). */
export interface StudyCardState {
  studySlate: { slateId: string; rank: number }
}

interface VideoCardProps {
  video: VideoCardData
  /** 'grid' (default): vertical card with channel avatar. 'row': compact horizontal card for related/sidebar lists. */
  variant?: 'grid' | 'row'
  /**
   * The study this card belongs to: the link opens the study watch page, the
   * channel is plain text (study pages never link to channels) and counts are
   * formatted in the study language.
   */
  experimentCode?: string
  /** One-based position in the server slate `slateId` (study cards). */
  rank?: number
  slateId?: string
  /** Keeps researcher previews read-only while navigating between study videos. */
  preview?: boolean
}

export default function VideoCard({ video, variant = 'grid', experimentCode, rank, slateId, preview = false }: VideoCardProps) {
  const t = useParticipantStrings()
  const language = useParticipantLanguage()
  const studyMode = Boolean(experimentCode)
  const watchUrl = studyMode
    ? withResearchPreview(`/watch/${encodeURIComponent(video.id)}?experiment=${encodeURIComponent(experimentCode ?? '')}`, preview)
    : `/watch/${video.id}`
  // The slate context travels in the navigation state, never in the URL: a
  // participant cannot claim another position by editing the address bar.
  const linkState: StudyCardState | undefined = studyMode && slateId && rank && rank > 0 ? { studySlate: { slateId, rank } } : undefined
  const stats = studyMode
    ? [
        t.format.views(video.viewCount, formatCompactCount(language, video.viewCount)),
        formatTimeAgo(language, video.publishedAt, t.format.justNow),
      ].filter(Boolean).join(' · ')
    : [`${formatViews(video.viewCount)} ${video.viewCount === 1 ? 'view' : 'views'}`, timeAgo(video.publishedAt)].filter(Boolean).join(' · ')
  const channelUrl = `/channel/${video.channel.handle}`

  return (
    <div className={variant === 'row' ? 'video-card video-card--row' : 'video-card'}>
      <Link to={watchUrl} state={linkState} className="video-card__thumb" tabIndex={-1}>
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
        {variant === 'grid' && (studyMode ? (
          <Avatar name={video.channel.displayName} color={video.channel.avatarColor} size={36} />
        ) : (
          <Link to={channelUrl} aria-label={video.channel.displayName}>
            <Avatar name={video.channel.displayName} color={video.channel.avatarColor} size={36} />
          </Link>
        ))}
        <div className="video-card__text">
          <Link to={watchUrl} state={linkState}>
            <h3 className="video-card__title" title={video.title}>
              {video.title}
            </h3>
          </Link>
          {studyMode ? (
            <span className="video-card__channel">{video.channel.displayName}</span>
          ) : (
            <Link to={channelUrl} className="video-card__channel">
              {video.channel.displayName}
            </Link>
          )}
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
