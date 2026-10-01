// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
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
    expect(container!.querySelector('nav a[href="/guide"]')?.textContent).toBe('Researcher guide')
    expect(container!.querySelector('nav a[href="#tables"]')).not.toBeNull()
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
})
