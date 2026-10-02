import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { getChannel, getChannelVideos } from '../api/endpoints.ts'
import type { Channel, VideoCard } from '../api/types.ts'
import Avatar from '../components/Avatar.tsx'
import EmptyState from '../components/EmptyState.tsx'
import SubscribeButton from '../components/SubscribeButton.tsx'
import VideoGrid from '../components/VideoGrid.tsx'
import { formatSubs, formatViews } from '../lib/format.ts'

/* Page-scoped styles (this page owns only its own file; media queries need a style block). */
const PAGE_CSS = `
.channel-header { display: flex; align-items: center; gap: 24px; margin-bottom: 8px; }
.channel-header__info { flex: 1; min-width: 0; }
.channel-header__name { font-size: 26px; font-weight: 700; line-height: 1.2; margin-bottom: 6px; overflow-wrap: anywhere; }
.channel-header__meta { display: flex; flex-wrap: wrap; gap: 4px 8px; color: var(--text-2); font-size: 13px; margin-bottom: 8px; }
.channel-header__meta strong { color: var(--text); font-weight: 500; }
.channel-header__desc { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--text-2); font-size: 13px; max-width: 640px; margin-bottom: 12px; }
.channel-tabs { display: flex; gap: 24px; border-bottom: 1px solid var(--border); margin: 20px 0 24px; }
.channel-tab { padding: 0 4px 12px; background: none; border: none; border-bottom: 2px solid transparent; color: var(--text-2); font-size: 15px; font-weight: 500; letter-spacing: 0.2px; cursor: pointer; }
.channel-tab.active { color: var(--text); border-bottom-color: var(--text); }
.channel-tab:hover { color: var(--text); }
@media (max-width: 640px) {
  .channel-header { flex-direction: column; text-align: center; gap: 12px; }
  .channel-header__meta { justify-content: center; }
  .channel-header__desc { margin-left: auto; margin-right: auto; }
}
`

function WarningIcon() {
  return (
    <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  )
}

function HeaderSkeleton() {
  return (
    <div className="channel-header" aria-hidden="true">
      <div className="skeleton" style={{ width: 128, height: 128, borderRadius: '50%', flexShrink: 0 }} />
      <div className="channel-header__info">
        <div className="skeleton" style={{ height: 26, width: 240, maxWidth: '80%', marginBottom: 12 }} />
        <div className="skeleton" style={{ height: 13, width: 320, maxWidth: '95%', marginBottom: 12 }} />
        <div className="skeleton" style={{ height: 36, width: 110, borderRadius: 18 }} />
      </div>
    </div>
  )
}

export default function ChannelPage() {
  const { handle: rawHandle = '' } = useParams()
  const handle = rawHandle.replace(/^@/, '')

  const [channel, setChannel] = useState<Channel | null>(null)
  const [channelLoading, setChannelLoading] = useState(true)
  const [channelError, setChannelError] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)

  const [videos, setVideos] = useState<VideoCard[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [videosLoading, setVideosLoading] = useState(true)
  const [videosError, setVideosError] = useState<string | null>(null)

  const seqRef = useRef(0)

  const loadChannel = useCallback(async (signal?: AbortSignal) => {
    const seq = seqRef.current
    setChannelLoading(true)
    setChannelError(null)
    setNotFound(false)
    try {
      const data = await getChannel(handle, { signal })
      if (seq !== seqRef.current) return
      setChannel(data)
    } catch (err) {
      if (signal?.aborted || seq !== seqRef.current) return
      if (err instanceof ApiError && err.status === 404) {
        setNotFound(true)
      } else {
        setChannelError(err instanceof ApiError ? err.message : 'Could not reach the server. Check your connection and try again.')
      }
    } finally {
      if (seq === seqRef.current) setChannelLoading(false)
    }
  }, [handle])

  const loadVideos = useCallback(
    async (cursor: string | null, signal?: AbortSignal) => {
      const seq = seqRef.current
      setVideosLoading(true)
      setVideosError(null)
      try {
        const page = await getChannelVideos(handle, { cursor: cursor ?? undefined }, { signal })
        if (seq !== seqRef.current) return
        setVideos((prev) => (cursor ? prev.concat(page.items) : page.items))
        setNextCursor(page.nextCursor)
      } catch (err) {
        if (signal?.aborted || seq !== seqRef.current) return
        setVideosError(err instanceof ApiError ? err.message : 'Could not load videos.')
      } finally {
        if (seq === seqRef.current) setVideosLoading(false)
      }
    },
    [handle],
  )

  useEffect(() => {
    const controller = new AbortController()
    seqRef.current++ // new identity: invalidate any in-flight loads
    setChannel(null)
    setVideos([])
    setNextCursor(null)
    void loadChannel(controller.signal)
    void loadVideos(null, controller.signal)
    return () => controller.abort() // fast navigation between channels: drop the stale requests
  }, [loadChannel, loadVideos])

  if (notFound) {
    return (
      <EmptyState
        title="Channel not found"
        message={`No channel exists with the handle @${handle}.`}
        action={
          <Link to="/" className="btn">
            Go home
          </Link>
        }
      />
    )
  }

  if (channelError && !channel) {
    return (
      <>
        <style>{PAGE_CSS}</style>
        <EmptyState
          title="Something went wrong"
          message={channelError}
          icon={<WarningIcon />}
          action={
            <button
              type="button"
              className="btn"
              onClick={() => {
                void loadChannel()
                void loadVideos(null)
              }}
            >
              Retry
            </button>
          }
        />
      </>
    )
  }

  return (
    <div>
      <style>{PAGE_CSS}</style>

      {channelLoading || !channel ? (
        <HeaderSkeleton />
      ) : (
        <header className="channel-header">
          <Avatar name={channel.displayName} color={channel.avatarColor} size={128} />
          <div className="channel-header__info">
            <h1 className="channel-header__name">{channel.displayName}</h1>
            <div className="channel-header__meta">
              <strong>@{channel.handle}</strong>
              <span>·</span>
              <span>{formatSubs(channel.subscriberCount)}</span>
              <span>·</span>
              <span>
                {formatViews(channel.videoCount)} {channel.videoCount === 1 ? 'video' : 'videos'}
              </span>
            </div>
            {channel.description && <p className="channel-header__desc">{channel.description}</p>}
            <SubscribeButton
              handle={channel.handle}
              isSubscribed={channel.isSubscribed}
              onChange={(subscribed, subscriberCount) =>
                setChannel((prev) => (prev ? { ...prev, isSubscribed: subscribed, subscriberCount } : prev))
              }
            />
          </div>
        </header>
      )}

      <nav className="channel-tabs" aria-label="Channel sections">
        <button type="button" className="channel-tab active" aria-current="page">
          Videos
        </button>
      </nav>

      {videosError && videos.length === 0 ? (
        <EmptyState
          title="Could not load videos"
          message={videosError}
          icon={<WarningIcon />}
          action={
            <button type="button" className="btn" onClick={() => void loadVideos(null)}>
              Retry
            </button>
          }
        />
      ) : !videosLoading && videosError === null && videos.length === 0 ? (
        <EmptyState title="No videos yet" message="This channel has not uploaded any videos." />
      ) : (
        <>
          <VideoGrid
            videos={videos}
            loading={videosLoading}
            hasMore={nextCursor !== null && videosError === null}
            loadMore={() => void loadVideos(nextCursor)}
          />
          {videosError && videos.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '24px 0' }}>
              <span className="muted">{videosError}</span>
              <button type="button" className="btn" onClick={() => void loadVideos(nextCursor)}>
                Retry
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
