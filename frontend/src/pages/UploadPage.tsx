import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { uploadVideo } from '../api/endpoints.ts'
import type { Visibility } from '../api/types.ts'
import { useEmailVerificationGate } from '../lib/emailVerificationGate.ts'
import { CLIENT_MAX_UPLOAD_MB, uploadErrorMessage } from '../lib/uploadErrors.ts'

const MAX_UPLOAD_MB = CLIENT_MAX_UPLOAD_MB
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
const MAX_TITLE_LEN = 100
const MAX_DESCRIPTION_LEN = 5000
const MAX_TAGS = 10
const MAX_TAG_LEN = 30
/** The server's `tags` field: one comma-separated string of at most 1 000 characters. */
const MAX_TAGS_INPUT_LEN = 1000

const VISIBILITY_OPTIONS: Array<{ value: Visibility; label: string; hint: string }> = [
  { value: 'public', label: 'Public', hint: 'Everyone can watch — appears in the home feed and search.' },
  { value: 'unlisted', label: 'Unlisted', hint: 'Anyone with the link can watch — hidden from feeds, search and your channel page.' },
  { value: 'private', label: 'Private', hint: 'Only you can watch.' },
]

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/** Client-side pre-check mirroring the server's allowlist (mp4/webm) and size limit. */
function validateFile(f: File): string | null {
  const name = f.name.toLowerCase()
  const extOk = name.endsWith('.mp4') || name.endsWith('.webm')
  const typeOk = f.type === 'video/mp4' || f.type === 'video/webm'
  if (!extOk && !typeOk) return 'Unsupported file type. Only MP4 and WebM videos can be uploaded.'
  if (f.size > MAX_UPLOAD_BYTES) {
    return `This file is ${formatBytes(f.size)} — the maximum upload size is ${MAX_UPLOAD_MB} MB.`
  }
  return null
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

function fileNameToTitle(name: string): string {
  return name.replace(/\.[^.]+$/, '').slice(0, MAX_TITLE_LEN)
}

function UploadGlyph() {
  return (
    <svg width="44" height="44" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 3.5 6.5 9h3.75v6.5h3.5V9h3.75L12 3.5Z" />
      <path d="M5 18h14v2H5v-2Z" />
    </svg>
  )
}

function FileGlyph() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M10 9.5v5l4.5-2.5L10 9.5Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** What the email-confirmation dialog says about the upload form. */
const UPLOAD_KEPT_NOTE = 'Your file and its details stay selected on this page: upload once your address is confirmed.'

export default function UploadPage() {
  const navigate = useNavigate()
  const emailGate = useEmailVerificationGate()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [tagsInput, setTagsInput] = useState('')
  const [visibility, setVisibility] = useState<Visibility>('public')

  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const tags = parseTags(tagsInput)
  const tagError = tagsProblem(tags)

  // Warn before navigating away mid-upload.
  useEffect(() => {
    if (!uploading) return
    const handler = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [uploading])

  function selectFile(f: File) {
    const problem = validateFile(f)
    if (problem) {
      setFileError(problem)
      return
    }
    setFileError(null)
    setSubmitError(null)
    setFile(f)
    setTitle((current) => current || fileNameToTitle(f.name))
  }

  async function handleSubmit(e: { preventDefault: () => void }) {
    e.preventDefault()
    if (!file || uploading) return
    const trimmedTitle = title.trim()
    if (!trimmedTitle) {
      setSubmitError('A title is required.')
      return
    }
    if (tagError) {
      setSubmitError(tagError)
      return
    }
    // An unconfirmed address: say so before sending the file (it stays selected).
    const retry = () => void submitRef.current({ preventDefault: () => {} })
    if (!emailGate.ensureVerified({ actionLabel: 'Upload', retry, keptNote: UPLOAD_KEPT_NOTE })) return
    setSubmitError(null)
    setUploading(true)
    setProgress(0)
    try {
      const video = await uploadVideo(
        {
          file,
          title: trimmedTitle,
          description: description.trim() || undefined,
          tags: tags.length > 0 ? tags.join(',') : undefined,
          visibility,
        },
        setProgress,
      )
      navigate(`/watch/${video.id}`)
    } catch (err) {
      setUploading(false)
      if (emailGate.handleError(err, { actionLabel: 'Upload', retry, keptNote: UPLOAD_KEPT_NOTE })) return
      setSubmitError(uploadErrorMessage(err))
    }
  }
  const submitRef = useRef(handleSubmit)
  submitRef.current = handleSubmit

  return (
    <div className="up-wrap">
      <style>{UPLOAD_CSS}</style>
      <h1 className="up-title">Upload video</h1>

      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/webm,.mp4,.webm"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0]
          if (f) selectFile(f)
          e.currentTarget.value = ''
        }}
      />

      {!file ? (
        <>
          <div
            className={dragOver ? 'up-drop up-drop--over' : 'up-drop'}
            role="button"
            tabIndex={0}
            aria-label="Select a video file to upload"
            onDragOver={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragOver(false)
              const f = e.dataTransfer.files?.[0]
              if (f) selectFile(f)
            }}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                fileInputRef.current?.click()
              }
            }}
          >
            <div className="up-drop__icon">
              <UploadGlyph />
            </div>
            <div className="up-drop__title">Drag and drop a video file to upload</div>
            <div className="muted">Your video stays private until you publish it. MP4 or WebM, up to {MAX_UPLOAD_MB} MB.</div>
            <span className="btn btn-primary">Select file</span>
          </div>
          {fileError && (
            <div className="up-error" role="alert">
              {fileError}
            </div>
          )}
        </>
      ) : (
        <form onSubmit={handleSubmit}>
          <div className="up-file">
            <FileGlyph />
            <div className="up-file__meta">
              <div className="up-file__name">{file.name}</div>
              <div className="muted">{formatBytes(file.size)}</div>
            </div>
            {!uploading && (
              <button type="button" className="btn" onClick={() => fileInputRef.current?.click()}>
                Change file
              </button>
            )}
          </div>
          {fileError && (
            <div className="up-error" role="alert">
              {fileError}
            </div>
          )}

          <div className="card">
            <div className="field">
              <label htmlFor="up-title-input">
                Title <span className="up-req">(required)</span>
              </label>
              <input
                id="up-title-input"
                className="input"
                value={title}
                maxLength={MAX_TITLE_LEN}
                required
                disabled={uploading}
                placeholder="Add a title that describes your video"
                onChange={(e) => setTitle(e.currentTarget.value)}
              />
              <div className="up-count muted">
                {title.length}/{MAX_TITLE_LEN}
              </div>
            </div>

            <div className="field">
              <label htmlFor="up-desc-input">Description</label>
              <textarea
                id="up-desc-input"
                className="input"
                rows={5}
                value={description}
                maxLength={MAX_DESCRIPTION_LEN}
                disabled={uploading}
                placeholder="Tell viewers about your video"
                onChange={(e) => setDescription(e.currentTarget.value)}
              />
              <div className="up-count muted">
                {description.length}/{MAX_DESCRIPTION_LEN}
              </div>
            </div>

            <div className="field">
              <label htmlFor="up-tags-input">Tags</label>
              <input
                id="up-tags-input"
                className="input"
                value={tagsInput}
                maxLength={MAX_TAGS_INPUT_LEN}
                disabled={uploading}
                placeholder="gaming, tutorial, music"
                onChange={(e) => setTagsInput(e.currentTarget.value)}
              />
              <div className="muted" style={{ fontSize: 12 }}>
                Separate tags with commas. Up to {MAX_TAGS} tags, {MAX_TAG_LEN} characters each.
              </div>
              {tags.length > 0 && (
                <div className="up-chips">
                  {tags.map((tag) => (
                    <span key={tag} className={tag.length > MAX_TAG_LEN ? 'chip up-chip--bad' : 'chip'}>
                      {tag}
                    </span>
                  ))}
                </div>
              )}
              {tagError && <div className="form-error">{tagError}</div>}
            </div>

            <fieldset className="field" style={{ border: 0, padding: 0 }}>
              <legend>Visibility</legend>
              <div className="up-vis">
                {VISIBILITY_OPTIONS.map((opt) => (
                  <label
                    key={opt.value}
                    className={visibility === opt.value ? 'up-vis__opt up-vis__opt--active' : 'up-vis__opt'}
                  >
                    <input
                      type="radio"
                      name="visibility"
                      value={opt.value}
                      checked={visibility === opt.value}
                      disabled={uploading}
                      onChange={() => setVisibility(opt.value)}
                    />
                    <span>
                      <span className="up-vis__label">{opt.label}</span>
                      <span className="up-vis__hint muted">{opt.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {submitError && (
              <div className="up-error" role="alert">
                {submitError}
              </div>
            )}

            {uploading ? (
              <div aria-live="polite">
                <div
                  className="up-progress"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progress}
                >
                  <div className="up-progress__fill" style={{ width: `${progress}%` }} />
                </div>
                <div className="up-progress__text muted">
                  {progress < 100 ? `Uploading… ${progress}%` : 'Processing video…'}
                </div>
              </div>
            ) : (
              <div className="up-actions">
                <button type="submit" className="btn btn-primary" disabled={!title.trim() || tagError !== null}>
                  Upload video
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setFile(null)
                    setSubmitError(null)
                    setFileError(null)
                    setProgress(0)
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </form>
      )}
    </div>
  )
}

const UPLOAD_CSS = `
.up-wrap { max-width: 860px; margin: 0 auto; }
.up-title { font-size: 24px; font-weight: 600; margin-bottom: 20px; }
.up-drop {
  display: flex; flex-direction: column; align-items: center; gap: 14px;
  padding: 64px 24px; text-align: center; cursor: pointer;
  background: var(--bg-raised); border: 1.5px dashed var(--border); border-radius: var(--radius);
  transition: border-color 0.15s ease, background 0.15s ease;
}
.up-drop--over { border-color: var(--link); background: rgba(62, 166, 255, 0.08); }
.up-drop__icon {
  display: flex; align-items: center; justify-content: center;
  width: 96px; height: 96px; border-radius: 50%;
  background: var(--bg-input); color: var(--text-2);
}
.up-drop__title { font-size: 16px; font-weight: 500; }
.up-file {
  display: flex; align-items: center; gap: 14px;
  padding: 12px 16px; margin-bottom: 16px;
  background: var(--bg-raised); border-radius: var(--radius); color: var(--text-2);
}
.up-file__meta { flex: 1; min-width: 0; }
.up-file__name { font-weight: 500; color: var(--text); word-break: break-all; }
.up-req { color: var(--text-2); font-weight: 400; }
.up-count { font-size: 12px; text-align: right; }
.up-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
.up-chips .chip { cursor: default; height: 28px; font-size: 13px; }
.up-chip--bad { outline: 1px solid var(--danger); color: var(--danger); }
.up-vis { display: flex; flex-direction: column; gap: 8px; }
.up-vis__opt {
  display: flex; gap: 12px; align-items: flex-start;
  padding: 12px 14px; cursor: pointer;
  border: 1px solid var(--border); border-radius: 10px;
}
.up-vis__opt--active { border-color: var(--link); background: rgba(62, 166, 255, 0.06); }
.up-vis__opt input { margin: 3px 0 0; accent-color: var(--link); }
.up-vis__label { display: block; font-weight: 500; }
.up-vis__hint { display: block; font-size: 13px; margin-top: 2px; }
.up-error {
  padding: 12px 16px; margin: 0 0 16px; border-radius: 10px;
  background: rgba(255, 78, 69, 0.12); color: var(--danger);
}
.up-progress { height: 8px; border-radius: 4px; background: var(--chip); overflow: hidden; }
.up-progress__fill { height: 100%; background: var(--accent); border-radius: 4px; transition: width 0.2s ease; }
.up-progress__text { margin-top: 8px; font-size: 13px; }
.up-actions { display: flex; align-items: center; gap: 12px; }
`
