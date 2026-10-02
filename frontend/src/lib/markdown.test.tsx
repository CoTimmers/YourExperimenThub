// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import codebook from '../../../docs/CODEBOOK.md?raw'
import guide from '../../../docs/RESEARCHER-GUIDE.md?raw'
import { filterOutline, headingSlug, markdownOutline, parseMarkdown, renderMarkdown, safeLink } from './markdown'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const DOCUMENT_LINKS = { 'RESEARCHER-GUIDE.md': '/guide', 'CODEBOOK.md': '/guide/codebook' }

let root: Root | null = null
let container: HTMLDivElement | null = null

function render(source: string, options: { omitContentsList?: boolean } = {}): HTMLDivElement {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(<MemoryRouter>{renderMarkdown(source, { documentLinks: DOCUMENT_LINKS, ...options })}</MemoryRouter>))
  return container
}

/** A clipboard that records what was copied (jsdom has none). */
function mockClipboard(writeText: (text: string) => Promise<void> = async () => {}) {
  const spy = vi.fn(writeText)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: spy } })
  return spy
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.useRealTimers()
})

describe('the documentation renderer', () => {
  it('renders the subset the documents use', () => {
    const page = render([
      '# Title',
      '',
      'Some **bold**, *italic* and `code` text,',
      'continued on a second line.',
      '',
      '## Rankings, fallbacks and warnings',
      '',
      '- one',
      '- two with [a link](https://example.org/x)',
      '  - nested',
      '',
      '1. first',
      '2. second',
      '',
      '| Column | Values |',
      '|---|---|',
      '| `tags` | `a\\|b` |',
      '',
      '```python',
      'print("<b>")',
      '```',
      '',
      '> A note.',
    ].join('\n'))
    expect(page.querySelector('h1')?.textContent).toBe('Title')
    expect(page.querySelector('h2')?.id).toBe('rankings-fallbacks-and-warnings')
    expect(page.querySelector('p strong')?.textContent).toBe('bold')
    expect(page.querySelector('p em')?.textContent).toBe('italic')
    expect(page.querySelector('p')?.textContent).toBe('Some bold, italic and code text, continued on a second line.')
    expect(page.querySelectorAll('ul > li')).toHaveLength(3)
    expect(page.querySelector('ul li ul li')?.textContent).toBe('nested')
    expect(page.querySelectorAll('ol > li')).toHaveLength(2)
    expect(Array.from(page.querySelectorAll('td'), (cell) => cell.textContent)).toEqual(['tags', 'a|b'])
    expect(page.querySelector('pre code')?.textContent).toBe('print("<b>")')
    expect(page.querySelector('blockquote')?.textContent).toBe('A note.')
    const external = page.querySelector<HTMLAnchorElement>('a[href="https://example.org/x"]')!
    expect(external.target).toBe('_blank')
    expect(external.rel).toBe('noopener noreferrer')
  })

  it('never turns text into markup or script', () => {
    const page = render([
      '<script>window.injected = true</script>',
      '',
      '<img src="x" onerror="window.injected = true">',
      '',
      '| <b>cell</b> | x |',
      '|---|---|',
      '| <iframe src="https://evil.example"></iframe> | y |',
      '',
      '## <em>heading</em>',
    ].join('\n'))
    expect(page.querySelector('script, img, iframe, b, em')).toBeNull()
    expect(page.textContent).toContain('<script>window.injected = true</script>')
    expect(page.textContent).toContain('<img src="x" onerror="window.injected = true">')
    expect((window as unknown as { injected?: boolean }).injected).toBeUndefined()
  })

  it('keeps only safe links: http(s), anchors, app paths and the documents; anything else is text', () => {
    const unsafe = [
      'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>', '//evil.example/x', '/\\evil.example', 'mailto:a@example.org',
      '../README.md', 'API-CONTRACT.md#auth', 'file:///etc/passwd', 'https://', '#',
    ]
    for (const href of unsafe) expect(safeLink(href, { documentLinks: DOCUMENT_LINKS }), href).toBeNull()
    expect(safeLink('https://example.org/a?b=c')).toEqual({ kind: 'external', href: 'https://example.org/a?b=c' })
    expect(safeLink('#users')).toEqual({ kind: 'anchor', href: '#users' })
    expect(safeLink('/terms')).toEqual({ kind: 'app', to: '/terms' })
    expect(safeLink('CODEBOOK.md#users', { documentLinks: DOCUMENT_LINKS })).toEqual({ kind: 'app', to: '/guide/codebook#users' })
    expect(safeLink('./RESEARCHER-GUIDE.md', { documentLinks: DOCUMENT_LINKS })).toEqual({ kind: 'app', to: '/guide' })

    const page = render('[click](javascript:alert(1)) and [data](data:text/html,x) and [ok](CODEBOOK.md#users)')
    expect(Array.from(page.querySelectorAll('a'), (link) => link.getAttribute('href'))).toEqual(['/guide/codebook#users'])
    expect(page.textContent).toBe('click and data and ok')
  })

  it('makes GitHub-style anchors', () => {
    expect(headingSlug('Identifiers and how the tables join')).toBe('identifiers-and-how-the-tables-join')
    expect(headingSlug('`questionnaireResponses`')).toBe('questionnaireresponses')
    expect(headingSlug('Participants: modes & recruitment')).toBe('participants-modes--recruitment')
    expect(markdownOutline('## A\n\n## A\n')).toEqual([{ id: 'a', title: 'A', children: [] }, { id: 'a-1', title: 'A', children: [] }])
  })

  it('lists the h2 sections with their h3 subsections, with the anchors of the rendered headings', () => {
    const source = [
      '# Title',
      '## Building a study',
      '### 1. Study',
      '### 2. Data',
      '#### Deeper (not listed)',
      '## `rankingEvents` and *more*',
      '### Data',
      '## Building a study',
    ].join('\n\n')
    const outline = markdownOutline(source)
    expect(outline).toEqual([
      { id: 'building-a-study', title: 'Building a study', children: [
        { id: '1-study', title: '1. Study' },
        { id: '2-data', title: '2. Data' },
      ] },
      { id: 'rankingevents-and-more', title: 'rankingEvents and more', children: [{ id: 'data', title: 'Data' }] },
      { id: 'building-a-study-1', title: 'Building a study', children: [] },
    ])
    // The rendered headings carry exactly these ids, and their anchors point at them.
    const page = render(source)
    const ids = outline.flatMap((section) => [section.id, ...section.children.map((child) => child.id)])
    for (const id of ids) {
      const heading = page.querySelector(`[id="${id}"]`)
      expect(heading?.tagName, id).toMatch(/^H[23]$/)
      expect(heading?.querySelector('a.markdown__anchor')?.getAttribute('href')).toBe(`#${id}`)
    }
    expect(page.querySelector('h1 a.markdown__anchor')).toBeNull()
    expect(page.querySelector('#building-a-study a.markdown__anchor')?.getAttribute('aria-label')).toBe('Link to section “Building a study” (copies the link)')
  })

  it('gives both documents a table of contents that matches their headings', () => {
    for (const source of [guide, codebook]) {
      const outline = markdownOutline(source)
      expect(outline.length).toBeGreaterThan(8)
      const page = render(source)
      for (const section of outline) {
        expect(page.querySelector(`h2[id="${section.id}"]`), section.id).not.toBeNull()
        for (const child of section.children) expect(page.querySelector(`h3[id="${child.id}"]`), child.id).not.toBeNull()
      }
      act(() => root?.unmount())
      container?.remove()
      root = null
    }
    expect(markdownOutline(codebook).find((section) => section.id === 'tables')?.children.map((child) => child.id))
      .toEqual(['videos', 'users', 'interactions', 'questionnaireresponses', 'syntheticllmcalls', 'rankingevents', 'algorithms', 'feedbackquestions'])
  })

  it('filters the table of contents by title, ignoring case and accents', () => {
    const outline = markdownOutline('## Building a study\n\n### 1. Study\n\n### 2. Data\n\n## Exporting data\n\n## Réponses\n')
    expect(filterOutline(outline, '')).toEqual(outline)
    // A matching subsection keeps its section, with only the matching subsections.
    expect(filterOutline(outline, 'data')).toEqual([
      { id: 'building-a-study', title: 'Building a study', children: [{ id: '2-data', title: '2. Data' }] },
      { id: 'exporting-data', title: 'Exporting data', children: [] },
    ])
    // A matching section keeps all its subsections.
    expect(filterOutline(outline, 'BUILDING')[0]?.children).toHaveLength(2)
    expect(filterOutline(outline, 'reponses').map((section) => section.id)).toEqual(['réponses'])
    expect(filterOutline(outline, 'export  data').map((section) => section.id)).toEqual(['exporting-data'])
    expect(filterOutline(outline, 'nothing like this')).toEqual([])
  })

  it('leaves out the document\'s own contents list when the page shows one', () => {
    const source = '# Guide\n\nIntro.\n\n**Contents**\n\n- [One](#one)\n- [Two](#two)\n\n## One\n\nText.\n\n- a real list\n'
    const withList = render(source)
    expect(withList.querySelectorAll('ul')).toHaveLength(2)
    act(() => root?.unmount())
    container?.remove()
    const page = render(source, { omitContentsList: true })
    expect(page.textContent).not.toContain('Contents')
    expect(page.querySelectorAll('ul')).toHaveLength(1)
    expect(page.querySelector('ul')?.textContent).toBe('a real list')
    expect(page.querySelector('h2#one')).not.toBeNull()
  })

  it('copies a code block with its button, and says so', async () => {
    const writeText = mockClipboard()
    vi.useFakeTimers()
    const page = render('```python\nprint("hi")\n```\n\n```text\nhttps://example.org\n```')
    const blocks = page.querySelectorAll('.markdown__code')
    expect(blocks).toHaveLength(2)
    expect(blocks[0]!.querySelector('.markdown__code-language')?.textContent).toBe('Python')
    expect(blocks[1]!.querySelector('.markdown__code-language')).toBeNull()
    const button = blocks[0]!.querySelector<HTMLButtonElement>('button.markdown__copy')!
    expect(button.type).toBe('button')
    expect(button.textContent).toBe('Copy code')
    await click(button)
    expect(writeText).toHaveBeenCalledWith('print("hi")')
    expect(button.textContent).toBe('Copied')
    expect(blocks[0]!.querySelector('[role="status"]')?.textContent).toBe('Code copied to the clipboard')
    await act(async () => {
      vi.advanceTimersByTime(2100)
    })
    expect(button.textContent).toBe('Copy code')
    expect(blocks[0]!.querySelector('[role="status"]')?.textContent).toBe('')
  })

  it('reports a copy the browser refused', async () => {
    mockClipboard(async () => {
      throw new Error('denied')
    })
    // The fallback (a selected text area) fails too.
    const execCommand = vi.fn(() => false)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    const page = render('```\nx\n```')
    const button = page.querySelector<HTMLButtonElement>('button.markdown__copy')!
    await click(button)
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(button.textContent).toBe('Copy failed')
    expect(document.querySelector('textarea')).toBeNull()
    Reflect.deleteProperty(document, 'execCommand')
  })

  it('copies a section\'s address from its heading anchor, and still follows the link', async () => {
    const writeText = mockClipboard()
    const page = render('## Quick start\n\nText.')
    const anchor = page.querySelector<HTMLAnchorElement>('h2 a.markdown__anchor')!
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    await act(async () => {
      anchor.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
    expect(writeText).toHaveBeenCalledWith(new URL('#quick-start', window.location.href).href)
    expect(anchor.querySelector('.markdown__anchor-tip')?.textContent).toBe('Link copied')
    expect(page.querySelector('h2 [role="status"]')?.textContent).toBe('Link to this section copied')
  })

  it('resolves every link between and inside the two documents to a heading', () => {
    const anchors = (source: string) => {
      const ids = new Set<string>()
      const slugs = new Map<string, number>()
      const walk = (blocks: ReturnType<typeof parseMarkdown>) => {
        for (const block of blocks) {
          if (block.kind === 'heading') {
            const base = headingSlug(block.text)
            const seen = slugs.get(base) ?? 0
            slugs.set(base, seen + 1)
            ids.add(seen === 0 ? base : `${base}-${seen}`)
          } else if (block.kind === 'list') {
            for (const item of block.items) walk(item.children)
          } else if (block.kind === 'quote') {
            walk(block.blocks)
          }
        }
      }
      walk(parseMarkdown(source))
      return ids
    }
    const documents = { 'RESEARCHER-GUIDE.md': guide, 'CODEBOOK.md': codebook } as const
    const known = { 'RESEARCHER-GUIDE.md': anchors(guide), 'CODEBOOK.md': anchors(codebook) }
    for (const [name, source] of Object.entries(documents)) {
      for (const match of source.matchAll(/\]\(([^)\s]+)\)/g)) {
        const href = match[1]!
        if (/^https?:/.test(href) || href.startsWith('/')) continue
        const [file, hash] = href.startsWith('#') ? [name, href.slice(1)] : href.split('#', 2)
        expect(Object.keys(documents), `${name}: ${href}`).toContain(file)
        if (hash) expect(known[file as keyof typeof known].has(hash), `${name}: ${href}`).toBe(true)
      }
    }
  })
})
