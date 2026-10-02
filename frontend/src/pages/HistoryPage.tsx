import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { HistoryItem } from '../api/types.ts'
import { clearHistory, getHistory } from '../api/endpoints.ts'
import EmptyState from '../components/EmptyState.tsx'
import VideoCard from '../components/VideoCard.tsx'
import { timeAgo } from '../lib/format.ts'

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

function HistoryIcon() {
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
      <path d="M3 12a9 9 0 1 0 2.6-6.3L3 8.3" />
      <path d="M3 3v5.3h5.3" />
      <path d="M12 7v5l3.5 2" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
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

/** "Today" / "Yesterday" / "March 5" (year added when not the current one). */
function dayLabel(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diffDays = Math.round((dayStart(now) - dayStart(d)) / 86400000)
  if (diffDays <= 0) return 'Today'
  if (diffDays === 1) return 'Yesterday'
  const opts: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric' }
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric'
  return d.toLocaleDateString(undefined, opts)
}

export default function HistoryPage() {
  const [items, setItems] = useState<HistoryItem[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [initialized, setInitialized] = useState(false)
  const [clearing, setClearing] = useState(false)
  const seq = useRef(0)

  const loadPage = useCallback(async (fromCursor: string | null, signal?: AbortSignal) => {
    const id = ++seq.current
    setLoading(true)
    setError(null)
    try {
      const page = await getHistory({ cursor: fromCursor }, { signal })
      if (seq.current !== id) return
      setItems((prev) => (fromCursor ? prev.concat(page.items) : page.items))
      setCursor(page.nextCursor)
      setInitialized(true)
    } catch (err) {
      if (signal?.aborted || seq.current !== id) return
      setError(err instanceof Error ? err.message : 'Failed to load watch history.')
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

  async function onClearAll() {
    if (!window.confirm('Clear all watch history? This cannot be undone.')) return
    setClearing(true)
    setError(null)
    try {
      await clearHistory()
      seq.current++ // invalidate any in-flight page load
      setItems([])
      setCursor(null)
      setLoading(false)
      setInitialized(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear watch history.')
    } finally {
      setClearing(false)
    }
  }

  // Rows grouped under day headers (watchedAt descending → labels are contiguous).
  const rows: ReactNode[] = []
  let lastLabel: string | null = null
  for (const item of items) {
    const label = dayLabel(item.watchedAt)
    if (label !== lastLabel) {
      rows.push(
        <h2 key={`day-${label}`} style={{ fontSize: 16, fontWeight: 500, marginTop: rows.length ? 12 : 0 }}>
          {label}
        </h2>,
      )
      lastLabel = label
    }
    rows.push(
      <div key={item.id}>
        <VideoCard video={item} variant="row" />
        <div className="muted" style={{ fontSize: 12, marginTop: 4, marginLeft: 176 }}>
          Watched {timeAgo(item.watchedAt)}
        </div>
      </div>,
    )
  }

  const showInitialError = error !== null && items.length === 0
  const showEmpty = initialized && !loading && error === null && items.length === 0

  return (
    <div style={{ maxWidth: 880 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
          marginBottom: 24,
        }}
      >
        <h1 style={{ fontSize: 24, fontWeight: 700 }}>Watch history</h1>
        <button
          className="btn btn-danger"
          onClick={() => void onClearAll()}
          disabled={clearing || items.length === 0}
        >
          <TrashIcon />
          {clearing ? 'Clearing…' : 'Clear all watch history'}
        </button>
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
          title="No watch history"
          message="Videos you watch will show up here."
          icon={<HistoryIcon />}
          action={
            <Link to="/" className="btn btn-primary">
              Browse videos
            </Link>
          }
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {rows}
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
