import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { search } from '../api/endpoints.ts'
import type { SearchSort, VideoCard } from '../api/types.ts'
import Avatar from '../components/Avatar.tsx'
import EmptyState from '../components/EmptyState.tsx'
import Spinner from '../components/Spinner.tsx'
import { formatDuration, formatViews, timeAgo } from '../lib/format.ts'
import { SEARCH_DEBOUNCE_MS, SEARCH_TOO_SHORT_HINT, searchErrorMessage, searchableQuery } from '../lib/searchQuery.ts'

const SORT_OPTIONS: Array<{ value: SearchSort; label: string }> = [
  { value: 'relevance', label: 'Relevance' },
  { value: 'date', label: 'Upload date' },
  { value: 'views', label: 'View count' },
]

function parseSort(raw: string | null): SearchSort {
  return raw === 'date' || raw === 'views' ? raw : 'relevance'
}

/* Page-scoped styles (this page owns only its own file; media queries need a style block). */
const PAGE_CSS = `
.search-page { max-width: 1096px; }
.search-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
.search-toolbar__label { display: flex; align-items: center; gap: 8px; color: var(--text-2); font-size: 13px; }
.search-toolbar select.input { width: auto; height: 36px; padding-right: 28px; }
.search-result { display: flex; gap: 16px; margin-bottom: 24px; }
.search-result__thumb { position: relative; display: block; flex-shrink: 0; width: 360px; max-width: 42vw; aspect-ratio: 16 / 9; border-radius: var(--radius); overflow: hidden; background: var(--bg-raised); }
.search-result__thumb img { width: 100%; height: 100%; object-fit: cover; transition: transform 0.2s ease; }
.search-result:hover .search-result__thumb img { transform: scale(1.04); }
.search-result__thumb-placeholder { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; color: var(--text-2); }
.search-result__duration { position: absolute; bottom: 8px; right: 8px; padding: 1px 5px; background: rgba(0, 0, 0, 0.8); border-radius: 4px; color: #fff; font-size: 12px; font-weight: 500; }
.search-result__body { flex: 1; min-width: 0; }
.search-result__title { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 18px; font-weight: 400; line-height: 1.3; margin-bottom: 6px; }
.search-result__meta { color: var(--text-2); font-size: 12px; margin-bottom: 10px; }
.search-result__channel { display: inline-flex; align-items: center; gap: 8px; color: var(--text-2); font-size: 12px; margin-bottom: 10px; }
.search-result__channel:hover { color: var(--text); }
.search-result__desc { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--text-2); font-size: 12px; }
@media (max-width: 640px) {
  .search-result { flex-direction: column; gap: 10px; }
  .search-result__thumb { width: 100%; max-width: none; }
  .search-result__title { font-size: 15px; font-weight: 500; }
}
`

function SearchResultRow({ video }: { video: VideoCard }) {
  const watchUrl = `/watch/${video.id}`
  const channelUrl = `/channel/${video.channel.handle}`
  const views = `${formatViews(video.viewCount)} ${video.viewCount === 1 ? 'view' : 'views'}`

  return (
    <div className="search-result">
      <Link to={watchUrl} className="search-result__thumb" tabIndex={-1}>
        {video.thumbnailUrl ? (
          <img src={video.thumbnailUrl} alt="" loading="lazy" />
        ) : (
          <div className="search-result__thumb-placeholder">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M8 5.5v13l11-6.5-11-6.5Z" />
            </svg>
          </div>
        )}
        <span className="search-result__duration">{formatDuration(video.durationSec)}</span>
      </Link>
      <div className="search-result__body">
        <Link to={watchUrl}>
          <h3 className="search-result__title" title={video.title}>
            {video.title}
          </h3>
        </Link>
        <div className="search-result__meta">
          {views} · {timeAgo(video.publishedAt)}
        </div>
        <Link to={channelUrl} className="search-result__channel">
          <Avatar name={video.channel.displayName} color={video.channel.avatarColor} size={24} />
          <span>{video.channel.displayName}</span>
        </Link>
      </div>
    </div>
  )
}

function SearchResultSkeleton() {
  return (
    <div className="search-result" aria-hidden="true">
      <div className="skeleton search-result__thumb" />
      <div className="search-result__body">
        <div className="skeleton" style={{ height: 20, width: '75%', marginBottom: 10 }} />
        <div className="skeleton" style={{ height: 12, width: '35%', marginBottom: 14 }} />
        <div className="skeleton" style={{ height: 24, width: 170, borderRadius: 12 }} />
      </div>
    </div>
  )
}

function SearchIcon() {
  return (
    <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <line x1="16.5" y1="16.5" x2="21" y2="21" />
    </svg>
  )
}

function WarningIcon() {
  return (
    <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  )
}

