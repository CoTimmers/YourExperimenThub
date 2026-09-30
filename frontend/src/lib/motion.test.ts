// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prefersReducedMotion, scrollIntoViewRespectingMotion } from './motion'

function mockReducedMotion(reduce: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion: reduce'),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
}

describe('scrollIntoViewRespectingMotion', () => {
  const original = window.matchMedia
  afterEach(() => {
    window.matchMedia = original
  })

  it('scrolls smoothly by default and instantly under prefers-reduced-motion', () => {
    const target = document.createElement('div')
    target.scrollIntoView = vi.fn()

    mockReducedMotion(false)
    expect(prefersReducedMotion()).toBe(false)
    scrollIntoViewRespectingMotion(target)
    expect(target.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'start' })

    mockReducedMotion(true)
    expect(prefersReducedMotion()).toBe(true)
    scrollIntoViewRespectingMotion(target, 'nearest')
    expect(target.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'auto', block: 'nearest' })
  })

  it('tolerates a missing target and a browser without matchMedia', () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia
    expect(prefersReducedMotion()).toBe(false)
    expect(() => scrollIntoViewRespectingMotion(null)).not.toThrow()
  })
})
