import { Fragment } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { CodeBlock, HeadingAnchor } from '../components/MarkdownBlocks.tsx'

/*
 * A small Markdown renderer for the documentation the app shows (`/guide`,
 * `/guide/codebook`: docs/*.md, our own files). It covers the subset those
 * files use — headings (with GitHub-style anchors), paragraphs, nested lists,
 * tables, block quotes, fenced and inline code, links, bold and italic — and
 * builds React elements, never HTML strings: raw HTML in the text is shown as
 * text, so nothing in a document can inject markup or script.
 *
 * Links are kept only when they are safe and resolvable here: `http(s)://`
 * (opened in a new tab), `#anchor`, an absolute path of the app (`/terms`),
 * and the documents' links to each other (`CODEBOOK.md#users`, mapped by
 * `options.documentLinks`). Any other target — `javascript:`, `data:`,
 * protocol-relative or repository-relative paths — renders as plain text.
 *
 * Reading aids: every heading below the title has an anchor link that also
 * copies the section's address, and every code block a copy button.
 * `markdownOutline` lists the h2/h3 headings with the same anchors (a table
 * of contents).
 */

export interface MarkdownOptions {
  /** Relative document links (`CODEBOOK.md`) and the app paths they open (`/guide/codebook`). */
  documentLinks?: Readonly<Record<string, string>>
  /**
   * Leave out the document's own contents list — a `**Contents**` paragraph
   * and the list right after it — where the page shows a table of contents.
   */
  omitContentsList?: boolean
}

type Inline = ReactNode

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'code'; text: string; language: string }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'table'; header: string[]; align: Array<'left' | 'center' | 'right' | null>; rows: string[][] }
  | { kind: 'rule' }

interface ListItem {
  text: string
  children: Block[]
}

/** GitHub's heading anchor: lower case, punctuation dropped (but `-` and `_`), spaces to `-`. */
export function headingSlug(text: string): string {
  return plainText(text)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

/** The visible text of an inline Markdown string (code ticks, emphasis and link targets removed). */
function plainText(text: string): string {
  return text
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\\([\\`*_[\]()#|>-])/g, '$1')
}

const FENCE = /^(\s*)(```+|~~~+)\s*([\w+-]*)\s*$/
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/

function indentOf(line: string): number {
  const match = /^[ \t]*/.exec(line)!
  return match[0].replace(/\t/g, '    ').length
}

/** The cells of a table row: split on unescaped `|`, outer pipes dropped. */
function tableCells(line: string): string[] {
  let text = line.trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1)
  const cells: string[] = []
  let current = ''
  let inCode = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!
    if (char === '\\' && text[index + 1] === '|') {
      current += '|'
      index += 1
    } else if (char === '`') {
      inCode = !inCode
      current += char
    } else if (char === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  cells.push(current.trim())
  return cells
}

function tableAlign(separator: string): Array<'left' | 'center' | 'right' | null> {
  return tableCells(separator).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    return left && right ? 'center' : right ? 'right' : left ? 'left' : null
  })
}

function startsBlock(line: string, next: string | undefined): boolean {
  return FENCE.test(line) || HEADING.test(line) || LIST_ITEM.test(line) || /^\s*>/.test(line)
    || RULE.test(line) || (line.trim().startsWith('|') && next !== undefined && TABLE_SEPARATOR.test(next))
}

/** Parses Markdown text into blocks. */
export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  return parseLines(lines)
}

