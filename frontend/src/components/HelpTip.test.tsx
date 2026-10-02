// @vitest-environment jsdom
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { BUILDER_HELP } from '../lib/builderHelp'
import HelpTip from './HelpTip'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement

function mount(children: ReactNode) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(children))
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
})

function tip(index = 0) {
  const wrapper = container.querySelectorAll<HTMLElement>('.help-tip')[index]!
  return {
    button: wrapper.querySelector<HTMLButtonElement>('button')!,
    popover: wrapper.querySelector<HTMLElement>('.help-tip__popover')!,
  }
}

describe('HelpTip', () => {
  it('is a real button that discloses the registry entry, with a guide link opening in a new tab', () => {
    mount(<HelpTip topic="consent" />)
    const { button, popover } = tip()
    expect(button.type).toBe('button')
    expect(button.getAttribute('aria-label')).toBe('Help: Informed consent')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.getAttribute('aria-controls')).toBe(popover.id)
    expect(popover.hidden).toBe(true)

    act(() => button.click())
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(popover.hidden).toBe(false)
    expect(popover.textContent).toContain(BUILDER_HELP.consent.summary)
    expect(document.getElementById(popover.getAttribute('aria-labelledby')!)?.textContent).toBe('Informed consent')
    const link = popover.querySelector<HTMLAnchorElement>('a')!
    expect(link.getAttribute('href')).toBe('/guide#consent-and-data-protection')
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')
    expect(link.textContent).toBe('Read more in the guide (opens in a new tab)')

    // A second click closes it.
    act(() => button.click())
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(popover.hidden).toBe(true)
  })

  it('closes on Escape and gives the focus back to its button', () => {
    mount(<HelpTip topic="studyPurpose" />)
    const { button, popover } = tip()
    act(() => button.click())
    popover.querySelector<HTMLAnchorElement>('a')!.focus()
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(popover.hidden).toBe(true)
    expect(document.activeElement).toBe(button)
  })

  it('closes on a click or tap outside, but not inside', () => {
    mount(<><HelpTip topic="warmup" /><p id="outside">Elsewhere</p></>)
    const { button, popover } = tip()
    act(() => button.click())
    act(() => {
      popover.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(popover.hidden).toBe(false)
    act(() => {
      container.querySelector('#outside')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(popover.hidden).toBe(true)
  })

  it('keeps one tip open at a time', () => {
    mount(<><HelpTip topic="warmup" /><HelpTip topic="questionnaire" /></>)
    act(() => tip(0).button.click())
    act(() => tip(1).button.click())
    expect(tip(0).popover.hidden).toBe(true)
    expect(tip(1).popover.hidden).toBe(false)
  })

  it('stays out of the way in a locked (disabled) fieldset', () => {
    mount(<fieldset disabled><HelpTip topic="algorithms" /></fieldset>)
    expect(tip().button.matches(':disabled')).toBe(true)
  })
})
