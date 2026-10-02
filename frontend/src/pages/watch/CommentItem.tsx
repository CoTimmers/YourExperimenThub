import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import type { Comment } from '../../api/types.ts'
import { deleteComment, editComment, getReplies, likeComment, postComment } from '../../api/endpoints.ts'
import { useAuth } from '../../context/useAuth.ts'
import Avatar from '../../components/Avatar.tsx'
import Spinner from '../../components/Spinner.tsx'
import { isParticipantHandle } from '../../lib/accounts.ts'
import { formatViews, timeAgo } from '../../lib/format.ts'
import CommentComposer from './CommentComposer.tsx'
import { ChevronIcon, KebabIcon, ThumbIcon } from './icons.tsx'

interface CommentItemProps {
  comment: Comment
  videoId: string
  /** Handle of the video's channel — its owner may delete any comment. */
  videoOwnerHandle: string
  isReply?: boolean
  /** Top-level comment id this reply belongs to (required when isReply). */
  rootId?: string
  /** Replace this comment in the owning list (likes, edits, replyCount). */
  onUpdate: (next: Comment) => void
  /** Remove this comment from the owning list (already deleted server-side). */
  onDeleted: (comment: Comment) => void
  /** Reply items notify the root item so the new reply lands in its thread. */
  onReplyPosted?: (reply: Comment) => void
  /** Adjust the section-level total comment count. */
  onCountDelta: (delta: number) => void
}

