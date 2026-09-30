import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../api/client.ts'
import { deleteVideo, getMine, getVideo, updateVideo } from '../api/endpoints.ts'
import type { VideoFull, VideoStudio, Visibility } from '../api/types.ts'
import EmptyState from '../components/EmptyState.tsx'
import Spinner from '../components/Spinner.tsx'
import { formatDuration, formatViews } from '../lib/format.ts'
import { useModalFocus } from '../lib/modalFocus.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

const PAGE_SIZE = 30
const MAX_TITLE_LEN = 100
const MAX_DESCRIPTION_LEN = 5000
const MAX_TAGS = 10
const MAX_TAG_LEN = 30
/** The server's `tags` field: one comma-separated string of at most 1 000 characters. */
const MAX_TAGS_INPUT_LEN = 1000

function errMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

/** "a, b ,,a" -> ['a', 'b'] (trimmed, de-duplicated case-insensitively, order kept). */
function parseTags(input: string): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const raw of input.split(',')) {
    const tag = raw.trim()
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
  }
  return tags
}

function tagsProblem(tags: string[]): string | null {
  if (tags.length > MAX_TAGS) return `Up to ${MAX_TAGS} tags allowed (you have ${tags.length}).`
  const tooLong = tags.find((t) => t.length > MAX_TAG_LEN)
  if (tooLong) return `Tags must be ${MAX_TAG_LEN} characters or fewer ("${tooLong.slice(0, 40)}" is too long).`
  return null
}

function toStudioShape(v: VideoFull): VideoStudio {
  return {
    id: v.id,
    title: v.title,
    thumbnailUrl: v.thumbnailUrl,
    durationSec: v.durationSec,
    viewCount: v.viewCount,
    publishedAt: v.publishedAt,
    visibility: v.visibility,
    likeCount: v.likeCount,
    dislikeCount: v.dislikeCount,
    commentCount: v.commentCount,
  }
}

/* ---------- small presentational bits ---------- */

const VISIBILITY_META: Record<Visibility, { label: string; color: string }> = {
  public: { label: 'Public', color: '#3fb950' },
  unlisted: { label: 'Unlisted', color: '#3ea6ff' },
  private: { label: 'Private', color: '#aaaaaa' },
}

function VisibilityBadge({ visibility }: { visibility: Visibility }) {
  const meta = VISIBILITY_META[visibility] ?? VISIBILITY_META.private
  return (
    <span className="studio-badge">
      <span className="studio-badge__dot" style={{ background: meta.color }} />
      {meta.label}
    </span>
  )
}

function EditIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </svg>
  )
}

function PlayIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5.5v13l11-6.5-11-6.5Z" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  )
}

function ThumbPlaceholder() {
  return (
    <span className="studio-thumb__ph">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M8 5.5v13l11-6.5-11-6.5Z" />
      </svg>
    </span>
  )
}

