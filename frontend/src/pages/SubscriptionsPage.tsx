import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { ChannelCard, VideoCard } from '../api/types.ts'
import { getSubscriptions, getSubscriptionsFeed } from '../api/endpoints.ts'
import Avatar from '../components/Avatar.tsx'
import EmptyState from '../components/EmptyState.tsx'
import VideoGrid from '../components/VideoGrid.tsx'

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

function SubsIcon() {
  return (
    <svg width="72" height="72" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.7 8.7H5.3V7.3h13.4v1.4Zm-1.3-4H6.7V3.3h10.7v1.4Zm2.6 6.6H4a1.3 1.3 0 0 0-1.3 1.4v6.6A1.3 1.3 0 0 0 4 20.7h16a1.3 1.3 0 0 0 1.3-1.4v-6.6a1.3 1.3 0 0 0-1.3-1.4Zm-9.3 7v-4.6l4 2.3-4 2.3Z" />
    </svg>
  )
}

/** Horizontal, scrollable strip of subscribed channels. */
function ChannelStrip({ channels }: { channels: ChannelCard[] }) {
  return (
    <div
      style={{
        display: 'flex',
        gap: 20,
        overflowX: 'auto',
        paddingBottom: 16,
        marginBottom: 24,
        borderBottom: '1px solid var(--border)',
      }}
    >
      {channels.map((c) => (
        <Link
          key={c.id}
          to={`/channel/${c.handle}`}
          title={`${c.displayName} (@${c.handle})`}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 8,
            width: 88,
            flexShrink: 0,
            textAlign: 'center',
          }}
        >
          <Avatar name={c.displayName} color={c.avatarColor} size={64} />
          <span
            style={{
              fontSize: 13,
              maxWidth: 88,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {c.displayName}
          </span>
        </Link>
      ))}
    </div>
  )
}

function ChannelStripSkeleton() {
  return (
    <div
      aria-hidden="true"
      style={{
        display: 'flex',
        gap: 20,
        overflow: 'hidden',
        paddingBottom: 16,
        marginBottom: 24,
        borderBottom: '1px solid var(--border)',
      }}
    >
      {Array.from({ length: 8 }, (_, i) => (
        <div
          key={i}
          style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, width: 88, flexShrink: 0 }}
        >
          <div className="skeleton" style={{ width: 64, height: 64, borderRadius: '50%' }} />
          <div className="skeleton" style={{ width: 56, height: 12 }} />
        </div>
      ))}
    </div>
  )
}

export default function SubscriptionsPage() {
  // Channel strip
  const [channels, setChannels] = useState<ChannelCard[] | null>(null)
  const [channelsError, setChannelsError] = useState(false)

  // Latest feed
  const [videos, setVideos] = useState<VideoCard[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [feedLoading, setFeedLoading] = useState(true)
  const [feedError, setFeedError] = useState<string | null>(null)
  const feedSeq = useRef(0)

  const loadChannels = useCallback(async (signal?: AbortSignal) => {
    setChannelsError(false)
    setChannels(null)
    try {
      const page = await getSubscriptions({ limit: 50 }, { signal })
      setChannels(page.items)
    } catch {
      if (!signal?.aborted) setChannelsError(true)
    }
  }, [])

  const loadFeed = useCallback(async (fromCursor: string | null, signal?: AbortSignal) => {
    const id = ++feedSeq.current
    setFeedLoading(true)
    setFeedError(null)
    try {
      const page = await getSubscriptionsFeed({ cursor: fromCursor, limit: 24 }, { signal })
      if (feedSeq.current !== id) return
      setVideos((prev) => (fromCursor ? prev.concat(page.items) : page.items))
      setCursor(page.nextCursor)
    } catch (err) {
      if (signal?.aborted || feedSeq.current !== id) return
      setFeedError(err instanceof Error ? err.message : 'Failed to load your feed.')
    } finally {
      if (feedSeq.current === id) setFeedLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void loadChannels(controller.signal)
    void loadFeed(null, controller.signal)
    return () => controller.abort()
  }, [loadChannels, loadFeed])

  const noSubscriptions = channels !== null && channels.length === 0

  return (
    <div>
      <h1 style={{ fontSize: 20, fontWeight: 500, marginBottom: 16 }}>Subscriptions</h1>

      {channelsError ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            paddingBottom: 16,
            marginBottom: 24,
            borderBottom: '1px solid var(--border)',
          }}
        >
          <span className="muted">Couldn’t load your channels.</span>
          <button className="btn" onClick={() => void loadChannels()}>
            Retry
          </button>
        </div>
      ) : channels === null ? (
        <ChannelStripSkeleton />
      ) : channels.length > 0 ? (
        <ChannelStrip channels={channels} />
      ) : null}

      {noSubscriptions ? (
        <EmptyState
          title="Don’t miss new videos"
          message="Subscribe to channels and their latest videos will show up here."
          icon={<SubsIcon />}
          action={
            <Link to="/" className="btn btn-primary">
              Browse videos
            </Link>
          }
        />
      ) : (
        <>
          <h2 style={{ fontSize: 16, fontWeight: 500, marginBottom: 16 }}>Latest</h2>

          {feedError && videos.length === 0 ? (
            <EmptyState
              title="Something went wrong"
              message={feedError}
              icon={<AlertIcon />}
              action={
                <button className="btn" onClick={() => void loadFeed(null)}>
                  Retry
                </button>
              }
            />
          ) : !feedLoading && !feedError && videos.length === 0 ? (
            <EmptyState
              title="No videos yet"
              message="Videos from channels you subscribe to will appear here."
              icon={<SubsIcon />}
            />
          ) : (
            <>
              <VideoGrid
                videos={videos}
                loading={feedLoading}
                hasMore={cursor !== null}
                loadMore={() => void loadFeed(cursor)}
              />
              {feedError && videos.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '16px 0' }}>
                  <span className="form-error">{feedError}</span>
                  <button className="btn" onClick={() => void loadFeed(cursor)}>
                    Retry
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
