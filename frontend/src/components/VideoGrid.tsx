import { useEffect, useRef } from 'react'
import type { VideoCard as VideoCardData } from '../api/types.ts'
import VideoCard, { VideoCardSkeleton } from './VideoCard.tsx'

interface VideoGridProps {
  videos: VideoCardData[]
  /** True while a page is being fetched — shows skeletons and pauses the sentinel. */
  loading?: boolean
  /** True when a nextCursor is available. */
  hasMore?: boolean
  /** Called when the IntersectionObserver sentinel nears the viewport (infinite scroll). */
  loadMore?: () => void
  /** Skeletons shown during the initial load (default 12). */
  skeletonCount?: number
  /** Study feed: the study code (cards open the study watch page) and the server slate the order comes from. */
  experimentCode?: string
  slate?: { slateId: string; videoIds: readonly string[] } | null
  preview?: boolean
}

/**
 * Responsive video grid with skeleton state and infinite scroll.
 * Typical usage: render with items so far; on sentinel hit, fetch the next
 * cursor page and append.
 */
export default function VideoGrid({
  videos,
  loading = false,
  hasMore = false,
  loadMore,
  skeletonCount = 12,
  experimentCode,
  slate,
  preview = false,
}: VideoGridProps) {
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const latest = useRef({ loading, hasMore, loadMore })
  latest.current = { loading, hasMore, loadMore }

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        const cur = latest.current
        if (entries.some((e) => e.isIntersecting) && cur.hasMore && !cur.loading) cur.loadMore?.()
      },
      { rootMargin: '600px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const skeletons = loading ? (videos.length === 0 ? skeletonCount : 4) : 0

  return (
    <>
      <div className="video-grid">
        {videos.map((video) => {
          // Study feeds carry each card's position in the server slate to the watch page (verified there).
          const position = slate ? slate.videoIds.indexOf(video.id) + 1 : 0
          return (
            <VideoCard
              key={video.id}
              video={video}
              experimentCode={experimentCode}
              rank={position > 0 ? position : undefined}
              slateId={slate?.slateId || undefined}
              preview={preview}
            />
          )
        })}
        {Array.from({ length: skeletons }, (_, i) => (
          <VideoCardSkeleton key={`skeleton-${i}`} />
        ))}
      </div>
      <div ref={sentinelRef} className="grid-sentinel" aria-hidden="true" />
    </>
  )
}
