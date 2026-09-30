import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../../api/client.ts'
import { getFeed, getMine, search } from '../../api/endpoints.ts'
import type { Page, VideoCard, VideoStudio, Visibility } from '../../api/types.ts'
import { formatDuration } from '../../lib/format.ts'
import type { PlatformVideoSelection } from '../../lib/experiments.ts'
import { SEARCH_DEBOUNCE_MS, SEARCH_TOO_SHORT_HINT, searchErrorMessage, searchableQuery } from '../../lib/searchQuery.ts'

/** Where the picker lists videos from: every public video (feed or search), or the researcher's own uploads. */
export type PlatformPickerSource = 'public' | 'mine'

interface PickerItem {
  id: string
  title: string
  thumbnailUrl: string | null
  durationSec: number
  channel: string
  visibility: Visibility
}

const PAGE_SIZE = 24

function fromCard(video: VideoCard): PickerItem {
  return {
    id: video.id,
    title: video.title,
    thumbnailUrl: video.thumbnailUrl,
    durationSec: video.durationSec,
    channel: video.channel.displayName,
    visibility: 'public',
  }
}

function fromStudio(video: VideoStudio): PickerItem {
  return {
    id: video.id,
    title: video.title,
    thumbnailUrl: video.thumbnailUrl,
    durationSec: video.durationSec,
    channel: 'Your upload',
    visibility: video.visibility,
  }
}

/** One page of the chosen source: public feed (newest first), public search, or the researcher's uploads. */
async function loadPage(source: PlatformPickerSource, query: string | null, cursor: string | null, signal: AbortSignal): Promise<Page<PickerItem>> {
  if (source === 'mine') {
    const page = await getMine({ cursor: cursor ?? undefined, limit: PAGE_SIZE }, { signal })
    return { items: page.items.map(fromStudio), nextCursor: page.nextCursor }
  }
  const page = query
    ? await search({ q: query, sort: 'relevance', cursor: cursor ?? undefined, limit: PAGE_SIZE }, { signal })
    : await getFeed({ sort: 'latest', cursor: cursor ?? undefined, limit: PAGE_SIZE }, { signal })
  return { items: page.items.map(fromCard), nextCursor: page.nextCursor }
}

function loadErrorMessage(error: unknown, searching: boolean): string {
  if (searching) return searchErrorMessage(error)
  if (error instanceof ApiError && error.status === 0) return 'Could not reach the server. Check your connection and try again.'
  return error instanceof Error ? error.message : 'Could not load the videos.'
}

function Thumbnail({ url }: { url: string | null }) {
  return url
    ? <img className="builder-platform__thumb" src={url} alt="" loading="lazy" />
    : <span className="builder-platform__thumb builder-platform__thumb--empty" aria-hidden="true" />
}

interface PlatformVideoPickerProps {
  selection: PlatformVideoSelection[]
  setSelection: Dispatch<SetStateAction<PlatformVideoSelection[]>>
  /** Uploads are enabled on this server: offer the upload page (in a new tab, the draft stays open). */
  uploadsEnabled: boolean
}

/**
 * "Videos on this platform": the researcher picks the study's videos among
 * the platform's public videos (any channel; newest first or searched) and
 * their own uploads (public or unlisted — unlisted videos stay out of feeds
 * and search but play in a study; private ones never play for participants).
 * The picked videos, in study order, become the study's video table
 * (`source: 'platform'`); the draft keeps their ids, one per line (the
 * study rows copy each video's details from the catalog).
 */