function parseLines(lines: string[]): Block[] {
  const blocks: Block[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    if (!line.trim()) {
      index += 1
      continue
    }
    const fence = FENCE.exec(line)
    if (fence) {
      const marker = fence[2]!
      const body: string[] = []
      index += 1
      while (index < lines.length && !lines[index]!.trim().startsWith(marker)) {
        body.push(lines[index]!.slice(Math.min(indentOf(lines[index]!), fence[1]!.length)))
        index += 1
      }
      index += 1 // the closing fence (or the end)
      blocks.push({ kind: 'code', text: body.join('\n'), language: fence[3] ?? '' })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]! })
      index += 1
      continue
    }
    if (RULE.test(line) && !LIST_ITEM.test(line)) {
      blocks.push({ kind: 'rule' })
      index += 1
      continue
    }
    if (line.trim().startsWith('|') && index + 1 < lines.length && TABLE_SEPARATOR.test(lines[index + 1]!)) {
      const header = tableCells(line)
      const align = tableAlign(lines[index + 1]!)
      const rows: string[][] = []
      index += 2
      while (index < lines.length && lines[index]!.trim().startsWith('|')) {
        rows.push(tableCells(lines[index]!))
        index += 1
      }
      blocks.push({ kind: 'table', header, align, rows })
      continue
    }
    if (/^\s*>/.test(line)) {
      const quoted: string[] = []
      while (index < lines.length && /^\s*>/.test(lines[index]!)) {
        quoted.push(lines[index]!.replace(/^\s*>\s?/, ''))
        index += 1
      }
      blocks.push({ kind: 'quote', blocks: parseLines(quoted) })
      continue
    }
    const item = LIST_ITEM.exec(line)
    if (item) {
      const consumed = parseList(lines, index)
      blocks.push(consumed.block)
      index = consumed.next
      continue
    }
    const paragraph: string[] = [line.trim()]
    index += 1
    while (index < lines.length && lines[index]!.trim() && !startsBlock(lines[index]!, lines[index + 1])) {
      paragraph.push(lines[index]!.trim())
      index += 1
    }
    blocks.push({ kind: 'paragraph', text: paragraph.join(' ') })
  }
  return blocks
}

/** A list starting at `start`: items at its indentation, deeper lines belong to the item above. */
function parseList(lines: string[], start: number): { block: Block; next: number } {
  const first = LIST_ITEM.exec(lines[start]!)!
  const baseIndent = indentOf(lines[start]!)
  const ordered = /\d/.test(first[2]!)
  const items: ListItem[] = []
  let index = start
  while (index < lines.length) {
    const line = lines[index]!
    const match = LIST_ITEM.exec(line)
    if (!match || indentOf(line) !== baseIndent || /\d/.test(match[2]!) !== ordered) break
    const text: string[] = [match[3]!]
    const nested: string[] = []
    index += 1
    while (index < lines.length) {
      const next = lines[index]!
      if (!next.trim()) {
        // A blank line ends the item unless deeper content follows.
        const following = lines[index + 1]
        if (following !== undefined && following.trim() && indentOf(following) > baseIndent) {
          nested.push('')
          index += 1
          continue
        }
        break
      }
      if (indentOf(next) <= baseIndent) break
      if (nested.length === 0 && !LIST_ITEM.test(next) && !FENCE.test(next)) {
        text.push(next.trim())
      } else {
        nested.push(next)
      }
      index += 1
    }
    const minIndent = Math.min(...nested.filter((entry) => entry.trim()).map(indentOf), Number.POSITIVE_INFINITY)
    const children = nested.length > 0
      ? parseLines(nested.map((entry) => entry.slice(Number.isFinite(minIndent) ? Math.min(minIndent, indentOf(entry)) : 0)))
      : []
    items.push({ text: text.join(' '), children })
    // Blank lines between items of the same list.
    while (index < lines.length && !lines[index]!.trim() && lines[index + 1] !== undefined
      && LIST_ITEM.test(lines[index + 1]!) && indentOf(lines[index + 1]!) === baseIndent) {
      index += 1
    }
  }
  return { block: { kind: 'list', ordered, start: ordered ? Number.parseInt(first[2]!, 10) : 1, items }, next: index }
}

/* ---------- links ---------- */

export type SafeLink =
  | { kind: 'external'; href: string }
  | { kind: 'anchor'; href: string }
  | { kind: 'app'; to: string }