export default function SearchPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const q = (searchParams.get('q') ?? '').trim()
  // Terms under three characters are never sent (the server refuses them).
  const searchable = searchableQuery(q)
  const sort = parseSort(searchParams.get('sort'))

  const queryKey = `${searchable ?? ''}|${sort}`
  const [videos, setVideos] = useState<VideoCard[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Last (q, sort) combination whose fetch settled — guards against stale-state flashes. */
  const [settledKey, setSettledKey] = useState<string | null>(null)
  /**
   * One controller per (q, sort): changing either (or leaving the page) aborts
   * every request of the previous query — its first page and any append.
   */
  const controllerRef = useRef<AbortController | null>(null)

  const loadPage = useCallback(
    async (cursor: string | null) => {
      const controller = controllerRef.current
      if (!searchable || !controller || controller.signal.aborted) return
      const key = `${searchable}|${sort}`
      setLoading(true)
      setError(null)
      try {
        const page = await search({ q: searchable, sort, cursor: cursor ?? undefined }, { signal: controller.signal })
        if (controller.signal.aborted) return
        setVideos((prev) => (cursor ? prev.concat(page.items) : page.items))
        setNextCursor(page.nextCursor)
        setSettledKey(key)
      } catch (err) {
        if (controller.signal.aborted) return
        setError(searchErrorMessage(err))
        setSettledKey(key)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    },
    [searchable, sort],
  )

  useEffect(() => {
    const controller = new AbortController()
    controllerRef.current = controller
    setVideos([])
    setNextCursor(null)
    setLoading(false)
    setError(null)
    if (!searchable) {
      return () => controller.abort()
    }
    // Debounced: a burst of URL changes (back/forward, sort flips) sends one request.
    const timer = window.setTimeout(() => void loadPage(null), SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [searchable, loadPage])

  // Infinite scroll sentinel (list layout — VideoGrid is not used here). A
  // state-backed ref: the sentinel only exists while a result list is shown.
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null)
  const latest = useRef({ loading, error, nextCursor, loadPage })
  latest.current = { loading, error, nextCursor, loadPage }
  useEffect(() => {
    const el = sentinel
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        const cur = latest.current
        if (entries.some((e) => e.isIntersecting) && cur.nextCursor !== null && !cur.loading && cur.error === null) {
          void cur.loadPage(cur.nextCursor)
        }
      },
      { rootMargin: '600px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [sentinel])

  function onSortChange(value: SearchSort) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (value === 'relevance') next.delete('sort')
        else next.set('sort', value)
        return next
      },
      { replace: true },
    )
  }

  // States from a previous (q, sort) must not leak into the new query's first paint:
  // until the current key settles, only skeletons (or the stale list + spinner) show.
  const current = settledKey === queryKey
  const initialLoading = videos.length === 0 && (loading || !current)
  const initialError = current && error !== null && videos.length === 0
  const appendError = current && error !== null && videos.length > 0
  const noResults = current && !loading && error === null && videos.length === 0

  return (
    <div className="search-page">
      <style>{PAGE_CSS}</style>

      {!q ? (
        <EmptyState
          title="Search YourExperimenThub"
          message="Type in the search box above to find videos by title, description, tags or channel."
          icon={<SearchIcon />}
        />
      ) : !searchable ? (
        <EmptyState
          title="Search terms too short"
          message={`${SEARCH_TOO_SHORT_HINT} “${q}” is too short to search.`}
          icon={<SearchIcon />}
        />
      ) : (
        <>
          <div className="search-toolbar">
            <div className="muted">
              Results for <span style={{ color: 'var(--text)', fontWeight: 500 }}>“{searchable}”</span>
            </div>
            <label className="search-toolbar__label">
              Sort by
              <select
                className="input"
                value={sort}
                onChange={(e) => onSortChange(parseSort(e.target.value))}
                aria-label="Sort results"
              >
                {SORT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {initialError ? (
            <EmptyState
              title="Something went wrong"
              message={error ?? undefined}
              icon={<WarningIcon />}
              action={
                <button type="button" className="btn" onClick={() => void loadPage(null)}>
                  Retry
                </button>
              }
            />
          ) : noResults ? (
            <EmptyState
              title="No results found"
              message={`Try different keywords or remove search filters — nothing matched “${searchable}”.`}
              icon={<SearchIcon />}
            />
          ) : (
            <div>
              {videos.map((video) => (
                <SearchResultRow key={video.id} video={video} />
              ))}
              {initialLoading && Array.from({ length: 6 }, (_, i) => <SearchResultSkeleton key={`skeleton-${i}`} />)}
              {loading && videos.length > 0 && (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '16px 0' }}>
                  <Spinner size={28} />
                </div>
              )}
              {appendError && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '24px 0' }}>
                  <span className="muted">{error}</span>
                  <button type="button" className="btn" onClick={() => void loadPage(nextCursor)}>
                    Retry
                  </button>
                </div>
              )}
              <div ref={setSentinel} className="grid-sentinel" aria-hidden="true" />
            </div>
          )}
        </>
      )}
    </div>
  )
}