export default function PlatformVideoPicker({ selection, setSelection, uploadsEnabled }: PlatformVideoPickerProps) {
  const [source, setSource] = useState<PlatformPickerSource>('public')
  const [queryText, setQueryText] = useState('')
  const [query, setQuery] = useState<string | null>(null)
  const [items, setItems] = useState<PickerItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  /** Answers of an older list (other source, query or reload) are ignored. */
  const listVersion = useRef(0)
  const moreController = useRef<AbortController | null>(null)

  const selectedIds = new Set(selection.map((video) => video.id))
  const searching = source === 'public' && query !== null
  const tooShort = source === 'public' && queryText.trim() !== '' && searchableQuery(queryText) === null

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchableQuery(queryText)), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [queryText])

  useEffect(() => {
    const version = ++listVersion.current
    const controller = new AbortController()
    moreController.current?.abort()
    setLoadingMore(false)
    setItems([])
    setNextCursor(null)
    setError(null)
    setLoading(true)
    const activeQuery = source === 'public' ? query : null
    loadPage(source, activeQuery, null, controller.signal)
      .then((page) => {
        if (version !== listVersion.current) return
        setItems(page.items)
        setNextCursor(page.nextCursor)
      })
      .catch((loadError: unknown) => {
        if (version === listVersion.current && !controller.signal.aborted) setError(loadErrorMessage(loadError, activeQuery !== null))
      })
      .finally(() => {
        if (version === listVersion.current) setLoading(false)
      })
    return () => controller.abort()
  }, [query, reloadKey, source])

  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return
    const version = listVersion.current
    const controller = new AbortController()
    moreController.current = controller
    setLoadingMore(true)
    const activeQuery = source === 'public' ? query : null
    loadPage(source, activeQuery, nextCursor, controller.signal)
      .then((page) => {
        if (version !== listVersion.current) return
        setItems((current) => {
          const known = new Set(current.map((item) => item.id))
          return [...current, ...page.items.filter((item) => !known.has(item.id))]
        })
        setNextCursor(page.nextCursor)
      })
      .catch((loadError: unknown) => {
        if (version === listVersion.current && !controller.signal.aborted) setError(loadErrorMessage(loadError, activeQuery !== null))
      })
      .finally(() => {
        if (version === listVersion.current) setLoadingMore(false)
      })
  }, [loadingMore, nextCursor, query, source])

  function toggle(item: PickerItem) {
    setSelection((current) => (current.some((video) => video.id === item.id)
      ? current.filter((video) => video.id !== item.id)
      : [...current, { id: item.id, title: item.title }]))
  }

  function move(index: number, offset: -1 | 1) {
    setSelection((current) => {
      const target = index + offset
      if (target < 0 || target >= current.length) return current
      const next = current.slice()
      const [moved] = next.splice(index, 1)
      next.splice(target, 0, moved!)
      return next
    })
  }

  return (
    <div className="builder-platform">
      <div className="builder-platform__selected">
        <div className="builder-platform__heading">
          <strong>Study videos ({selection.length})</strong>
          {selection.length > 0 && (
            <button type="button" className="btn btn-ghost" onClick={() => setSelection([])}>Remove all</button>
          )}
        </div>
        {selection.length === 0 ? (
          <p className="builder-dataset-state">No video picked yet. Add videos from the list below.</p>
        ) : (
          <ol className="builder-platform__list" aria-label="Picked videos, in study order">
            {selection.map((video, index) => (
              <li key={video.id} className="builder-platform__row">
                <span className="builder-platform__position">{index + 1}</span>
                <span className="builder-platform__text">
                  <strong>{video.title || 'Unavailable video (deleted or private)'}</strong>
                  <code title="Platform video ID (use it in warm-up or training lists)">{video.id}</code>
                </span>
                <span className="builder-platform__actions">
                  <button type="button" className="icon-btn" aria-label={`Move "${video.title}" up`} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
                  <button type="button" className="icon-btn" aria-label={`Move "${video.title}" down`} disabled={index === selection.length - 1} onClick={() => move(index, 1)}>↓</button>
                  <button type="button" className="btn btn-ghost" aria-label={`Remove "${video.title}"`} onClick={() => setSelection((current) => current.filter((item) => item.id !== video.id))}>Remove</button>
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="builder-platform__browse">
        <div className="chip-row" role="tablist" aria-label="Videos to pick from">
          <button type="button" role="tab" aria-selected={source === 'public'} className={source === 'public' ? 'chip active' : 'chip'} onClick={() => setSource('public')}>
            Public videos
          </button>
          <button type="button" role="tab" aria-selected={source === 'mine'} className={source === 'mine' ? 'chip active' : 'chip'} onClick={() => setSource('mine')}>
            My uploads
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setReloadKey((value) => value + 1)}>Refresh</button>
          {uploadsEnabled && (
            <Link to="/upload" target="_blank" rel="noopener" className="btn btn-ghost">Upload a video (new tab)</Link>
          )}
        </div>
        {source === 'public' ? (
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="platform-video-search">Search public videos</label>
            <input
              id="platform-video-search"
              className="input"
              type="search"
              value={queryText}
              maxLength={100}
              placeholder="Title, tag, description or channel"
              aria-describedby="platform-video-search-hint"
              onChange={(event) => setQueryText(event.currentTarget.value)}
            />
            <span id="platform-video-search-hint" className="muted" role="status">
              {tooShort ? SEARCH_TOO_SHORT_HINT : searching ? 'Best matches first.' : 'Newest first. Every channel’s public videos.'}
            </span>
          </div>
        ) : (
          <p className="muted" style={{ marginTop: 10 }}>
            Your public and unlisted uploads can be used: unlisted videos stay out of feeds and search but play in your study.
            Private videos never play for participants.
          </p>
        )}
        {error && <div className="form-error" role="alert" style={{ marginTop: 10 }}>{error}</div>}
        {loading ? (
          <div className="builder-dataset-state" role="status">Loading videos…</div>
        ) : items.length === 0 && !error ? (
          <div className="builder-dataset-state">
            {source === 'mine' ? 'You have not uploaded any video yet.' : searching ? 'No public video matches.' : 'No public video yet.'}
          </div>
        ) : (
          <ul className="builder-platform__list" aria-label={source === 'mine' ? 'Your uploads' : 'Public videos'}>
            {items.map((item) => {
              const picked = selectedIds.has(item.id)
              const unusable = item.visibility === 'private'
              return (
                <li key={item.id} className={picked ? 'builder-platform__row picked' : 'builder-platform__row'}>
                  <Thumbnail url={item.thumbnailUrl} />
                  <span className="builder-platform__text">
                    <strong>{item.title}</strong>
                    <span className="muted">
                      {item.channel} · {formatDuration(item.durationSec)}
                      {item.visibility !== 'public' ? ` · ${item.visibility}` : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    className={picked ? 'btn' : 'btn btn-primary'}
                    aria-pressed={picked}
                    aria-label={`${picked ? 'Remove' : 'Add'} "${item.title}"`}
                    disabled={unusable && !picked}
                    title={unusable ? 'Private videos cannot be played by participants: make it unlisted or public first.' : undefined}
                    onClick={() => toggle(item)}
                  >
                    {picked ? 'Added' : unusable ? 'Private' : 'Add'}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {nextCursor && !loading && (
          <button type="button" className="btn" style={{ marginTop: 10 }} disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        )}
      </div>
    </div>
  )
}
