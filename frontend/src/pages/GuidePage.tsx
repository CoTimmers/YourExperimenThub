import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
// The repository's documentation, bundled at build time into this page's
// chunk (frontend/Dockerfile copies docs/ beside the project; vite.config.ts
// allows it in development). One source for GitHub and for the running app.
import codebookSource from '../../../docs/CODEBOOK.md?raw'
import guideSource from '../../../docs/RESEARCHER-GUIDE.md?raw'
import { filterOutline, markdownOutline, renderMarkdown } from '../lib/markdown.tsx'
import { prefersReducedMotion } from '../lib/motion.ts'

export type GuideDocument = 'guide' | 'codebook'

const DOCUMENTS: Readonly<Record<GuideDocument, { source: string; title: string; path: string; summary: string }>> = {
  guide: { source: guideSource, title: 'Researcher guide', path: '/guide', summary: 'Build, run and share a study' },
  codebook: { source: codebookSource, title: 'Export codebook', path: '/guide/codebook', summary: 'Every exported table and column' },
}

/** The documents' links to each other (relative in the repository) and the pages that show them here. */
const DOCUMENT_LINKS = { 'RESEARCHER-GUIDE.md': '/guide', 'CODEBOOK.md': '/guide/codebook' } as const

/** Below this width the contents collapse into a bar under the navbar (keep in sync with GUIDE_CSS). */
const COMPACT_QUERY = '(max-width: 960px)'

