import { useEffect } from 'react'
import type { RefObject } from 'react'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((element) => !element.hasAttribute('aria-hidden') && element.offsetParent !== null)
}

/** The open dialogs, innermost last: only the innermost one handles Tab and Escape. */
const openDialogs: HTMLElement[] = []

/**
 * Accessible modal behaviour for an already-rendered dialog element: moves
 * focus inside on open (to `[data-autofocus]` or the first focusable control),
 * keeps Tab/Shift+Tab inside, closes on Escape, and restores focus to the
 * previously focused element on close. A dialog opened over another one (the
 * email-confirmation dialog over a dashboard dialog) takes the keyboard until
 * it closes.
 */
export function useModalFocus(
  dialogRef: RefObject<HTMLElement | null>,
  options: { open: boolean; onClose: () => void },
): void {
  const { open, onClose } = options
  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (!dialog) return
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const initial = dialog.querySelector<HTMLElement>('[data-autofocus]') ?? focusableElements(dialog)[0] ?? dialog
    if (initial === dialog && !dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1')
    window.requestAnimationFrame(() => initial.focus())
    openDialogs.push(dialog)

    const onKeyDown = (event: KeyboardEvent) => {
      if (openDialogs[openDialogs.length - 1] !== dialog) return
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = focusableElements(dialog)
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = focusable[0]!
      const last = focusable[focusable.length - 1]!
      const active = document.activeElement
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      const index = openDialogs.lastIndexOf(dialog)
      if (index >= 0) openDialogs.splice(index, 1)
      previouslyFocused?.focus()
    }
  }, [dialogRef, onClose, open])
}
