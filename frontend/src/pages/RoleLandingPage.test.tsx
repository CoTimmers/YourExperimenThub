// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import codebook from '../../../docs/CODEBOOK.md?raw'
import guide from '../../../docs/RESEARCHER-GUIDE.md?raw'
import type { AuthContextValue } from '../context/auth-context'
import { useAuth } from '../context/useAuth'
import { de } from '../lib/i18n/de'
import { en } from '../lib/i18n/en'
import { fr } from '../lib/i18n/fr'
import { nl } from '../lib/i18n/nl'
import { markdownOutline } from '../lib/markdown'
import { BUILDER_STEPS, DATASET_OPTIONS } from './create-experiment/options'
import RoleLandingPage from './RoleLandingPage'

vi.mock('../context/useAuth', () => ({ useAuth: vi.fn() }))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement
let currentLocation = ''

function LocationProbe() {
  const location = useLocation()
  currentLocation = `${location.pathname}${location.search}`
  return null
}

function signedInAs(accountType: 'researcher' | 'participant' | null) {
  const user = accountType ? { id: 'u1', accountType } : null
  vi.mocked(useAuth).mockReturnValue({ user } as unknown as AuthContextValue)
}

function mount(accountType: 'researcher' | 'participant' | null) {
  signedInAs(accountType)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(
    <MemoryRouter initialEntries={['/']}>
      <LocationProbe />
      <Routes>
        <Route path="/" element={<RoleLandingPage />} />
        <Route path="*" element={<div>elsewhere</div>} />
      </Routes>
    </MemoryRouter>,
  ))
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
})

function linkNamed(name: string): HTMLAnchorElement | undefined {
  return Array.from(container.querySelectorAll<HTMLAnchorElement>('a')).find((link) => link.textContent === name)
}

function enterCode(value: string) {
  const input = container.querySelector<HTMLInputElement>('.lp-door input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => {
    container.querySelector('.lp-door form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

describe('the public home page', () => {
  it('invites an anonymous visitor to create a researcher account, read the guide, or join a study', () => {
    mount(null)
    expect(container.querySelector('h1')?.textContent).toBe('Put your recommender in front of real viewers.')
    expect(linkNamed('Create a researcher account')?.getAttribute('href')).toBe('/register?role=researcher&from=/researcher')
    expect(linkNamed('Read the guide')?.getAttribute('href')).toBe('/guide')
    expect(linkNamed('Sign in')?.getAttribute('href')).toBe('/login?role=researcher&from=/researcher')
    expect(linkNamed('Enter a study code')?.getAttribute('href')).toBe('/login?role=participant&from=/participant')
    expect(container.querySelector('.lp-door')?.textContent).toContain('Next, you sign in or create a participant account')
  })

  it('keeps a signed-in researcher one click from their workspace', () => {
    mount('researcher')
    expect(linkNamed('Open your dashboard')?.getAttribute('href')).toBe('/researcher')
    expect(linkNamed('Create an experiment')?.getAttribute('href')).toBe('/researcher/experiments/new')
    expect(linkNamed('Shared datasets')?.getAttribute('href')).toBe('/datasets')
    expect(linkNamed('Create a researcher account')).toBeUndefined()
  })

  it('sends a signed-in participant to their studies', () => {
    mount('participant')
    expect(linkNamed('Join a study')?.getAttribute('href')).toBe('/participant')
    expect(linkNamed('Enter a study code')?.getAttribute('href')).toBe('/participant')
    expect(linkNamed('Create a researcher account')).toBeUndefined()
  })

  it('opens the study link of a code, in capitals, and explains a code that cannot be one', () => {
    mount(null)
    const input = container.querySelector<HTMLInputElement>('.lp-door input')!
    expect(container.querySelector(`label[for="${input.id}"]`)?.textContent).toBe('Study code')

    enterCode('')
    expect(container.querySelector('.lp-door [role="alert"]')?.textContent).toBe('Enter the study code you were given.')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    enterCode('my study!')
    expect(container.querySelector('.lp-door [role="alert"]')?.textContent).toBe('A study code has only letters, digits, - and _.')
    expect(currentLocation).toBe('/')

    enterCode('  spring-25_a ')
    expect(currentLocation).toBe('/experiment/SPRING-25_A')
  })

  it('labels the session illustration as one, and hides its decoration from assistive technology', () => {
    mount(null)
    const figure = container.querySelector('figure.lp-session')!
    expect(figure.querySelector('.lp-session__frame')?.getAttribute('aria-hidden')).toBe('true')
    expect(figure.querySelector('figcaption')?.textContent).toMatch(/^Illustration: /)
    // Without IntersectionObserver (jsdom) the sequence plays at once.
    expect(figure.hasAttribute('data-playing')).toBe(true)
  })

  it('shows the builder, the consent step and the export as they are', () => {
    mount(null)
    expect(Array.from(container.querySelectorAll('.lp-builder__steps li'), (step) => step.textContent?.replace(/^\d/, '')))
      .toEqual([...BUILDER_STEPS])
    expect(Array.from(container.querySelectorAll('.lp-option'), (option) => [option.querySelector('strong')?.textContent, option.querySelector('small')?.textContent]))
      .toEqual(DATASET_OPTIONS.map((option) => [option.label, option.hint]))
    expect(Array.from(container.querySelectorAll('.lp-consent li span'), (button) => [button.getAttribute('lang'), button.textContent]))
      .toEqual([['en', en.consent.continue], ['fr', fr.consent.continue], ['nl', nl.consent.continue], ['de', de.consent.continue]])
    const tables = markdownOutline(codebook).find((section) => section.id === 'tables')!.children.map((child) => child.id)
    const linked = Array.from(container.querySelectorAll<HTMLAnchorElement>('.lp-tables a'), (link) => link.getAttribute('href'))
    expect(linked.sort()).toEqual(tables.map((id) => `/guide/codebook#${id}`).sort())
  })

  it('links only to sections the guide has', () => {
    mount(null)
    const sections = new Set(markdownOutline(guide).flatMap((section) => [section.id, ...section.children.map((child) => child.id)]))
    const anchors = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href^="/guide#"]'), (link) => link.getAttribute('href')!.slice('/guide#'.length))
    expect(anchors.length).toBeGreaterThan(3)
    for (const anchor of anchors) expect(sections.has(anchor), anchor).toBe(true)
  })
})
