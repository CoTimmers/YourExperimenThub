// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import * as endpoints from '../../api/endpoints'
import { EmailVerificationGateContext, type EmailVerificationGate } from '../../lib/emailVerificationGate'
import YouTubePlaylistDialog from './YouTubePlaylistDialog'

vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  importYouTubePlaylist: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const YT1 = 'dQw4w9WgXcQ'
const YT2 = 'M7lc1UVf-VE'
const PLAYLIST_URL = 'https://www.youtube.com/playlist?list=PLabcdefghijklmnop'

let root: Root | null = null
let container: HTMLDivElement
let videoIds: string
let setVideoIds: ReturnType<typeof vi.fn<(value: string) => void>>
let onClose: ReturnType<typeof vi.fn<() => void>>
let parentSubmit: ReturnType<typeof vi.fn<() => void>>
let gate: EmailVerificationGate

function dialog(): HTMLElement {
  return document.querySelector<HTMLElement>('[role="dialog"]')!
}

function field(id: string): HTMLInputElement {
  return document.getElementById(id) as HTMLInputElement
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(dialog().querySelectorAll('button')).find((candidate) => candidate.textContent?.trim() === label)
  if (!found) throw new Error(`No button "${label}"`)
  return found
}

async function render() {
  // Inside a form, like the builder: the dialog must not submit it.
  await act(async () => {
    root!.render(
      <EmailVerificationGateContext.Provider value={gate}>
        <form onSubmit={(event) => { event.preventDefault(); parentSubmit() }}>
          <YouTubePlaylistDialog videoIds={videoIds} setVideoIds={setVideoIds} onClose={onClose} />
        </form>
      </EmailVerificationGateContext.Provider>,
    )
  })
}

async function type(id: string, value: string) {
  const input = field(id)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function submit() {
  await act(async () => {
    dialog().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  videoIds = `${YT1} | Mine`
  setVideoIds = vi.fn<(value: string) => void>()
  onClose = vi.fn<() => void>()
  parentSubmit = vi.fn<() => void>()
  gate = { ensureVerified: vi.fn(() => true), handleError: vi.fn(() => false) }
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container.remove()
  root = null
})

describe('the YouTube playlist dialog', () => {
  it('imports with the trimmed link and key, appends the new videos and summarizes, without submitting the builder', async () => {
    vi.mocked(endpoints.importYouTubePlaylist).mockResolvedValue({
      playlistId: 'PLabcdefghijklmnop',
      title: 'Pilot videos',
      items: [
        { videoId: YT2, title: 'Second', position: 0 },
        { videoId: YT1, title: 'Already there', position: 2 },
      ],
      skipped: { private: 1, deleted: 0, duplicate: 0 },
      truncated: false,
      total: 3,
    })
    await render()
    expect(dialog().getAttribute('aria-modal')).toBe('true')
    // Rendered in a portal: outside the builder's form.
    expect(dialog().closest('form:not([role="dialog"])')).toBeNull()
    expect(field('playlist-import-key').type).toBe('password')

    await type('playlist-import-url', `  ${PLAYLIST_URL} `)
    await type('playlist-import-key', ' AIzaKey ')
    await submit()

    expect(parentSubmit).not.toHaveBeenCalled()
    expect(gate.ensureVerified).toHaveBeenCalled()
    expect(endpoints.importYouTubePlaylist).toHaveBeenCalledWith(
      { playlist: `  ${PLAYLIST_URL} `, youtubeApiKey: ' AIzaKey ' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(setVideoIds).toHaveBeenCalledWith(`${YT1} | Mine\n${YT2} | Second`)
    const summary = dialog().querySelector('[role="status"]')!.textContent
    expect(summary).toContain('Added 1 video from “Pilot videos” to the end of the list.')
    expect(summary).toContain('Skipped: 1 private, 1 already in your list.')
    // Ready for another playlist; the key stays while the dialog is open.
    expect(field('playlist-import-url').value).toBe('')
    expect(field('playlist-import-key').value).toBe(' AIzaKey ')
    expect(button('Done')).toBeTruthy()
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })

  it('asks for the missing link or key before calling the server', async () => {
    await render()
    await submit()
    expect(dialog().querySelector('[role="alert"]')!.textContent).toMatch(/Paste the link/)
    expect(field('playlist-import-url').getAttribute('aria-invalid')).toBe('true')
    await type('playlist-import-url', PLAYLIST_URL)
    await submit()
    expect(dialog().querySelector('[role="alert"]')!.textContent).toMatch(/YouTube Data API key/)
    expect(field('playlist-import-key').getAttribute('aria-invalid')).toBe('true')
    expect(endpoints.importYouTubePlaylist).not.toHaveBeenCalled()
  })

  it('shows the server’s reason on the field at fault', async () => {
    vi.mocked(endpoints.importYouTubePlaylist).mockRejectedValue(
      new ApiError(400, 'YOUTUBE_KEY_INVALID', 'YouTube rejected this API key: check that you copied the whole key.'),
    )
    await render()
    await type('playlist-import-url', PLAYLIST_URL)
    await type('playlist-import-key', 'AIzaWrong')
    await submit()
    expect(dialog().querySelector('[role="alert"]')!.textContent).toBe('YouTube rejected this API key: check that you copied the whole key.')
    expect(field('playlist-import-key').getAttribute('aria-invalid')).toBe('true')
    expect(field('playlist-import-url').hasAttribute('aria-invalid')).toBe(false)
    expect(setVideoIds).not.toHaveBeenCalled()

    vi.mocked(endpoints.importYouTubePlaylist).mockRejectedValue(new ApiError(404, 'PLAYLIST_NOT_FOUND', 'This playlist was not found, or it is private.'))
    await submit()
    expect(dialog().querySelector('[role="alert"]')!.textContent).toBe('This playlist was not found, or it is private.')
    expect(field('playlist-import-url').getAttribute('aria-invalid')).toBe('true')
  })

  it('hands an unconfirmed address to the email-confirmation dialog', async () => {
    gate.ensureVerified = vi.fn(() => false)
    await render()
    await type('playlist-import-url', PLAYLIST_URL)
    await type('playlist-import-key', 'AIzaKey')
    await submit()
    expect(endpoints.importYouTubePlaylist).not.toHaveBeenCalled()
    expect(gate.ensureVerified).toHaveBeenCalledWith(expect.objectContaining({ actionLabel: 'Import playlist', retry: expect.any(Function) }))

    // The server's 403 (the page thought the address confirmed).
    gate.ensureVerified = vi.fn(() => true)
    gate.handleError = vi.fn(() => true)
    const notVerified = new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Confirm your email address first')
    vi.mocked(endpoints.importYouTubePlaylist).mockRejectedValue(notVerified)
    await render()
    await submit()
    expect(gate.handleError).toHaveBeenCalledWith(notVerified, expect.objectContaining({ actionLabel: 'Import playlist' }))
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
  })

  it('closes on Cancel and aborts an import in flight', async () => {
    let signal: AbortSignal | undefined
    vi.mocked(endpoints.importYouTubePlaylist).mockImplementation((_input, options) => {
      signal = options?.signal
      return new Promise(() => {})
    })
    await render()
    await type('playlist-import-url', PLAYLIST_URL)
    await type('playlist-import-key', 'AIzaKey')
    await submit()
    expect(dialog().getAttribute('aria-busy')).toBe('true')
    expect(button('Importing…').disabled).toBe(true)
    expect(dialog().textContent).toContain('Reading the playlist from YouTube')
    await act(async () => button('Cancel').click())
    expect(signal?.aborted).toBe(true)
    expect(onClose).toHaveBeenCalled()
  })
})