function SkeletonRow() {
  return (
    <tr aria-hidden="true">
      <td>
        <div className="studio-video">
          <div className="skeleton" style={{ width: 120, height: 68, borderRadius: 8, flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="skeleton" style={{ height: 14, width: '70%', marginBottom: 8 }} />
            <div className="skeleton" style={{ height: 12, width: '40%' }} />
          </div>
        </div>
      </td>
      <td><div className="skeleton" style={{ height: 13, width: 64 }} /></td>
      <td><div className="skeleton" style={{ height: 13, width: 80 }} /></td>
      <td><div className="skeleton" style={{ height: 13, width: 40, marginLeft: 'auto' }} /></td>
      <td><div className="skeleton" style={{ height: 13, width: 40, marginLeft: 'auto' }} /></td>
      <td><div className="skeleton" style={{ height: 13, width: 40, marginLeft: 'auto' }} /></td>
      <td><div className="skeleton" style={{ height: 13, width: 90 }} /></td>
    </tr>
  )
}

/**
 * Dialog focus handling shared with the research pages: focus moves inside on
 * open, Tab stays inside, Escape closes (unless `busy`) and focus returns to
 * the opener on close. The closer is kept stable so the trap is installed once.
 */
function useDialogFocus(onClose: () => void, busy: boolean) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const busyRef = useRef(busy)
  busyRef.current = busy
  const close = useCallback(() => {
    if (!busyRef.current) onClose()
  }, [onClose])
  useModalFocus(dialogRef, { open: true, onClose: close })
  return dialogRef
}

/* ---------- edit dialog ---------- */

interface EditDialogProps {
  video: VideoStudio
  onClose: () => void
  onSaved: (updated: VideoStudio) => void
}

function EditDialog({ video, onClose, onSaved }: EditDialogProps) {
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)

  const [title, setTitle] = useState(video.title)
  const [description, setDescription] = useState('')
  const [tagsInput, setTagsInput] = useState('')
  const [visibility, setVisibility] = useState<Visibility>(video.visibility)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const tags = parseTags(tagsInput)
  const tagError = tagsProblem(tags)
  const dialogRef = useDialogFocus(onClose, saving)

  // Studio rows don't carry description/tags — fetch the full shape to seed the form.
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setLoadState('loading')
    getVideo(video.id, { signal })
      .then((full) => {
        if (signal.aborted) return
        setTitle(full.title)
        setDescription(full.description)
        setTagsInput(full.tags.join(', '))
        setVisibility(full.visibility)
        setLoadState('ready')
      })
      .catch((err: unknown) => {
        if (signal.aborted) return
        setLoadError(errMessage(err))
        setLoadState('error')
      })
    return () => controller.abort()
  }, [video.id, attempt])

  async function handleSave(e: { preventDefault: () => void }) {
    e.preventDefault()
    if (saving) return
    const trimmedTitle = title.trim()
    if (!trimmedTitle) {
      setSaveError('A title is required.')
      return
    }
    if (tagError) {
      setSaveError(tagError)
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      const updated = await updateVideo(video.id, {
        title: trimmedTitle,
        description: description.trim(),
        tags: tags.join(','),
        visibility,
      })
      onSaved(toStudioShape(updated))
    } catch (err) {
      setSaveError(errMessage(err))
      setSaving(false)
    }
  }

  return (
    <div
      className="studio-overlay"
      role="presentation"
      onClick={() => {
        if (!saving) onClose()
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="studio-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Edit video"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="studio-modal__head">
          <h2>Edit video</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose} disabled={saving}>
            <CloseIcon />
          </button>
        </div>

        {loadState === 'loading' && (
          <div className="page-fallback" style={{ padding: '48px 0' }}>
            <Spinner size={32} />
          </div>
        )}

        {loadState === 'error' && (
          <div>
            <div className="studio-error" role="alert">
              {loadError}
            </div>
            <div className="studio-modal__actions">
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setAttempt((a) => a + 1)}>
                Retry
              </button>
            </div>
          </div>
        )}

        {loadState === 'ready' && (
          <form onSubmit={handleSave}>
            <div className="field">
              <label htmlFor="studio-edit-title">
                Title <span className="muted">(required)</span>
              </label>
              <input
                id="studio-edit-title"
                className="input"
                value={title}
                maxLength={MAX_TITLE_LEN}
                required
                disabled={saving}
                onChange={(e) => setTitle(e.currentTarget.value)}
              />
              <div className="studio-count muted">
                {title.length}/{MAX_TITLE_LEN}
              </div>
            </div>

            <div className="field">
              <label htmlFor="studio-edit-desc">Description</label>
              <textarea
                id="studio-edit-desc"
                className="input"
                rows={4}
                value={description}
                maxLength={MAX_DESCRIPTION_LEN}
                disabled={saving}
                onChange={(e) => setDescription(e.currentTarget.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="studio-edit-tags">Tags</label>
              <input
                id="studio-edit-tags"
                className="input"
                value={tagsInput}
                maxLength={MAX_TAGS_INPUT_LEN}
                disabled={saving}
                placeholder="gaming, tutorial, music"
                onChange={(e) => setTagsInput(e.currentTarget.value)}
              />
              <div className="muted" style={{ fontSize: 12 }}>
                Separate tags with commas. Up to {MAX_TAGS} tags, {MAX_TAG_LEN} characters each.
              </div>
              {tags.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                  {tags.map((tag) => (
                    <span key={tag} className="chip" style={{ cursor: 'default', height: 28, fontSize: 13 }}>
                      {tag}
                    </span>
                  ))}
                </div>
              )}
              {tagError && <div className="form-error">{tagError}</div>}
            </div>

            <div className="field">
              <label htmlFor="studio-edit-vis">Visibility</label>
              <select
                id="studio-edit-vis"
                className="input"
                value={visibility}
                disabled={saving}
                onChange={(e) => setVisibility(e.currentTarget.value as Visibility)}
              >
                <option value="public">Public — everyone can watch</option>
                <option value="unlisted">Unlisted — anyone with the link</option>
                <option value="private">Private — only you</option>
              </select>
            </div>

            {saveError && (
              <div className="studio-error" role="alert">
                {saveError}
              </div>
            )}

            <div className="studio-modal__actions">
              <button type="button" className="btn" onClick={onClose} disabled={saving}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving || !title.trim() || tagError !== null}>
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

/* ---------- delete dialog ---------- */

interface DeleteDialogProps {
  video: VideoStudio
  onClose: () => void
  onDeleted: (id: string) => void
}

function DeleteDialog({ video, onClose, onDeleted }: DeleteDialogProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialogRef = useDialogFocus(onClose, busy)

  async function handleDelete() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await deleteVideo(video.id)
      onDeleted(video.id)
    } catch (err) {
      setError(errMessage(err))
      setBusy(false)
    }
  }

  return (
    <div
      className="studio-overlay"
      role="presentation"
      onClick={() => {
        if (!busy) onClose()
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="studio-modal studio-modal--small"
        role="alertdialog"
        aria-modal="true"
        aria-label="Delete video"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="studio-modal__head">
          <h2>Delete video?</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose} disabled={busy}>
            <CloseIcon />
          </button>
        </div>
        <p style={{ marginBottom: 8 }}>
          "<strong>{video.title}</strong>" will be permanently deleted.
        </p>
        <p className="muted" style={{ marginBottom: 16 }}>
          Its media file, views, likes and comments will be removed. This cannot be undone.
        </p>
        {error && (
          <div className="studio-error" role="alert">
            {error}
          </div>
        )}
        <div className="studio-modal__actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            style={{ background: 'var(--danger)', color: '#fff' }}
            onClick={handleDelete}
            disabled={busy}
          >
            {busy ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ---------- page ---------- */

/**
 * "Your videos": the researcher's uploads, to edit (title, description, tags,
 * visibility) or delete. It stays open where the operator turned uploads off
 * (VIDEO_UPLOADS_ENABLED=false): videos already stored can still be made
 * private or deleted; only the Upload entry points are hidden.
 */
export default function StudioPage() {
  // While the switch loads the Upload entry points wait; if it cannot be read
  // they show and the server decides (403 UPLOADS_DISABLED).
  const { capabilities, failed } = usePlatformCapabilities()
  const uploadsEnabled = capabilities ? capabilities.videoUploads : failed
  const [videos, setVideos] = useState<VideoStudio[] | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState<string | null>(null)
  const [editTarget, setEditTarget] = useState<VideoStudio | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<VideoStudio | null>(null)
  const closeEditDialog = useCallback(() => setEditTarget(null), [])
  const closeDeleteDialog = useCallback(() => setDeleteTarget(null), [])

  const loadFirst = useCallback(async () => {
    setError(null)
    setVideos(null)
    try {
      const page = await getMine({ limit: PAGE_SIZE })
      setVideos(page.items)
      setNextCursor(page.nextCursor)
    } catch (err) {
      setError(errMessage(err))
    }
  }, [])

  useEffect(() => {
    void loadFirst()
  }, [loadFirst])

  async function loadMore() {
    if (!nextCursor || loadingMore) return
    setLoadingMore(true)
    setMoreError(null)
    try {
      const page = await getMine({ cursor: nextCursor, limit: PAGE_SIZE })
      setVideos((prev) => (prev ?? []).concat(page.items))
      setNextCursor(page.nextCursor)
    } catch (err) {
      setMoreError(errMessage(err))
    } finally {
      setLoadingMore(false)
    }
  }

  const loading = videos === null && error === null

  return (
    <div className="studio-wrap">
      <style>{STUDIO_CSS}</style>
      <div className="studio-head">
        <h1 className="studio-title">Channel content</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {uploadsEnabled && (
            <Link to="/upload" className="btn btn-primary">
              Upload video
            </Link>
          )}
          <Link to="/researcher/experiments/new" className="btn">
            Create experiment
          </Link>
        </div>
      </div>

      {error !== null && videos === null ? (
        <EmptyState
          title="Couldn't load your videos"
          message={error}
          action={
            <button type="button" className="btn btn-primary" onClick={() => void loadFirst()}>
              Retry
            </button>
          }
        />
      ) : videos !== null && videos.length === 0 ? (
        capabilities && !capabilities.videoUploads ? (
          <EmptyState
            title="No videos"
            message="You have no videos on this platform. This server does not accept new uploads (operators enable them with VIDEO_UPLOADS_ENABLED=true)."
          />
        ) : (
          <EmptyState
            title="No videos yet"
            message="Videos you upload appear here. Public and unlisted uploads can be used in your studies (Create experiment → Videos on this platform)."
            action={uploadsEnabled ? (
              <Link to="/upload" className="btn btn-primary">
                Upload video
              </Link>
            ) : undefined}
          />
        )
      ) : (
        <>
          <div className="studio-table-wrap">
            <table className="studio-table">
              <thead>
                <tr>
                  <th>Video</th>
                  <th>Visibility</th>
                  <th>Date</th>
                  <th className="studio-num">Views</th>
                  <th className="studio-num">Likes</th>
                  <th className="studio-num">Comments</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading
                  ? Array.from({ length: 5 }, (_, i) => <SkeletonRow key={i} />)
                  : (videos ?? []).map((v) => (
                      <tr key={v.id}>
                        <td>
                          <div className="studio-video">
                            <Link to={`/watch/${v.id}`} className="studio-thumb" tabIndex={-1}>
                              {v.thumbnailUrl ? (
                                <img src={v.thumbnailUrl} alt="" loading="lazy" />
                              ) : (
                                <ThumbPlaceholder />
                              )}
                              <span className="studio-thumb__dur">{formatDuration(v.durationSec)}</span>
                            </Link>
                            <div className="studio-video__text">
                              <Link to={`/watch/${v.id}`} className="studio-video__title" title={v.title}>
                                {v.title}
                              </Link>
                            </div>
                          </div>
                        </td>
                        <td>
                          <VisibilityBadge visibility={v.visibility} />
                        </td>
                        <td className="muted studio-date">{formatDate(v.publishedAt)}</td>
                        <td className="studio-num">{formatViews(v.viewCount)}</td>
                        <td className="studio-num">{formatViews(v.likeCount)}</td>
                        <td className="studio-num">{formatViews(v.commentCount)}</td>
                        <td>
                          <div className="studio-actions">
                            <button
                              type="button"
                              className="icon-btn"
                              title="Edit"
                              aria-label={`Edit ${v.title}`}
                              onClick={() => setEditTarget(v)}
                            >
                              <EditIcon />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              title="Delete"
                              aria-label={`Delete ${v.title}`}
                              onClick={() => setDeleteTarget(v)}
                            >
                              <TrashIcon />
                            </button>
                            <Link
                              to={`/watch/${v.id}`}
                              className="icon-btn"
                              title="Watch"
                              aria-label={`Watch ${v.title}`}
                            >
                              <PlayIcon />
                            </Link>
                          </div>
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>

          {moreError && (
            <div className="studio-error" role="alert" style={{ marginTop: 16 }}>
              {moreError}
            </div>
          )}

          {nextCursor && !loading && (
            <div className="studio-more">
              <button type="button" className="btn" onClick={() => void loadMore()} disabled={loadingMore}>
                {loadingMore ? <Spinner size={18} /> : 'Load more'}
              </button>
            </div>
          )}
        </>
      )}

      {editTarget && (
        <EditDialog
          video={editTarget}
          onClose={closeEditDialog}
          onSaved={(updated) => {
            setVideos((prev) => (prev ? prev.map((v) => (v.id === updated.id ? updated : v)) : prev))
            setEditTarget(null)
          }}
        />
      )}

      {deleteTarget && (
        <DeleteDialog
          video={deleteTarget}
          onClose={closeDeleteDialog}
          onDeleted={(id) => {
            setVideos((prev) => (prev ? prev.filter((v) => v.id !== id) : prev))
            setDeleteTarget(null)
          }}
        />
      )}
    </div>
  )
}

const STUDIO_CSS = `
.studio-wrap { max-width: 1200px; margin: 0 auto; }
.studio-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
.studio-title { font-size: 24px; font-weight: 600; }
.studio-table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); }
.studio-table { width: 100%; min-width: 760px; border-collapse: collapse; }
.studio-table th {
  text-align: left; padding: 12px 16px; white-space: nowrap;
  font-size: 12px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.4px;
  color: var(--text-2); border-bottom: 1px solid var(--border);
}
.studio-table td { padding: 12px 16px; border-bottom: 1px solid var(--border); vertical-align: middle; }
.studio-table tbody tr:last-child td { border-bottom: none; }
.studio-table tbody tr:hover { background: var(--bg-hover); }
th.studio-num, td.studio-num { text-align: right; font-variant-numeric: tabular-nums; }
.studio-date { white-space: nowrap; }
.studio-video { display: flex; gap: 12px; align-items: center; min-width: 280px; }
.studio-video__text { min-width: 0; flex: 1; }
.studio-video__title {
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  font-weight: 500;
}
.studio-video__title:hover { color: var(--link); }
.studio-thumb {
  position: relative; display: block; width: 120px; aspect-ratio: 16 / 9; flex-shrink: 0;
  border-radius: 8px; overflow: hidden; background: var(--bg-input);
}
.studio-thumb img { width: 100%; height: 100%; object-fit: cover; }
.studio-thumb__ph { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; color: var(--text-2); }
.studio-thumb__dur {
  position: absolute; bottom: 4px; right: 4px; padding: 1px 4px;
  background: rgba(0, 0, 0, 0.8); border-radius: 4px; color: #fff; font-size: 11px; font-weight: 500;
}
.studio-badge { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; white-space: nowrap; }
.studio-badge__dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.studio-actions { display: flex; gap: 4px; }
.studio-actions .icon-btn { width: 34px; height: 34px; color: var(--text-2); }
.studio-actions .icon-btn:hover { color: var(--text); }
.studio-more { display: flex; justify-content: center; padding: 20px 0; }
.studio-error {
  padding: 12px 16px; margin-bottom: 16px; border-radius: 10px;
  background: rgba(255, 78, 69, 0.12); color: var(--danger);
}
.studio-count { font-size: 12px; text-align: right; }
.studio-overlay {
  position: fixed; inset: 0; z-index: 300;
  display: flex; align-items: flex-start; justify-content: center;
  padding: 48px 16px; overflow-y: auto;
  background: rgba(0, 0, 0, 0.6);
}
.studio-modal {
  width: 100%; max-width: 560px;
  background: var(--bg-raised); border-radius: var(--radius);
  padding: 20px 24px 24px; box-shadow: 0 8px 40px rgba(0, 0, 0, 0.6);
}
.studio-modal--small { max-width: 420px; }
.studio-modal__head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.studio-modal__head h2 { font-size: 18px; font-weight: 600; }
.studio-modal__actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
`
