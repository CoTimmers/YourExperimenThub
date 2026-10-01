// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import codebook from '../../../docs/CODEBOOK.md?raw'
import guide from '../../../docs/RESEARCHER-GUIDE.md?raw'
import { headingSlug, markdownSections, parseMarkdown, renderMarkdown, safeLink } from './markdown'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const DOCUMENT_LINKS = { 'RESEARCHER-GUIDE.md': '/guide', 'CODEBOOK.md': '/guide/codebook' }

let root: Root | null = null
let container: HTMLDivElement | null = null

function render(source: string): HTMLDivElement {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(<MemoryRouter>{renderMarkdown(source, { documentLinks: DOCUMENT_LINKS })}</MemoryRouter>))
  return container
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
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
    expect(markdownSections('## A\n\n## A\n')).toEqual([{ id: 'a', title: 'A' }, { id: 'a-1', title: 'A' }])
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