export default function CommentItem({
  comment,
  videoId,
  videoOwnerHandle,
  isReply = false,
  rootId,
  onUpdate,
  onDeleted,
  onReplyPosted,
  onCountDelta,
}: CommentItemProps) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  const [replyOpen, setReplyOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  // Reply thread state (top-level comments only), loaded on demand.
  const [expanded, setExpanded] = useState(false)
  const [replies, setReplies] = useState<Comment[]>([])
  const [repliesLoaded, setRepliesLoaded] = useState(false)
  const [repliesCursor, setRepliesCursor] = useState<string | null>(null)
  const [repliesLoading, setRepliesLoading] = useState(false)
  const [repliesError, setRepliesError] = useState<string | null>(null)

  useEffect(() => {
    if (!menuOpen) return
    const close = () => setMenuOpen(false)
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const isOwn = !!user && user.handle === comment.author.handle
  const canDelete = isOwn || (!!user && user.handle === videoOwnerHandle)
  // Participant accounts have no public channel (the server answers 404): their name is never a link.
  const channelUrl = isParticipantHandle(comment.author.handle) ? null : `/channel/${comment.author.handle}`

  function goLogin() {
    navigate('/login', { state: { from: location.pathname + location.search } })
  }

  async function toggleLike() {
    if (!user) {
      goLogin()
      return
    }
    const previous = comment
    const nextLiked = !comment.myLike
    onUpdate({
      ...comment,
      myLike: nextLiked,
      likeCount: Math.max(0, comment.likeCount + (nextLiked ? 1 : -1)),
    })
    try {
      const res = await likeComment(comment.id, nextLiked)
      onUpdate({ ...comment, myLike: res.myLike, likeCount: res.likeCount })
    } catch {
      onUpdate(previous)
    }
  }

  function openReply() {
    if (!user) {
      goLogin()
      return
    }
    setReplyOpen(true)
  }

  function handleReplyPosted(reply: Comment) {
    onUpdate({ ...comment, replyCount: comment.replyCount + 1 })
    onCountDelta(1)
    if (repliesLoaded) {
      setReplies((prev) => [...prev, reply])
    } else if (comment.replyCount === 0) {
      setReplies([reply])
      setRepliesLoaded(true)
      setRepliesCursor(null)
    }
    setExpanded(true)
  }

  async function submitReply(text: string) {
    const parentId = isReply && rootId ? rootId : comment.id
    const reply = await postComment(videoId, { text, parentId })
    setReplyOpen(false)
    if (isReply) onReplyPosted?.(reply)
    else handleReplyPosted(reply)
  }

  async function submitEdit(text: string) {
    const updated = await editComment(comment.id, text)
    onUpdate(updated)
    setEditing(false)
  }

  async function handleDelete() {
    setMenuOpen(false)
    if (!window.confirm('Delete this comment permanently?')) return
    setActionError(null)
    try {
      await deleteComment(comment.id)
      onDeleted(comment)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete comment')
    }
  }

  async function loadReplies(cursor: string | null) {
    setRepliesLoading(true)
    setRepliesError(null)
    try {
      const page = await getReplies(comment.id, cursor ? { cursor } : {})
      setReplies((prev) => (cursor ? prev.concat(page.items) : page.items))
      setRepliesCursor(page.nextCursor)
      setRepliesLoaded(true)
    } catch (err) {
      setRepliesError(err instanceof Error ? err.message : 'Failed to load replies')
    } finally {
      setRepliesLoading(false)
    }
  }

  function toggleReplies() {
    const next = !expanded
    setExpanded(next)
    if (next && !repliesLoaded && !repliesLoading) void loadReplies(null)
  }

  function handleReplyUpdate(next: Comment) {
    setReplies((prev) => prev.map((r) => (r.id === next.id ? next : r)))
  }

  function handleReplyDeleted(reply: Comment) {
    setReplies((prev) => prev.filter((r) => r.id !== reply.id))
    onUpdate({ ...comment, replyCount: Math.max(0, comment.replyCount - 1) })
    onCountDelta(-1)
  }

  return (
    <div className={isReply ? 'watch-comment watch-comment--reply' : 'watch-comment'}>
      {channelUrl ? (
        <Link to={channelUrl} aria-label={comment.author.displayName}>
          <Avatar name={comment.author.displayName} color={comment.author.avatarColor} size={isReply ? 28 : 40} />
        </Link>
      ) : (
        <Avatar name={comment.author.displayName} color={comment.author.avatarColor} size={isReply ? 28 : 40} />
      )}
      <div className="watch-comment__body">
        {editing ? (
          <CommentComposer
            placeholder="Edit your comment"
            submitLabel="Save"
            initialText={comment.text}
            autoFocus
            onSubmit={submitEdit}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <>
            <div className="watch-comment__head">
              {channelUrl ? (
                <Link to={channelUrl} className="watch-comment__author" title={comment.author.displayName}>
                  @{comment.author.handle}
                </Link>
              ) : (
                <span className="watch-comment__author" title={comment.author.displayName}>{comment.author.displayName}</span>
              )}
              <span className="watch-comment__time">
                {timeAgo(comment.createdAt)}
                {comment.edited ? ' (edited)' : ''}
              </span>
            </div>
            <p className="watch-comment__text">{comment.text}</p>
            <div className="watch-comment__actions">
              <button
                type="button"
                className={comment.myLike ? 'watch-comment__action liked' : 'watch-comment__action'}
                onClick={() => void toggleLike()}
                aria-pressed={comment.myLike}
                aria-label="Like this comment"
              >
                <ThumbIcon filled={comment.myLike} size={16} />
                {comment.likeCount > 0 && <span>{formatViews(comment.likeCount)}</span>}
              </button>
              <button type="button" className="watch-comment__action" onClick={openReply}>
                Reply
              </button>
            </div>
          </>
        )}
        {actionError && <p className="form-error">{actionError}</p>}
        {replyOpen && user && (
          <div className="watch-reply-composer">
            <CommentComposer
              placeholder="Add a reply…"
              submitLabel="Reply"
              initialText={isReply ? `@${comment.author.handle} ` : ''}
              autoFocus
              avatar={<Avatar name={user.displayName} color={user.avatarColor} size={24} />}
              onSubmit={submitReply}
              onCancel={() => setReplyOpen(false)}
            />
          </div>
        )}
        {!isReply && comment.replyCount > 0 && (
          <button type="button" className="watch-replies-toggle" onClick={toggleReplies} aria-expanded={expanded}>
            <ChevronIcon up={expanded} />
            {comment.replyCount} {comment.replyCount === 1 ? 'reply' : 'replies'}
          </button>
        )}
        {!isReply && expanded && (
          <div className="watch-replies">
            {replies.map((reply) => (
              <CommentItem
                key={reply.id}
                comment={reply}
                videoId={videoId}
                videoOwnerHandle={videoOwnerHandle}
                isReply
                rootId={comment.id}
                onUpdate={handleReplyUpdate}
                onDeleted={handleReplyDeleted}
                onReplyPosted={handleReplyPosted}
                onCountDelta={onCountDelta}
              />
            ))}
            {repliesLoading && (
              <div className="watch-more">
                <Spinner size={20} />
              </div>
            )}
            {repliesError && (
              <div className="watch-error">
                <p>{repliesError}</p>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void loadReplies(repliesLoaded ? repliesCursor : null)}
                >
                  Retry
                </button>
              </div>
            )}
            {!repliesLoading && !repliesError && repliesCursor && (
              <button type="button" className="watch-replies-toggle" onClick={() => void loadReplies(repliesCursor)}>
                Show more replies
              </button>
            )}
          </div>
        )}
      </div>
      {canDelete && !editing && (
        <div className="menu-anchor watch-comment__menu">
          <button
            type="button"
            className="icon-btn"
            style={{ width: 32, height: 32 }}
            aria-label="Comment actions"
            aria-expanded={menuOpen}
            onClick={(e) => {
              e.stopPropagation()
              setMenuOpen((v) => !v)
            }}
          >
            <KebabIcon />
          </button>
          {menuOpen && (
            <div className="menu">
              {isOwn && (
                <button
                  type="button"
                  className="menu__item"
                  onClick={() => {
                    setMenuOpen(false)
                    setEditing(true)
                  }}
                >
                  Edit
                </button>
              )}
              <button type="button" className="menu__item" onClick={() => void handleDelete()}>
                Delete
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
