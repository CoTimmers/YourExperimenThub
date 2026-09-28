import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { VideoFull } from '../../api/types.ts'
import { formatViews, timeAgo } from '../../lib/format.ts'

/**
 * Collapsible description box: views · date · tags, description clamped to
 * two lines with a Show more / Show less toggle. While collapsed the toggle
 * button is stretched over the whole box (see `.watch-desc--collapsed` in
 * WatchStyles), so clicking anywhere expands it — YouTube-style — with a
 * single real button for keyboard and screen-reader users.
 */
export default function DescriptionBox({ video }: { video: VideoFull }) {
  const [expanded, setExpanded] = useState(false)

  const hasText = video.description.trim() !== ''
  const clampable = hasText && (video.description.length > 160 || video.description.includes('\n'))
  const views = `${formatViews(video.viewCount)} ${video.viewCount === 1 ? 'view' : 'views'}`
  const when = expanded
    ? new Date(video.publishedAt).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : timeAgo(video.publishedAt)

  const collapsed = !expanded && clampable

  return (
    <div className={collapsed ? 'watch-desc watch-desc--collapsed' : 'watch-desc'}>
      <div className="watch-desc__meta">
        {views} · {when}
        {video.tags.map((tag, i) => (
          <Link key={`${tag}-${i}`} className="watch-desc__tag" to={`/search?q=${encodeURIComponent(tag)}`}>
            #{tag}
          </Link>
        ))}
      </div>
      {hasText ? (
        <p className={collapsed ? 'watch-desc__text watch-desc__text--clamped' : 'watch-desc__text'}>
          {video.description}
        </p>
      ) : (
        <p className="watch-desc__text muted">No description</p>
      )}
      {clampable && (
        <button
          type="button"
          className="watch-desc__toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  )
}
