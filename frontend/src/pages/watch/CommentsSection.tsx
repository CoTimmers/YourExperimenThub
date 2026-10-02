import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { Comment, CommentSort } from '../../api/types.ts'
import { getComments, postComment } from '../../api/endpoints.ts'
import { useAuth } from '../../context/useAuth.ts'
import Avatar from '../../components/Avatar.tsx'
import Spinner from '../../components/Spinner.tsx'
import CommentComposer from './CommentComposer.tsx'
import CommentItem from './CommentItem.tsx'

interface CommentsSectionProps {
  videoId: string
  initialCount: number
  /** Handle of the video's channel — its owner may delete any comment. */
  videoOwnerHandle: string
}

const SORTS: Array<{ value: CommentSort; label: string }> = [
  { value: 'top', label: 'Top' },
  { value: 'new', label: 'Newest' },
]

/**
 * Comment section: count, Top/Newest sort, auth-gated composer, comment list
 * with reply threads, and cursor-based infinite scroll.
 */
export default function CommentsSection({ videoId, initialCount, videoOwnerHandle }: CommentsSectionProps) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  const [count, setCount] = useState(initialCount)
  const [sort, setSort] = useState<CommentSort>('top')
  const [items, setItems] = useState<Comment[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [moreError, setMoreError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  const busyRef = useRef(false)
  const seqRef = useRef(0)
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    seqRef.current += 1
    setLoading(true)
    setError(null)
    setMoreError(false)
    setItems([])
    setNextCursor(null)
    getComments(videoId, { sort }, { signal })
      .then((page) => {
        if (signal.aborted) return
        setItems(page.items)
        setNextCursor(page.nextCursor)
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(err instanceof Error ? err.message : 'Failed to load comments')
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [videoId, sort, reloadKey])

  const loadMore = useCallback(() => {
    if (busyRef.current || !nextCursor) return
    busyRef.current = true
    setLoadingMore(true)
    const seq = seqRef.current
    getComments(videoId, { sort, cursor: nextCursor })
      .then((page) => {
        if (seq !== seqRef.current) return // sort/video changed mid-flight
        setItems((prev) => prev.concat(page.items))
        setNextCursor(page.nextCursor)
      })
      .catch(() => {
        if (seq === seqRef.current) setMoreError(true)
      })
      .finally(() => {
        busyRef.current = false
        setLoadingMore(false)
      })
  }, [videoId, sort, nextCursor])

  useEffect(() => {
    const el = sentinelRef.current
    if (!el || loading || loadingMore || moreError || error || !nextCursor) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadMore()
      },
      { rootMargin: '300px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [loading, loadingMore, moreError, error, nextCursor, loadMore])

  function goLogin() {
    navigate('/login', { state: { from: location.pathname + location.search } })
  }

  async function submitComment(text: string) {
    const created = await postComment(videoId, { text })
    setItems((prev) => [created, ...prev])
    setCount((n) => n + 1)
  }

  function handleUpdate(next: Comment) {
    setItems((prev) => prev.map((c) => (c.id === next.id ? next : c)))
  }

  function handleDeleted(comment: Comment) {
    setItems((prev) => prev.filter((c) => c.id !== comment.id))
    setCount((n) => Math.max(0, n - 1 - comment.replyCount))
  }

  const handleCountDelta = useCallback((delta: number) => {
    setCount((n) => Math.max(0, n + delta))
  }, [])

  return (
    <section className="watch-comments">
      <div className="watch-comments__header">
        <h2 className="watch-comments__count">
          {count.toLocaleString()} {count === 1 ? 'Comment' : 'Comments'}
        </h2>
        <div className="chip-row" style={{ marginBottom: 0 }} role="group" aria-label="Sort comments">
          {SORTS.map((s) => (
            <button
              key={s.value}
              type="button"
              className={sort === s.value ? 'chip active' : 'chip'}
              onClick={() => setSort(s.value)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {user ? (
        <CommentComposer
          placeholder="Add a comment…"
          submitLabel="Comment"
          collapsible
          avatar={<Avatar name={user.displayName} color={user.avatarColor} size={40} />}
          onSubmit={submitComment}
        />
      ) : (
        <div className="watch-composer">
          <Avatar name="?" color={null} size={40} />
          <button type="button" className="watch-composer__signin" onClick={goLogin}>
            Add a comment…
          </button>
        </div>
      )}

      {loading ? (
        <CommentListSkeleton />
      ) : error ? (
        <div className="watch-error">
          <p>{error}</p>
          <button type="button" className="btn" onClick={() => setReloadKey((k) => k + 1)}>
            Retry
          </button>
        </div>
      ) : items.length === 0 ? (
        <p className="muted" style={{ padding: '8px 0 24px' }}>
          No comments yet. Be the first to comment!
        </p>
      ) : (
        <div>
          {items.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              videoId={videoId}
              videoOwnerHandle={videoOwnerHandle}
              onUpdate={handleUpdate}
              onDeleted={handleDeleted}
              onCountDelta={handleCountDelta}
            />
          ))}
          {loadingMore && (
            <div className="watch-more">
              <Spinner />
            </div>
          )}
          {moreError && (
            <div className="watch-more">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setMoreError(false)
                  loadMore()
                }}
              >
                Load more comments
              </button>
            </div>
          )}
          <div ref={sentinelRef} style={{ height: 1 }} aria-hidden="true" />
        </div>
      )}
    </section>
  )
}

function CommentListSkeleton() {
  return (
    <div aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div className="watch-comment" key={i}>
          <div className="skeleton" style={{ width: 40, height: 40, borderRadius: '50%', flexShrink: 0 }} />
          <div style={{ flex: 1 }}>
            <div className="skeleton" style={{ height: 12, width: '30%', marginBottom: 8 }} />
            <div className="skeleton" style={{ height: 12, width: '80%' }} />
          </div>
        </div>
      ))}
    </div>
  )
}
