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

/**
 * Accessible modal behaviour for an already-rendered dialog element: moves
 * focus inside on open (to `[data-autofocus]` or the first focusable control),
 * keeps Tab/Shift+Tab inside, closes on Escape, and restores focus to the
 * previously focused element on close.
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

    const onKeyDown = (event: KeyboardEvent) => {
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
      previouslyFocused?.focus()
    }
  }, [dialogRef, onClose, open])
}
