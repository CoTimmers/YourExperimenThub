import { useLayoutEffect, useMemo } from 'react'
import { Link, useLocation } from 'react-router-dom'
// The repository's documentation, bundled at build time into this page's
// chunk (frontend/Dockerfile copies docs/ beside the project; vite.config.ts
// allows it in development). One source for GitHub and for the running app.
import codebookSource from '../../../docs/CODEBOOK.md?raw'
import guideSource from '../../../docs/RESEARCHER-GUIDE.md?raw'
import { markdownSections, renderMarkdown } from '../lib/markdown.tsx'

export type GuideDocument = 'guide' | 'codebook'

const DOCUMENTS: Readonly<Record<GuideDocument, { source: string; title: string; path: string }>> = {
  guide: { source: guideSource, title: 'Researcher guide', path: '/guide' },
  codebook: { source: codebookSource, title: 'Export codebook', path: '/guide/codebook' },
}

/** The documents' links to each other (relative in the repository) and the pages that show them here. */
const DOCUMENT_LINKS = { 'RESEARCHER-GUIDE.md': '/guide', 'CODEBOOK.md': '/guide/codebook' } as const

const GUIDE_CSS = `
.guide-page { display: grid; grid-template-columns: minmax(0, 220px) minmax(0, 1fr); gap: 32px; width: min(1180px, 100%); margin: 24px auto 48px; }
.guide-page__nav { position: sticky; top: 72px; align-self: start; max-height: calc(100vh - 96px); overflow-y: auto; font-size: 13px; }
.guide-page__nav ol { list-style: none; padding: 0; margin: 10px 0 0; display: grid; gap: 6px; }
.guide-page__nav a { color: var(--text-2); }
.guide-page__nav a:hover, .guide-page__nav a:focus-visible { color: var(--text); }
.guide-page__switch { display: flex; gap: 8px; flex-wrap: wrap; }
.guide-page__switch a[aria-current="page"] { font-weight: 650; color: var(--text); }
.markdown { min-width: 0; line-height: 1.6; }
.markdown h1 { font-size: 28px; font-weight: 650; line-height: 1.2; }
.markdown h2 { margin-top: 36px; padding-top: 8px; font-size: 21px; font-weight: 650; border-top: 1px solid var(--border); }
.markdown h3 { margin-top: 24px; font-size: 17px; font-weight: 600; }
.markdown h4 { margin-top: 18px; font-size: 15px; font-weight: 600; }
.markdown h1, .markdown h2, .markdown h3, .markdown h4 { scroll-margin-top: 72px; }
.markdown p, .markdown ul, .markdown ol, .markdown pre, .markdown blockquote, .markdown__table { margin-top: 10px; }
.markdown ul, .markdown ol { padding-left: 22px; display: grid; gap: 4px; }
.markdown li > ul, .markdown li > ol, .markdown li > p, .markdown li > pre { margin-top: 4px; }
.markdown a { color: var(--link); }
.markdown code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .9em; padding: 1px 4px; border-radius: 4px; background: var(--bg-raised); border: 1px solid var(--border); overflow-wrap: anywhere; }
.markdown pre { padding: 12px 14px; border-radius: 8px; background: var(--bg-raised); border: 1px solid var(--border); overflow-x: auto; }
.markdown pre code { padding: 0; border: 0; background: none; overflow-wrap: normal; white-space: pre; }
.markdown blockquote { padding: 8px 14px; border-left: 3px solid var(--accent); background: var(--bg-raised); border-radius: 0 8px 8px 0; color: var(--text-2); }
.markdown blockquote > :first-child { margin-top: 0; }
.markdown__table { overflow-x: auto; }
.markdown table { border-collapse: collapse; font-size: 13px; min-width: 100%; }
.markdown th, .markdown td { border: 1px solid var(--border); padding: 6px 8px; vertical-align: top; text-align: left; }
.markdown th { background: var(--bg-raised); font-weight: 600; }
.markdown td:first-child code { white-space: nowrap; overflow-wrap: normal; }
.markdown hr { margin: 24px 0; border: 0; border-top: 1px solid var(--border); }
.markdown__anchor { margin-left: 8px; color: var(--text-2) !important; text-decoration: none; opacity: 0; font-weight: 400; }
.markdown h2:hover .markdown__anchor, .markdown h3:hover .markdown__anchor, .markdown__anchor:focus-visible { opacity: 1; }
@media (max-width: 900px) {
  .guide-page { grid-template-columns: minmax(0, 1fr); }
  .guide-page__nav { position: static; max-height: none; }
}
`

/**
 * The researcher guide (`/guide`) and the export codebook (`/guide/codebook`),
 * English only, rendered from docs/RESEARCHER-GUIDE.md and docs/CODEBOOK.md
 * — the repository may be private, so a deployed instance carries its own
 * documentation. Open to every visitor; linked from the builder, the
 * dashboard and the export panel.
 */
export default function GuidePage({ document: name }: { document: GuideDocument }) {
  const location = useLocation()
  const current = DOCUMENTS[name]
  const content = useMemo(() => renderMarkdown(current.source, { documentLinks: DOCUMENT_LINKS }), [current])
  const sections = useMemo(() => markdownSections(current.source), [current])

  // Opened at an anchor (`/guide/codebook#users`), or an in-page link followed: show that section.
  useLayoutEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1))
    if (id) window.document.getElementById(id)?.scrollIntoView()
    else window.scrollTo(0, 0)
  }, [location.hash, name])

  return (
    <div className="guide-page">
      <style>{GUIDE_CSS}</style>
      <nav className="guide-page__nav" aria-label={`${current.title}: contents`}>
        <div className="guide-page__switch">
          {(Object.keys(DOCUMENTS) as GuideDocument[]).map((key) => (
            <Link key={key} to={DOCUMENTS[key].path} aria-current={key === name ? 'page' : undefined}>
              {DOCUMENTS[key].title}
            </Link>
          ))}
        </div>
        <ol>
          {sections.map((section) => (
            <li key={section.id}><a href={`#${section.id}`}>{section.title}</a></li>
          ))}
        </ol>
      </nav>
      <article className="markdown">{content}</article>
    </div>
  )
}
