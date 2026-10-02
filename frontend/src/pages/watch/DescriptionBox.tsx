import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { VideoFull } from '../../api/types.ts'
import type { ParticipantLanguage } from '../../lib/experimentContract.ts'
import { formatViews, timeAgo } from '../../lib/format.ts'
import { formatCompactCount, formatLongDate, formatTimeAgo, type ParticipantStrings } from '../../lib/i18n/participant.ts'

/** Study watch pages: the study language, and the study's own snapshot of the counts (never the live counters). */
export interface StudyDescription {
  language: ParticipantLanguage
  strings: ParticipantStrings
  /** View count of the study's video table, or null to show none. */
  viewCount: number | null
  /** Publication date of the study's video table ("" = the platform video's own). */
  publishedAt: string
}

/**
 * Collapsible description box: views · date · tags, description clamped to
 * two lines with a Show more / Show less toggle. While collapsed the toggle
 * button is stretched over the whole box (see `.watch-desc--collapsed` in
 * WatchStyles), so clicking anywhere expands it — YouTube-style — with a
 * single real button for keyboard and screen-reader users. In a study the
 * tags are plain text (no search links) and the texts follow the study language.
 */
export default function DescriptionBox({ video, study }: { video: VideoFull; study?: StudyDescription }) {
  const [expanded, setExpanded] = useState(false)

  const hasText = video.description.trim() !== ''
  const clampable = hasText && (video.description.length > 160 || video.description.includes('\n'))
  const views = study
    ? study.viewCount === null ? '' : study.strings.format.views(study.viewCount, formatCompactCount(study.language, study.viewCount))
    : `${formatViews(video.viewCount)} ${video.viewCount === 1 ? 'view' : 'views'}`
  const studyDate = study?.publishedAt || video.publishedAt
  const when = study
    ? expanded ? formatLongDate(study.language, studyDate) : formatTimeAgo(study.language, studyDate, study.strings.format.justNow)
    : expanded
      ? new Date(video.publishedAt).toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })
      : timeAgo(video.publishedAt)

  const collapsed = !expanded && clampable
  const meta = [views, when].filter(Boolean).join(' · ')

  return (
    <div className={collapsed ? 'watch-desc watch-desc--collapsed' : 'watch-desc'}>
      <div className="watch-desc__meta">
        {meta}
        {video.tags.map((tag, i) => (study ? (
          <span key={`${tag}-${i}`} className="watch-desc__tag watch-desc__tag--plain">#{tag}</span>
        ) : (
          <Link key={`${tag}-${i}`} className="watch-desc__tag" to={`/search?q=${encodeURIComponent(tag)}`}>
            #{tag}
          </Link>
        )))}
      </div>
      {hasText ? (
        <p className={collapsed ? 'watch-desc__text watch-desc__text--clamped' : 'watch-desc__text'}>
          {video.description}
        </p>
      ) : (
        <p className="watch-desc__text muted">{study ? study.strings.format.noDescription : 'No description'}</p>
      )}
      {clampable && (
        <button
          type="button"
          className="watch-desc__toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (study ? study.strings.format.showLess : 'Show less') : (study ? study.strings.format.showMore : 'Show more')}
        </button>
      )}
    </div>
  )
}
