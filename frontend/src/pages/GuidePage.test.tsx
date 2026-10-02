// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import GuidePage from './GuidePage'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement | null = null

function renderAt(url: string) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  // jsdom has no layout: scrolling is a no-op here.
  Element.prototype.scrollIntoView = () => {}
  window.scrollTo = () => {}
  act(() => root!.render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/guide" element={<GuidePage document="guide" />} />
        <Route path="/guide/codebook" element={<GuidePage document="codebook" />} />
      </Routes>
    </MemoryRouter>,
  ))
}

/** Types into a controlled input the way React listens for it. */
function typeInto(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('the researcher guide and the export codebook in the app', () => {
  it('renders the codebook from docs/CODEBOOK.md, with its contents and a link to the guide', () => {
    renderAt('/guide/codebook#users')
    expect(container!.querySelector('h1')?.textContent).toBe('Export codebook')
    expect(container!.querySelector('h3#users')).not.toBeNull()
    const switchLinks = container!.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Documentation"] a')
    expect(Array.from(switchLinks, (link) => [link.getAttribute('href'), link.getAttribute('aria-current')])).toEqual([
      ['/guide', null],
      ['/guide/codebook', 'page'],
    ])
    expect(switchLinks[0]!.textContent).toContain('Researcher guide')
    expect(container!.querySelector('nav a[href="#tables"]')).not.toBeNull()
    // The tables are subsections in the contents.
    expect(container!.querySelector('nav li a[href="#tables"] + ol a[href="#users"]')).not.toBeNull()
    // Every table of the codebook is rendered as a table.
    expect(container!.querySelectorAll('table').length).toBeGreaterThan(8)
  })

  it('renders the guide, whose links to the codebook stay in the app', () => {
    renderAt('/guide')
    expect(container!.querySelector('h1')?.textContent).toBe('Researcher guide')
    expect(container!.querySelector('h2#consent-and-data-protection')).not.toBeNull()
    expect(container!.querySelector('article a[href="/guide/codebook"]')).not.toBeNull()
    expect(container!.querySelector('article a[href="/terms"]')).not.toBeNull()
  })

  it('shows its contents beside the document instead of the in-document list', () => {
    renderAt('/guide')
    const article = container!.querySelector('article')!
    expect(article.textContent).not.toMatch(/^Researcher guide.*Contents/s)
    expect(Array.from(article.querySelectorAll('p strong'), (strong) => strong.textContent)).not.toContain('Contents')
    const toc = container!.querySelector('nav.guide-toc')!
    expect(toc.getAttribute('aria-label')).toBe('Researcher guide: contents')
    const top = Array.from(toc.querySelectorAll(':scope .guide-toc__list > li > a'), (link) => link.getAttribute('href'))
    expect(top[0]).toBe('#quick-start')
    expect(top).toContain('#troubleshooting-and-faq')
    const building = Array.from(toc.querySelectorAll('a[href="#building-a-study"] + ol a'), (link) => link.getAttribute('href'))
    expect(building).toEqual(['#1-study', '#2-data', '#3-recommender', '#4-participants', '#5-participant-flow', '#6-review-and-publish'])
    // Every entry leads to a heading of the article.
    for (const link of toc.querySelectorAll<HTMLAnchorElement>('a')) {
      expect(article.querySelector(`[id="${link.getAttribute('href')!.slice(1)}"]`), link.getAttribute('href')!).not.toBeNull()
    }
  })

  it('filters the contents as the reader types, and says when nothing matches', () => {
    renderAt('/guide')
    const input = container!.querySelector<HTMLInputElement>('.guide-toc input[type="search"]')!
    expect(container!.querySelector(`label[for="${input.id}"]`)?.textContent).toBe('Filter the sections')
    typeInto(input, 'python')
    expect(Array.from(container!.querySelectorAll('.guide-toc__list a'), (link) => link.textContent)).toEqual(['Quick Python functions', 'Python projects'])
    typeInto(input, 'participants')
    expect(Array.from(container!.querySelectorAll('.guide-toc__list a'), (link) => link.textContent)).toEqual([
      'Building a study', '4. Participants', 'Recruiting participants', 'Synthetic participants',
    ])
    typeInto(input, 'zzz')
    expect(container!.querySelector('.guide-toc__list')).toBeNull()
    expect(container!.querySelector('.guide-toc [role="status"]')?.textContent).toBe('No section title matches “zzz”.')
    // Escape clears the filter.
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(input.value).toBe('')
    expect(container!.querySelectorAll('.guide-toc__list a').length).toBeGreaterThan(20)
  })

  it('folds the contents behind a button on small screens: it opens, and closes on Escape or a chosen section', () => {
    renderAt('/guide')
    const toc = container!.querySelector<HTMLElement>('nav.guide-toc')!
    const toggle = toc.querySelector<HTMLButtonElement>('button.guide-toc__toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBe(toc.querySelector('.guide-toc__panel'))
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toc.hasAttribute('data-open')).toBe(true)
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle)
    act(() => toggle.click())
    act(() => toc.querySelector<HTMLAnchorElement>('a[href="#python-projects"]')!.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('marks the section being read, and offers a way back to the top once the reader is far down', () => {
    renderAt('/guide/codebook')
    const article = container!.querySelector('article')!
    // Headings above the reading line are read; the first one below it is not yet.
    const positions: Record<string, number> = { 'getting-the-data': -900, 'file-formats': -400, csv: 40, json: 600 }
    for (const heading of article.querySelectorAll<HTMLElement>('h2, h3')) {
      heading.getBoundingClientRect = () => ({ top: positions[heading.id] ?? 2000 } as DOMRect)
    }
    // A long page scrolled far down; animation frames run at once.
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(50000)
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(3000)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0)
      return 0
    })
    act(() => {
      window.dispatchEvent(new Event('scroll'))
    })
    const current = container!.querySelector('.guide-toc a[aria-current="location"]')
    expect(current?.getAttribute('href')).toBe('#csv')
    expect(container!.querySelector('.guide-toc a[href="#file-formats"]')?.hasAttribute('data-within')).toBe(true)
    expect(container!.querySelector('.guide-toc__toggle')?.textContent).toContain('CSV')
    const top = container!.querySelector<HTMLButtonElement>('button.guide-top')!
    expect(top.hasAttribute('data-hidden')).toBe(false)
    expect(top.getAttribute('aria-hidden')).toBeNull()
    expect(top.textContent).toBe('Back to top')
  })
})