/** Where a link may go, or null (rendered as text). */
export function safeLink(rawHref: string, options: MarkdownOptions = {}): SafeLink | null {
  const href = rawHref.trim()
  // Whitespace, control characters and backslashes (browsers read `\` as `/`) are never part of a link we keep.
  // eslint-disable-next-line no-control-regex
  if (!href || /[\s\u0000-\u001f\u007f\\]/.test(href)) return null
  if (/^https?:\/\/[^/]/i.test(href)) {
    try {
      const url = new URL(href)
      return url.protocol === 'http:' || url.protocol === 'https:' ? { kind: 'external', href: url.href } : null
    } catch {
      return null
    }
  }
  if (href.startsWith('#')) return href.length > 1 ? { kind: 'anchor', href } : null
  if (/^\/(?!\/)/.test(href)) return { kind: 'app', to: href }
  const [path = '', hash] = href.replace(/^\.\//, '').split('#', 2)
  const target = options.documentLinks?.[path]
  if (target) return { kind: 'app', to: hash ? `${target}#${hash}` : target }
  return null
}

/* ---------- inline ---------- */

const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\[([^\]]+)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)|\*\*([^*]+?)\*\*|\*([^*\s][^*]*?)\*|\\([\\`*_[\]()#|>!-])/g

function renderInline(text: string, options: MarkdownOptions, keyPrefix: string): Inline[] {
  const parts: Inline[] = []
  let last = 0
  let key = 0
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0
    if (at > last) parts.push(text.slice(last, at))
    const id = `${keyPrefix}-${key++}`
    if (match[1] !== undefined) {
      parts.push(<code key={id}>{match[2]!.replace(/^ (.*) $/s, '$1')}</code>)
    } else if (match[3] !== undefined) {
      const label = renderInline(match[3], options, id)
      const link = safeLink(match[4] ?? '', options)
      if (!link) parts.push(<Fragment key={id}>{label}</Fragment>)
      else if (link.kind === 'external') parts.push(<a key={id} href={link.href} target="_blank" rel="noopener noreferrer">{label}</a>)
      else if (link.kind === 'anchor') parts.push(<a key={id} href={link.href}>{label}</a>)
      else parts.push(<Link key={id} to={link.to}>{label}</Link>)
    } else if (match[5] !== undefined) {
      parts.push(<strong key={id}>{renderInline(match[5], options, id)}</strong>)
    } else if (match[6] !== undefined) {
      parts.push(<em key={id}>{renderInline(match[6], options, id)}</em>)
    } else if (match[7] !== undefined) {
      parts.push(match[7])
    }
    last = at + match[0].length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

/* ---------- blocks ---------- */

/** The heading ids of a document, in document order: GitHub's anchors, `-1`, `-2`… for repeated titles. */
function headingIdFor(text: string, slugs: Map<string, number>): string {
  const base = headingSlug(text) || 'section'
  const seen = slugs.get(base) ?? 0
  slugs.set(base, seen + 1)
  return seen === 0 ? base : `${base}-${seen}`
}

function renderBlocks(blocks: Block[], options: MarkdownOptions, slugs: Map<string, number>, keyPrefix: string): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`
    switch (block.kind) {
      case 'heading': {
        const id = headingIdFor(block.text, slugs)
        const Tag = `h${block.level}` as 'h1'
        return (
          <Tag key={key} id={id}>
            {renderInline(block.text, options, key)}
            {block.level > 1 && <HeadingAnchor id={id} title={plainText(block.text)} />}
          </Tag>
        )
      }
      case 'paragraph':
        return <p key={key}>{renderInline(block.text, options, key)}</p>
      case 'code':
        return <CodeBlock key={key} text={block.text} language={block.language} />
      case 'quote':
        return <blockquote key={key}>{renderBlocks(block.blocks, options, slugs, key)}</blockquote>
      case 'rule':
        return <hr key={key} />
      case 'list': {
        const items = block.items.map((item, itemIndex) => (
          <li key={`${key}-${itemIndex}`}>
            {renderInline(item.text, options, `${key}-${itemIndex}`)}
            {renderBlocks(item.children, options, slugs, `${key}-${itemIndex}`)}
          </li>
        ))
        return block.ordered
          ? <ol key={key} start={block.start === 1 ? undefined : block.start}>{items}</ol>
          : <ul key={key}>{items}</ul>
      }
      case 'table':
        return (
          <div key={key} className="markdown__table">
            <table>
              <thead>
                <tr>
                  {block.header.map((cell, cellIndex) => (
                    <th key={cellIndex} scope="col" style={block.align[cellIndex] ? { textAlign: block.align[cellIndex]! } : undefined}>
                      {renderInline(cell, options, `${key}-h${cellIndex}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {block.header.map((_, cellIndex) => (
                      <td key={cellIndex} style={block.align[cellIndex] ? { textAlign: block.align[cellIndex]! } : undefined}>
                        {renderInline(row[cellIndex] ?? '', options, `${key}-${rowIndex}-${cellIndex}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
    }
  })
}

/** The document's blocks without its own contents list (a `**Contents**` paragraph and the list after it). */
function withoutContentsList(blocks: Block[]): Block[] {
  const at = blocks.findIndex((block, index) =>
    block.kind === 'paragraph' && /^\*\*Contents\*\*:?$/.test(block.text.trim()) && blocks[index + 1]?.kind === 'list')
  return at < 0 ? blocks : [...blocks.slice(0, at), ...blocks.slice(at + 2)]
}

/** The document as React elements. */
export function renderMarkdown(source: string, options: MarkdownOptions = {}): ReactNode[] {
  const blocks = parseMarkdown(source)
  return renderBlocks(options.omitContentsList ? withoutContentsList(blocks) : blocks, options, new Map(), 'md')
}

/** Every heading anchor of a document (all levels), as `renderMarkdown` gives them: what `#anchor` links can reach. */
export function markdownAnchors(source: string): Set<string> {
  const slugs = new Map<string, number>()
  const anchors = new Set<string>()
  const walk = (blocks: Block[]) => {
    for (const block of blocks) {
      if (block.kind === 'heading') anchors.add(headingIdFor(block.text, slugs))
      else if (block.kind === 'quote') walk(block.blocks)
      else if (block.kind === 'list') for (const item of block.items) walk(item.children)
    }
  }
  walk(parseMarkdown(source))
  return anchors
}

/** A section of a document's table of contents: an h2 and its h3 subsections. */
export interface OutlineSection {
  id: string
  title: string
  children: Array<{ id: string; title: string }>
}

/**
 * The document's table of contents: its h2 headings with their h3
 * subsections, with the anchors `renderMarkdown` gives them.
 */
export function markdownOutline(source: string): OutlineSection[] {
  const slugs = new Map<string, number>()
  const outline: OutlineSection[] = []
  const walk = (blocks: Block[]) => {
    for (const block of blocks) {
      if (block.kind === 'heading') {
        const id = headingIdFor(block.text, slugs)
        const entry = { id, title: plainText(block.text) }
        if (block.level === 2) outline.push({ ...entry, children: [] })
        else if (block.level === 3) {
          const parent = outline.at(-1)
          if (parent) parent.children.push(entry)
          else outline.push({ ...entry, children: [] })
        }
      } else if (block.kind === 'quote') {
        walk(block.blocks)
      } else if (block.kind === 'list') {
        for (const item of block.items) walk(item.children)
      }
    }
  }
  walk(parseMarkdown(source))
  return outline
}

/** Text compared without case or accents ("Réponses" matches "repon"). */
function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

/** The sections (and subsections) whose title matches every word of the filter. */
export function filterOutline(outline: readonly OutlineSection[], query: string): OutlineSection[] {
  const words = foldText(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return [...outline]
  const matches = (title: string) => {
    const folded = foldText(title)
    return words.every((word) => folded.includes(word))
  }
  const result: OutlineSection[] = []
  for (const section of outline) {
    if (matches(section.title)) {
      result.push(section)
      continue
    }
    const children = section.children.filter((child) => matches(child.title))
    if (children.length > 0) result.push({ ...section, children })
  }
  return result
}