const GUIDE_CSS = `
.guide-page {
  --guide-ink: #1f1f1f;
  --guide-paper: #ffffff;
  --guide-rule: #dcdcdc;
  --guide-mark: #e0002d;
  --guide-code-bg: #1f2023;
  --guide-code-text: #ecedee;
  display: grid;
  grid-template-columns: 252px minmax(0, 1fr);
  column-gap: 56px;
  width: min(1240px, 100%);
  margin: 8px auto 32px;
}
.guide-side { position: sticky; top: calc(var(--navbar-h) + 12px); align-self: start; max-height: calc(100vh - var(--navbar-h) - 24px); display: flex; flex-direction: column; gap: 18px; padding-top: 16px; }

/* Which document: two entries, the current one raised. */
.guide-switch { display: grid; gap: 2px; padding: 3px; border-radius: 12px; background: var(--chip); }
.guide-switch a { display: grid; gap: 2px; padding: 8px 12px; border-radius: 9px; color: var(--text-2); font-size: 14px; font-weight: 600; line-height: 1.25; }
.guide-switch a small { font-size: 12px; font-weight: 400; color: var(--text-2); }
.guide-switch a:hover { color: var(--text); background: rgba(255, 255, 255, .55); }
.guide-switch a[aria-current="page"] { background: var(--guide-paper); color: var(--guide-ink); box-shadow: 0 1px 2px rgba(0, 0, 0, .12); }

/* The table of contents. */
.guide-toc { display: flex; flex-direction: column; min-height: 0; }
.guide-toc__toggle { display: none; }
.guide-toc__panel { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
.guide-toc__filter { position: relative; }
.guide-toc__filter svg { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--text-2); pointer-events: none; }
.guide-toc__filter input { width: 100%; height: 36px; padding: 0 10px 0 32px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-input); font-size: 13px; }
.guide-toc__filter input::placeholder { color: #757575; }
.guide-toc__list { list-style: none; margin: 0; padding: 0 4px 12px 0; overflow-y: auto; overscroll-behavior: contain; min-height: 0; font-size: 13.5px; line-height: 1.35; }
.guide-toc__list ol { list-style: none; margin: 2px 0 6px; padding: 0; }
.guide-toc__list a { position: relative; display: block; padding: 5px 10px 5px 14px; border-radius: 0 8px 8px 0; color: var(--text-2); }
.guide-toc__list a::before { content: ""; position: absolute; left: 0; top: 4px; bottom: 4px; width: 2px; border-radius: 2px; background: var(--guide-rule); }
.guide-toc__list ol a { padding-left: 26px; font-size: 13px; }
.guide-toc__list a:hover { color: var(--text); background: rgba(0, 0, 0, .04); }
.guide-toc__list a[data-within] { color: var(--guide-ink); }
.guide-toc__list a[aria-current="location"] { color: var(--guide-ink); font-weight: 600; background: var(--guide-paper); }
.guide-toc__list a[aria-current="location"]::before { background: var(--guide-mark); width: 3px; }
.guide-toc__empty { padding: 6px 2px; color: var(--text-2); font-size: 13px; }

/* The document. */
.markdown { min-width: 0; padding: 16px 0 24px; color: var(--guide-ink); font-size: 16px; line-height: 1.65; }
.markdown > p, .markdown > ul, .markdown > ol, .markdown > blockquote, .markdown > h2, .markdown > h3, .markdown > h4 { max-width: 70ch; }
.markdown h1 { font-size: 38px; line-height: 1.12; font-weight: 700; letter-spacing: -0.015em; max-width: 20ch; }
.markdown h1 + p { margin-top: 18px; max-width: 60ch; font-size: 18px; line-height: 1.6; color: #3d3d3d; }
.markdown h2 { margin-top: 64px; font-size: 26px; line-height: 1.25; font-weight: 700; letter-spacing: -0.01em; }
.markdown h2::before { content: ""; display: block; width: 40px; height: 3px; margin-bottom: 18px; border-radius: 2px; background: var(--guide-ink); }
.markdown h3 { margin-top: 40px; font-size: 19px; line-height: 1.3; font-weight: 700; }
.markdown h4 { margin-top: 28px; font-size: 16px; line-height: 1.35; font-weight: 700; }
.markdown h2 + *, .markdown h3 + *, .markdown h4 + * { margin-top: 12px; }
.markdown h1, .markdown h2, .markdown h3, .markdown h4 { scroll-margin-top: calc(var(--navbar-h) + 20px); }
.markdown p, .markdown ul, .markdown ol, .markdown blockquote { margin-top: 16px; }
.markdown ul, .markdown ol { padding-left: 24px; display: grid; gap: 8px; }
.markdown li { min-width: 0; }
.markdown li::marker { color: var(--text-2); }
.markdown li > ul, .markdown li > ol, .markdown li > p { margin-top: 8px; }
.markdown strong { font-weight: 700; }
.markdown a { color: var(--link); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 3px; text-decoration-color: rgba(6, 95, 212, .35); }
.markdown a:hover { text-decoration-color: currentColor; }
.markdown code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace; font-size: .86em; padding: .12em .38em; border-radius: 5px; background: rgba(0, 0, 0, .075); color: #1f1f1f; overflow-wrap: anywhere; }
.markdown a code { color: inherit; }
.markdown hr { margin: 32px 0; border: 0; border-top: 1px solid var(--guide-rule); }

/* Code blocks: dark, with the language and a copy button. */
.markdown__code { margin-top: 18px; border-radius: 12px; background: var(--guide-code-bg); color: var(--guide-code-text); overflow: hidden; }
li > .markdown__code { margin-top: 10px; }
.markdown__code-bar { display: flex; align-items: center; gap: 8px; min-height: 38px; padding: 4px 6px 4px 16px; border-bottom: 1px solid rgba(255, 255, 255, .08); }
.markdown__code-language { color: #b8bbbf; font-size: 12px; font-weight: 600; }
.markdown__copy { margin-left: auto; display: inline-flex; align-items: center; height: 28px; padding: 0 12px; border-radius: 8px; color: #ecedee; font-size: 12.5px; font-weight: 600; }
.markdown__copy:hover { background: rgba(255, 255, 255, .1); }
.markdown__copy[data-state="copied"] { color: #8fe0b0; }
.markdown__copy[data-state="failed"] { color: #ffb4ab; }
.markdown__copy:focus-visible { outline-color: #8ab4f8; outline-offset: -2px; }
.markdown pre { margin: 0; padding: 14px 16px 16px; overflow-x: auto; font-size: 13.5px; line-height: 1.6; }
.markdown pre code { padding: 0; border-radius: 0; background: none; color: inherit; font-size: inherit; overflow-wrap: normal; white-space: pre; }
.markdown pre:focus-visible { outline-color: #8ab4f8; outline-offset: -2px; }

/* Tables: a framed, scrollable sheet. */
.markdown__table { margin-top: 18px; border: 1px solid var(--guide-rule); border-radius: 12px; background: var(--guide-paper); overflow-x: auto; }
.markdown__table[data-overflow] { box-shadow: inset -14px 0 12px -12px rgba(0, 0, 0, .18); }
.markdown__table:focus-visible { outline-offset: 2px; }
.markdown table { border-collapse: collapse; width: 100%; font-size: 14px; line-height: 1.5; }
.markdown th, .markdown td { padding: 9px 14px; vertical-align: top; text-align: left; border-bottom: 1px solid #ececec; }
.markdown th { background: #f5f5f5; font-size: 12.5px; font-weight: 700; color: #3d3d3d; border-bottom-color: var(--guide-rule); white-space: nowrap; }
.markdown tbody tr:last-child td { border-bottom: 0; }
.markdown tbody tr:hover td { background: #fafafa; }
.markdown td { min-width: 7.5em; }
.markdown td:first-child { min-width: 0; }
.markdown td:first-child code { white-space: nowrap; overflow-wrap: normal; }
.markdown td code { font-size: .84em; }

/* Notes and callouts (block quotes). */
.markdown blockquote { margin-left: 0; margin-right: 0; padding: 14px 18px; border-left: 4px solid var(--guide-ink); border-radius: 0 12px 12px 0; background: var(--guide-paper); }
.markdown blockquote > :first-child { margin-top: 0; }

/* Heading anchors: the link icon on hover or focus; a click copies the address. */
.markdown h2, .markdown h3, .markdown h4 { position: relative; }
.markdown__anchor { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; margin-left: 6px; vertical-align: middle; border-radius: 8px; color: var(--text-2) !important; text-decoration: none !important; opacity: 0; transition: opacity .12s ease; }
.markdown h2:hover .markdown__anchor, .markdown h3:hover .markdown__anchor, .markdown h4:hover .markdown__anchor, .markdown__anchor:focus-visible, .markdown__anchor[data-state="copied"], .markdown__anchor[data-state="failed"] { opacity: 1; }
.markdown__anchor:hover { background: rgba(0, 0, 0, .06); color: var(--guide-ink) !important; }
.markdown__anchor-tip { position: absolute; left: calc(100% + 6px); top: 50%; transform: translateY(-50%); padding: 3px 8px; border-radius: 6px; background: var(--guide-ink); color: #fff; font-size: 12px; font-weight: 600; letter-spacing: 0; white-space: nowrap; }
@media (hover: none) { .markdown__anchor { opacity: .55; } }

/* Back to the top. */
.guide-top { position: fixed; right: 24px; bottom: 24px; z-index: 30; display: inline-flex; align-items: center; gap: 6px; height: 40px; padding: 0 16px 0 12px; border-radius: 20px; background: var(--guide-ink); color: #fff; font-size: 13px; font-weight: 600; box-shadow: 0 6px 18px rgba(0, 0, 0, .18); transition: opacity .15s ease, transform .15s ease; }
.guide-top:hover { background: #3a3a3a; }
.guide-top[data-hidden] { opacity: 0; transform: translateY(8px); pointer-events: none; visibility: hidden; }

@media (max-width: 960px) {
  .guide-page { grid-template-columns: minmax(0, 1fr); margin-top: 0; }
  .guide-side { display: contents; }
  .guide-switch { margin-top: 4px; grid-template-columns: 1fr 1fr; }
  .guide-toc { position: sticky; top: var(--navbar-h); z-index: 40; margin: 12px -12px 0; padding: 6px 12px; background: var(--bg); }
  .guide-toc__toggle { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; padding: 0 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--guide-paper); text-align: left; font-size: 14px; }
  .guide-toc__toggle b { font-weight: 700; flex-shrink: 0; }
  .guide-toc__toggle span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
  .guide-toc__toggle svg { margin-left: auto; flex-shrink: 0; transition: transform .15s ease; }
  .guide-toc[data-open] .guide-toc__toggle svg { transform: rotate(180deg); }
  .guide-toc__panel { position: absolute; left: 12px; right: 12px; top: calc(100% - 2px); max-height: min(70vh, 560px); padding: 12px; border: 1px solid var(--border); border-radius: 12px; background: var(--guide-paper); box-shadow: 0 16px 40px rgba(0, 0, 0, .18); }
  .guide-toc:not([data-open]) .guide-toc__panel { display: none; }
  .guide-toc__list a { padding-top: 9px; padding-bottom: 9px; }
  .guide-toc__list a[aria-current="location"] { background: #f1f1f1; }
  .markdown { padding-top: 20px; }
  .markdown h1 { font-size: 30px; }
  .markdown h2 { margin-top: 52px; font-size: 23px; }
  .markdown h1, .markdown h2, .markdown h3, .markdown h4 { scroll-margin-top: calc(var(--navbar-h) + 76px); }
  .guide-top { right: 16px; bottom: 16px; }
}
@media (max-width: 560px) {
  .markdown { font-size: 15.5px; }
  .markdown h1 + p { font-size: 16.5px; }
  .markdown pre { font-size: 12.5px; }
  .markdown table { width: max-content; min-width: 100%; font-size: 13.5px; }
  .markdown th, .markdown td { padding: 8px 11px; }
  .markdown td { max-width: 17em; }
  .guide-top span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .guide-top { width: 44px; height: 44px; padding: 0; justify-content: center; }
}
@media (prefers-reduced-motion: reduce) {
  .guide-top, .markdown__anchor, .guide-toc__toggle svg { transition: none; }
}
`

function SearchIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.2-4.2" strokeLinecap="round" />
    </svg>
  )
}

/**
 * The researcher guide (`/guide`) and the export codebook (`/guide/codebook`),
 * English only, rendered from docs/RESEARCHER-GUIDE.md and docs/CODEBOOK.md
 * — the repository may be private, so a deployed instance carries its own
 * documentation. Open to every visitor; linked from the builder, the
 * dashboard and the export panel.
 *
 * Beside the document: a switch between the two documents and a table of
 * contents (h2/h3) with a filter, which follows the reading position. On a
 * narrow screen the contents fold into a bar under the navbar.
 */
export default function GuidePage({ document: name }: { document: GuideDocument }) {
  const location = useLocation()
  const current = DOCUMENTS[name]
  const content = useMemo(
    () => renderMarkdown(current.source, { documentLinks: DOCUMENT_LINKS, omitContentsList: true }),
    [current],
  )
  const outline = useMemo(() => markdownOutline(current.source), [current])
  const [filter, setFilter] = useState('')
  const visibleOutline = useMemo(() => filterOutline(outline, filter), [outline, filter])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [tocOpen, setTocOpen] = useState(false)
  const [showTop, setShowTop] = useState(false)
  const articleRef = useRef<HTMLElement | null>(null)
  const tocRef = useRef<HTMLElement | null>(null)
  const listRef = useRef<HTMLOListElement | null>(null)
  const toggleRef = useRef<HTMLButtonElement | null>(null)
  const panelId = useId()
  const filterId = useId()

  // Another document: a fresh filter and a closed contents panel.
  useEffect(() => {
    setFilter('')
    setTocOpen(false)
  }, [name])

  // Opened at an anchor (`/guide/codebook#users`), or an in-page link followed: show that section.
  useLayoutEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1))
    if (id) window.document.getElementById(id)?.scrollIntoView()
    else window.scrollTo(0, 0)
  }, [location.hash, name])

  // The section being read: the last h2/h3 above the reading line (the last one at the bottom of the page).
  useEffect(() => {
    const ids = outline.flatMap((section) => [section.id, ...section.children.map((child) => child.id)])
    const headings = ids
      .map((id) => window.document.getElementById(id))
      .filter((heading): heading is HTMLElement => heading !== null)
    let frame = 0
    const update = () => {
      frame = 0
      const compact = window.matchMedia?.(COMPACT_QUERY).matches ?? false
      const line = compact ? 140 : 110
      const atBottom = window.innerHeight + window.scrollY >= window.document.documentElement.scrollHeight - 4
      let currentId: string | null = null
      if (atBottom && headings.length > 0 && window.scrollY > 0) {
        currentId = headings[headings.length - 1]!.id
      } else {
        for (const heading of headings) {
          if (heading.getBoundingClientRect().top <= line) currentId = heading.id
          else break
        }
      }
      setActiveId(currentId)
      setShowTop(window.scrollY > window.innerHeight * 1.2)
    }
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    return () => {
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [outline])

  // Keep the current entry visible in a scrolling contents list (without moving the page).
  useEffect(() => {
    const list = listRef.current
    if (!list || !activeId) return
    const link = Array.from(list.querySelectorAll<HTMLAnchorElement>('a')).find((anchor) => anchor.hash === `#${activeId}`)
    if (!link) return
    const top = link.offsetTop - list.offsetTop
    if (top < list.scrollTop + 8 || top + link.offsetHeight > list.scrollTop + list.clientHeight - 8) {
      list.scrollTop = Math.max(0, top - list.clientHeight / 3)
    }
  }, [activeId, visibleOutline])

  // Wide tables scroll sideways: say so (an edge shadow) and let the keyboard reach them.
  useEffect(() => {
    const article = articleRef.current
    if (!article) return
    const mark = () => {
      for (const wrapper of article.querySelectorAll<HTMLElement>('.markdown__table')) {
        const overflowing = wrapper.scrollWidth > wrapper.clientWidth + 1
        wrapper.toggleAttribute('data-overflow', overflowing)
        if (overflowing) {
          wrapper.tabIndex = 0
          wrapper.setAttribute('role', 'region')
          wrapper.setAttribute('aria-label', 'Table, scrolls sideways')
        } else {
          wrapper.removeAttribute('tabindex')
          wrapper.removeAttribute('role')
          wrapper.removeAttribute('aria-label')
        }
      }
    }
    mark()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(mark) : null
    observer?.observe(article)
    return () => observer?.disconnect()
  }, [content])

  // The folded contents close on Escape (focus back on the bar) and on a click outside.
  useEffect(() => {
    if (!tocOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setTocOpen(false)
      toggleRef.current?.focus()
    }
    const onPointerDown = (event: PointerEvent) => {
      if (tocRef.current && !tocRef.current.contains(event.target as Node)) setTocOpen(false)
    }
    window.document.addEventListener('keydown', onKeyDown)
    window.document.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.document.removeEventListener('keydown', onKeyDown)
      window.document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [tocOpen])

  const activeSection = outline.find((section) => section.id === activeId
    || section.children.some((child) => child.id === activeId))
  const activeTitle = activeSection
    ? activeSection.children.find((child) => child.id === activeId)?.title ?? activeSection.title
    : null

  function backToTop() {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    // Keyboard and screen-reader users continue from the title.
    const title = articleRef.current?.querySelector<HTMLElement>('h1')
    if (title) {
      title.tabIndex = -1
      title.focus({ preventScroll: true })
    }
  }

  return (
    <div className="guide-page">
      <style>{GUIDE_CSS}</style>
      <div className="guide-side">
        <nav className="guide-switch" aria-label="Documentation">
          {(Object.keys(DOCUMENTS) as GuideDocument[]).map((key) => (
            <Link key={key} to={DOCUMENTS[key].path} aria-current={key === name ? 'page' : undefined}>
              {DOCUMENTS[key].title}
              <small>{DOCUMENTS[key].summary}</small>
            </Link>
          ))}
        </nav>
        <nav
          ref={tocRef}
          className="guide-toc"
          aria-label={`${current.title}: contents`}
          data-open={tocOpen || undefined}
        >
          <button
            ref={toggleRef}
            type="button"
            className="guide-toc__toggle"
            aria-expanded={tocOpen}
            aria-controls={panelId}
            onClick={() => setTocOpen((open) => !open)}
          >
            <b>Contents</b>
            {activeTitle && <span>{activeTitle}</span>}
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div id={panelId} className="guide-toc__panel">
            <div className="guide-toc__filter">
              <label htmlFor={filterId} className="visually-hidden">Filter the sections</label>
              <SearchIcon />
              <input
                id={filterId}
                type="search"
                placeholder="Filter sections"
                autoComplete="off"
                spellCheck={false}
                value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && filter) {
                    event.stopPropagation()
                    event.nativeEvent.stopImmediatePropagation()
                    setFilter('')
                  }
                }}
              />
            </div>
            {visibleOutline.length === 0 ? (
              <p className="guide-toc__empty" role="status">No section title matches “{filter.trim()}”.</p>
            ) : (
              <ol ref={listRef} className="guide-toc__list">
                {visibleOutline.map((section) => {
                  const within = section.children.some((child) => child.id === activeId)
                  return (
                    <li key={section.id}>
                      <a
                        href={`#${section.id}`}
                        aria-current={section.id === activeId ? 'location' : undefined}
                        data-within={within || undefined}
                        onClick={() => setTocOpen(false)}
                      >
                        {section.title}
                      </a>
                      {section.children.length > 0 && (
                        <ol>
                          {section.children.map((child) => (
                            <li key={child.id}>
                              <a
                                href={`#${child.id}`}
                                aria-current={child.id === activeId ? 'location' : undefined}
                                onClick={() => setTocOpen(false)}
                              >
                                {child.title}
                              </a>
                            </li>
                          ))}
                        </ol>
                      )}
                    </li>
                  )
                })}
              </ol>
            )}
          </div>
        </nav>
      </div>
      <article ref={articleRef} className="markdown">{content}</article>
      <button
        type="button"
        className="guide-top"
        onClick={backToTop}
        data-hidden={showTop ? undefined : ''}
        aria-hidden={showTop ? undefined : true}
        tabIndex={showTop ? undefined : -1}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
          <path d="M12 19V5M6 11l6-6 6 6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span>Back to top</span>
      </button>
    </div>
  )
}
