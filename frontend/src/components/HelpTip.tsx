import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FocusEvent } from 'react'
import { BUILDER_HELP, builderHelpHref, type BuilderHelpId } from '../lib/builderHelp.ts'

/** Closes the help tip open elsewhere on the page: one at a time. */
let closeOpenTip: (() => void) | null = null

const GAP = 8
const MARGIN = 12

/**
 * A "?" button beside a builder concept that opens a short explanation and a
 * link to its section of the researcher guide (new tab). The text comes from
 * lib/builderHelp.ts. Closes on a second click, Escape (focus back on the
 * button), a click or tap outside, or when focus leaves it. Inside a locked
 * (disabled) fieldset the button is disabled like every control there, and
 * hidden.
 */
export default function HelpTip({ topic }: { topic: BuilderHelpId }) {
  const entry = BUILDER_HELP[topic]
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const wrapperRef = useRef<HTMLSpanElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const popoverId = useId()
  const titleId = useId()

  const close = useCallback(() => setOpen(false), [])

  function toggle() {
    if (open) {
      setOpen(false)
      return
    }
    closeOpenTip?.()
    setPosition(null)
    setOpen(true)
  }

  // One tip open at a time.
  useEffect(() => {
    if (!open) return
    closeOpenTip = close
    return () => {
      if (closeOpenTip === close) closeOpenTip = null
    }
  }, [close, open])

  // Below the button (above it when there is no room), kept inside the viewport.
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const button = buttonRef.current
      const popover = popoverRef.current
      if (!button || !popover) return
      const anchor = button.getBoundingClientRect()
      const width = popover.offsetWidth
      const height = popover.offsetHeight
      const left = Math.max(MARGIN, Math.min(anchor.left + anchor.width / 2 - width / 2, window.innerWidth - width - MARGIN))
      const below = anchor.bottom + GAP
      const fitsBelow = below + height <= window.innerHeight - MARGIN
      const top = fitsBelow || anchor.top - GAP - height < MARGIN ? below : anchor.top - GAP - height
      setPosition({ top, left })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  // Escape (focus back on the button) and a click or tap outside close it.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      buttonRef.current?.focus()
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  function onBlur(event: FocusEvent<HTMLSpanElement>) {
    const next = event.relatedTarget
    if (open && next instanceof Node && !event.currentTarget.contains(next)) setOpen(false)
  }

  return (
    <span ref={wrapperRef} className="help-tip" onBlur={onBlur}>
      <button
        ref={buttonRef}
        type="button"
        className="help-tip__button"
        aria-label={`Help: ${entry.title}`}
        aria-expanded={open}
        aria-controls={popoverId}
        onClick={toggle}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
          <path d="M9.2 9.3a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.5-2.8 4.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="12" cy="18.2" r=".6" fill="currentColor" />
        </svg>
      </button>
      <span
        ref={popoverRef}
        id={popoverId}
        role="group"
        aria-labelledby={titleId}
        className="help-tip__popover"
        hidden={!open}
        style={position ? { top: position.top, left: position.left } : { visibility: 'hidden' }}
      >
        <strong id={titleId} className="help-tip__title">{entry.title}</strong>
        <span className="help-tip__summary">{entry.summary}</span>
        <a className="help-tip__link" href={builderHelpHref(topic)} target="_blank" rel="noopener noreferrer">
          Read more in the guide<span className="visually-hidden"> (opens in a new tab)</span>
        </a>
      </span>
    </span>
  )
}
