/*
 * Motion preferences for scripted animation. The global CSS rule for
 * `prefers-reduced-motion` cannot reach `scrollIntoView({ behavior: 'smooth' })`
 * calls made from JavaScript: they ask here first.
 */

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** Scrolls `target` into view: smoothly, or instantly when the user asked for reduced motion. */
export function scrollIntoViewRespectingMotion(target: Element | null | undefined, block: ScrollLogicalPosition = 'start'): void {
  target?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block })
}
