import { useCallback, useEffect, useRef, useState } from 'react'
import { copyToClipboard } from '../lib/clipboard.ts'

/*
 * The interactive parts of the documentation renderer (lib/markdown.tsx):
 * code blocks with a copy button, and heading anchors that copy the
 * section's address.
 */

type CopyState = 'idle' | 'copied' | 'failed'

/** A copy action and its outcome, shown for two seconds. */
function useCopy(): [CopyState, (text: string) => void] {
  const [state, setState] = useState<CopyState>('idle')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = useCallback((text: string) => {
    void copyToClipboard(text).then((copied) => {
      setState(copied ? 'copied' : 'failed')
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setState('idle'), 2000)
    })
  }, [])
  return [state, copy]
}

/** How a fence's language is named above the code (`text` and unnamed fences get no label). */
const CODE_LANGUAGES: Readonly<Record<string, string>> = {
  python: 'Python', py: 'Python', r: 'R', json: 'JSON', csv: 'CSV', sql: 'SQL',
  bash: 'Shell', sh: 'Shell', shell: 'Shell', js: 'JavaScript', ts: 'TypeScript', yaml: 'YAML', yml: 'YAML',
}

export function CodeBlock({ text, language }: { text: string; language: string }) {
  const [state, copy] = useCopy()
  const label = CODE_LANGUAGES[language.toLowerCase()] ?? null
  return (
    <div className="markdown__code">
      <div className="markdown__code-bar">
        {label && <span className="markdown__code-language">{label}</span>}
        <button type="button" className="markdown__copy" data-state={state} onClick={() => copy(text)}>
          {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : <>Copy<span className="visually-hidden"> code</span></>}
        </button>
        <span className="visually-hidden" role="status">
          {state === 'copied' ? 'Code copied to the clipboard' : state === 'failed' ? 'The code could not be copied' : ''}
        </span>
      </div>
      <pre><code data-language={language || undefined}>{text}</code></pre>
    </div>
  )
}

/** A heading's anchor: follows the link and copies the section's address. */
export function HeadingAnchor({ id, title }: { id: string; title: string }) {
  const [state, copy] = useCopy()
  return (
    <>
      <a
        className="markdown__anchor"
        href={`#${id}`}
        aria-label={`Link to section “${title}” (copies the link)`}
        data-state={state}
        onClick={() => copy(new URL(`#${id}`, window.location.href).href)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.3 1.3" strokeLinecap="round" />
          <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.3-1.3" strokeLinecap="round" />
        </svg>
        {state !== 'idle' && (
          <span className="markdown__anchor-tip" aria-hidden="true">{state === 'copied' ? 'Link copied' : 'Copy failed'}</span>
        )}
      </a>
      <span className="visually-hidden" role="status">
        {state === 'copied' ? 'Link to this section copied' : state === 'failed' ? 'The link could not be copied' : ''}
      </span>
    </>
  )
}
