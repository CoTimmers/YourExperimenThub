import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

interface CommentComposerProps {
  placeholder: string
  /** Label of the submit button: 'Comment' | 'Reply' | 'Save'. */
  submitLabel: string
  initialText?: string
  autoFocus?: boolean
  /** Collapsed (no action buttons) until focused — the main add-comment box. */
  collapsible?: boolean
  /** Optional avatar rendered to the left of the input. */
  avatar?: ReactNode
  /** Must throw (reject) on failure so the composer can surface the error. */
  onSubmit: (text: string) => Promise<void>
  onCancel?: () => void
}

/**
 * YouTube-style underline composer used for adding, replying to, and editing
 * comments. Auto-grows, shows Cancel/submit buttons when active, and surfaces
 * ApiError messages inline.
 */
export default function CommentComposer({
  placeholder,
  submitLabel,
  initialText = '',
  autoFocus = false,
  collapsible = false,
  avatar,
  onSubmit,
  onCancel,
}: CommentComposerProps) {
  const [text, setText] = useState(initialText)
  const [active, setActive] = useState(!collapsible)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (autoFocus) {
      const el = inputRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }
    }
  }, [autoFocus])

  function autoGrow() {
    const el = inputRef.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
    }
  }

  function resetHeight() {
    const el = inputRef.current
    if (el) el.style.height = 'auto'
  }

  async function submit() {
    const trimmed = text.trim()
    if (!trimmed || busy) return
    setBusy(true)
    setError(null)
    try {
      await onSubmit(trimmed)
      setText('')
      if (collapsible) setActive(false)
      resetHeight()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  function cancel() {
    setText('')
    setError(null)
    if (collapsible) setActive(false)
    resetHeight()
    onCancel?.()
  }

  const showActions = active || text.trim() !== ''

  return (
    <div className="watch-composer">
      {avatar}
      <div className="watch-composer__body">
        <textarea
          ref={inputRef}
          className="watch-composer__input"
          rows={1}
          maxLength={2000}
          placeholder={placeholder}
          value={text}
          disabled={busy}
          onFocus={() => setActive(true)}
          onChange={(e) => {
            setText(e.target.value)
            autoGrow()
          }}
        />
        {error && <p className="watch-composer__error">{error}</p>}
        {showActions && (
          <div className="watch-composer__actions">
            <button type="button" className="btn" onClick={cancel} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void submit()}
              disabled={busy || text.trim() === ''}
            >
              {submitLabel}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
