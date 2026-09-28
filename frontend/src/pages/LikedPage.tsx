import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { VideoCard as VideoCardData } from '../api/types.ts'
import { getLiked } from '../api/endpoints.ts'
import EmptyState from '../components/EmptyState.tsx'
import VideoCard from '../components/VideoCard.tsx'

function AlertIcon() {
  return (
    <svg
      width="72"
      height="72"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  )
}

function ThumbUpIcon({ size = 72 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3H14Z" />
      <path d="M7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
    </svg>
  )
}

/** Shimmer placeholder matching the row card layout. */
function RowSkeleton() {
  return (
    <div style={{ display: 'flex', gap: 8 }} aria-hidden="true">
      <div className="skeleton" style={{ width: 168, aspectRatio: '16 / 9', borderRadius: 8, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0, paddingTop: 2 }}>
        <div className="skeleton" style={{ height: 16, width: '70%', marginBottom: 8 }} />
        <div className="skeleton" style={{ height: 13, width: '40%', marginBottom: 6 }} />
        <div className="skeleton" style={{ height: 13, width: '30%' }} />
      </div>
    </div>
  )
}

export default function LikedPage() {
  const [items, setItems] = useState<VideoCardData[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [initialized, setInitialized] = useState(false)
  const seq = useRef(0)

  const loadPage = useCallback(async (fromCursor: string | null, signal?: AbortSignal) => {
    const id = ++seq.current
    setLoading(true)
    setError(null)
    try {
      const page = await getLiked({ cursor: fromCursor }, { signal })
      if (seq.current !== id) return
      setItems((prev) => (fromCursor ? prev.concat(page.items) : page.items))
      setCursor(page.nextCursor)
      setInitialized(true)
    } catch (err) {
      if (signal?.aborted || seq.current !== id) return
      setError(err instanceof Error ? err.message : 'Failed to load liked videos.')
    } finally {
      if (seq.current === id) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void loadPage(null, controller.signal)
    return () => controller.abort()
  }, [loadPage])

  // Infinite scroll sentinel (same pattern as VideoGrid, but for the row list).
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const latest = useRef({ loading, cursor, loadPage })
  latest.current = { loading, cursor, loadPage }

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        const cur = latest.current
        if (entries.some((e) => e.isIntersecting) && cur.cursor !== null && !cur.loading) {
          void cur.loadPage(cur.cursor)
        }
      },
      { rootMargin: '600px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // "Count-ish": the API pages the list, so show a lower bound while more pages remain.
  const countText = `${items.length}${cursor !== null ? '+' : ''} ${items.length === 1 && cursor === null ? 'video' : 'videos'}`

  const showInitialError = error !== null && items.length === 0
  const showEmpty = initialized && !loading && error === null && items.length === 0

  return (
    <div style={{ maxWidth: 880 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 24 }}>
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: '50%',
            background: 'var(--bg-raised)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <ThumbUpIcon size={28} />
        </div>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700 }}>Liked videos</h1>
          {initialized ? (
            <p className="muted" style={{ marginTop: 4 }}>
              {countText}
            </p>
          ) : (
            <div className="skeleton" style={{ width: 90, height: 13, marginTop: 6 }} />
          )}
        </div>
      </div>

      {showInitialError ? (
        <EmptyState
          title="Something went wrong"
          message={error ?? undefined}
          icon={<AlertIcon />}
          action={
            <button className="btn" onClick={() => void loadPage(null)}>
              Retry
            </button>
          }
        />
      ) : showEmpty ? (
        <EmptyState
          title="No liked videos yet"
          message="Videos you like will show up here."
          icon={<ThumbUpIcon />}
          action={
            <Link to="/" className="btn btn-primary">
              Browse videos
            </Link>
          }
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {items.map((video) => (
            <VideoCard key={video.id} video={video} variant="row" />
          ))}
          {loading &&
            Array.from({ length: items.length === 0 ? 8 : 3 }, (_, i) => <RowSkeleton key={`skeleton-${i}`} />)}
          {error !== null && items.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span className="form-error">{error}</span>
              <button className="btn" onClick={() => void loadPage(cursor)}>
                Retry
              </button>
            </div>
          )}
        </div>
      )}

      <div ref={sentinelRef} style={{ height: 1 }} aria-hidden="true" />
    </div>
  )
}
