// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STUDY_COMPLETION } from './experimentContract'
import { IMPLICIT_WATCH_THRESHOLD_MS, usePlaybackWatchTime, watchEventMetadata, watchThresholdForDuration, type MediaWatchHandlers } from './watchTime'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let handlers: MediaWatchHandlers | null = null
let root: Root | null = null
let focused = true
const onThreshold = vi.fn()
const onComplete = vi.fn()

function Probe({ thresholdMs, durationSeconds }: { thresholdMs: number; durationSeconds?: number }) {
  handlers = usePlaybackWatchTime({ videoId: 'video-1', thresholdMs, durationSeconds, onThreshold, onComplete }).mediaHandlers
  return null
}

async function mount(thresholdMs: number, durationSeconds?: number) {
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(<Probe thresholdMs={thresholdMs} durationSeconds={durationSeconds} />))
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function run(action: () => void) {
  await act(async () => action())
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

async function finish(): Promise<number> {
  await act(async () => root?.unmount())
  root = null
  return (onComplete.mock.calls.at(-1)?.[0] as { watchTimeMs: number } | undefined)?.watchTimeMs ?? 0
}

function reports(): Array<{ watchTimeMs: number; durationMs: number | null; checkpoint: string; viewId: string }> {
  return onComplete.mock.calls.map((call) => call[0] as { watchTimeMs: number; durationMs: number | null; checkpoint: string; viewId: string })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  onThreshold.mockReset()
  onComplete.mockReset()
  focused = true
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('watch time', () => {
  it('counts only while the video plays in a visible tab', async () => {
    await mount(60_000)
    await run(() => handlers!.onPlaying())
    await advance(1_000)
    await run(() => setVisibility('hidden'))
    await advance(5_000)
    await run(() => setVisibility('visible'))
    await advance(1_000)
    await run(() => handlers!.onPause())
    await advance(3_000)
    expect(await finish()).toBe(2_000)
  })

  it('pauses when the window loses focus to another window, not when focus moves into the embedded player', async () => {
    await mount(60_000)
    await run(() => handlers!.onPlaying())
    await advance(1_000)
    // Focus moved into the player's iframe: the page still has focus.
    await run(() => window.dispatchEvent(new Event('blur')))
    await advance(1_000)
    // Another application took the focus.
    focused = false
    await run(() => window.dispatchEvent(new Event('blur')))
    await advance(4_000)
    focused = true
    await run(() => window.dispatchEvent(new Event('focus')))
    await advance(500)
    expect(await finish()).toBe(2_500)
  })

  it('does not count seeking (skipping forward adds no watched time)', async () => {
    await mount(60_000)
    await run(() => handlers!.onPlaying())
    await advance(1_000)
    await run(() => handlers!.onSeeking())
    await advance(2_000)
    await run(() => handlers!.onSeeked())
    await advance(500)
    await run(() => handlers!.onWaiting())
    await advance(2_000)
    expect(await finish()).toBe(1_500)
  })

  it('caps the required watch time at the video duration (a 20 s video never requires 30 s)', async () => {
    expect(watchThresholdForDuration(30_000, 20_000)).toBe(19_000)
    expect(watchThresholdForDuration(5_000, 60_000)).toBe(5_000)
    expect(watchThresholdForDuration(2_000, 1_000)).toBe(900)
    expect(watchThresholdForDuration(30_000, 0)).toBe(30_000)

    await mount(30_000, 20)
    await run(() => handlers!.onPlaying())
    await advance(18_800)
    expect(onThreshold).not.toHaveBeenCalled()
    await advance(400)
    expect(onThreshold).toHaveBeenCalledTimes(1)
  })

  it('uses the duration the player reports when the dataset has none', async () => {
    await mount(30_000)
    await run(() => handlers!.onLoadedMetadata({ currentTarget: { duration: 10 } as HTMLMediaElement }))
    await run(() => handlers!.onPlaying())
    await advance(9_200)
    expect(onThreshold).toHaveBeenCalledTimes(1)
  })

  it('reports the duration it capped with to the completion callback (dataset first, then the player)', async () => {
    await mount(30_000, 20)
    await run(() => handlers!.onPlaying())
    await advance(1_000)
    await finish()
    expect(onComplete).toHaveBeenLastCalledWith(expect.objectContaining({ watchTimeMs: 1_000, durationMs: 20_000, checkpoint: 'final' }))

    await mount(30_000)
    await run(() => handlers!.onLoadedMetadata({ currentTarget: { duration: 12.5 } as HTMLMediaElement }))
    await run(() => handlers!.onPlaying())
    await advance(500)
    await finish()
    expect(onComplete).toHaveBeenLastCalledWith(expect.objectContaining({ watchTimeMs: 500, durationMs: 12_500 }))

    await mount(30_000)
    await run(() => handlers!.onPlaying())
    await advance(700)
    await finish()
    expect(onComplete).toHaveBeenLastCalledWith(expect.objectContaining({ watchTimeMs: 700, durationMs: null }))
  })

  it('keeps the dataset duration when the player reports another one (the server caps with the row, REVIEW-3 C6)', async () => {
    // Requested 3 s, the study row says 600 s, the player reports a 1 s media.
    await mount(3_000, 600)
    await run(() => handlers!.onLoadedMetadata({ currentTarget: { duration: 1 } as HTMLMediaElement }))
    await run(() => handlers!.onPlaying())
    await advance(1_100)
    // The server requirement is min(3 s, cap(600 s)) = 3 s: the page must not say "done" yet.
    expect(onThreshold).not.toHaveBeenCalled()
    await advance(2_000)
    expect(onThreshold).toHaveBeenCalledTimes(1)
    expect(reports().at(-1)).toMatchObject({ checkpoint: 'threshold', durationMs: 600_000 })
  })

  it('reports the cumulative watch time when the requirement is met, when the tab is hidden and at the end (one view id)', async () => {
    await mount(1_500)
    await run(() => handlers!.onPlaying())
    await advance(1_600)
    expect(reports().map((report) => report.checkpoint)).toEqual(['threshold'])
    await advance(400)
    // The tab is hidden (it may never come back: mobile browsers discard it without pagehide).
    await run(() => setVisibility('hidden'))
    expect(reports().at(-1)).toMatchObject({ checkpoint: 'hidden', watchTimeMs: 2_000 })
    await run(() => setVisibility('visible'))
    await advance(500)
    await finish()
    const all = reports()
    expect(all.map((report) => report.checkpoint)).toEqual(['threshold', 'hidden', 'final'])
    expect(all.at(-1)?.watchTimeMs).toBe(2_500)
    expect(new Set(all.map((report) => report.viewId)).size).toBe(1)
    // Reports only grow: nothing new to say → no report.
    expect(all.map((report) => report.watchTimeMs)).toEqual([...all.map((report) => report.watchTimeMs)].sort((a, b) => a - b))
  })

  it('survives the back/forward cache: a persisted pagehide reports but keeps the viewing alive (REVIEW-3 risk 1)', async () => {
    await mount(5_000)
    await run(() => handlers!.onPlaying())
    await advance(1_000)
    const hide = new Event('pagehide') as Event & { persisted?: boolean }
    Object.defineProperty(hide, 'persisted', { value: true })
    await run(() => window.dispatchEvent(hide))
    expect(reports().at(-1)).toMatchObject({ checkpoint: 'hidden', watchTimeMs: 1_000 })
    // Back with the Back button: the player plays again and the requirement can still be met.
    await run(() => window.dispatchEvent(new Event('pageshow')))
    await run(() => handlers!.onPlaying())
    await advance(4_100)
    expect(onThreshold).toHaveBeenCalledTimes(1)
  })

  it('ends the viewing on a real unload (pagehide not persisted)', async () => {
    await mount(60_000)
    await run(() => handlers!.onPlaying())
    await advance(800)
    await run(() => window.dispatchEvent(new Event('pagehide')))
    expect(reports().at(-1)).toMatchObject({ checkpoint: 'final', watchTimeMs: 800 })
    await run(() => handlers!.onPlaying())
    await advance(1_000)
    await finish()
    expect(reports()).toHaveLength(1)
  })
})

describe('the completion rule shared with the server (STUDY_COMPLETION)', () => {
  it('uses the contract constants for the implicit threshold and the duration cap', () => {
    expect(IMPLICIT_WATCH_THRESHOLD_MS).toBe(STUDY_COMPLETION.implicitWatchThresholdMs)
    // max(90 %, duration − 1 s), never below the minimum.
    expect(watchThresholdForDuration(60_000, 100_000)).toBe(60_000)
    expect(watchThresholdForDuration(60_000, 50_000)).toBe(49_000)
    expect(watchThresholdForDuration(5_000, 5_000)).toBe(4_500)
    expect(watchThresholdForDuration(1_500, 200)).toBe(STUDY_COMPLETION.minimumWatchThresholdMs)
  })

  it('puts the known duration in the watch_time metadata under the contract key, never an unknown one', () => {
    const view = { viewId: 'view-1', checkpoint: 'final' as const }
    expect(watchEventMetadata({ ...view, durationMs: 12_499.6 })).toEqual({ [STUDY_COMPLETION.mediaDurationMetadataKey]: 12_500, watchViewId: 'view-1', watchCheckpoint: 'final' })
    expect(watchEventMetadata({ ...view, durationMs: null })).toEqual({ watchViewId: 'view-1', watchCheckpoint: 'final' })
    expect(watchEventMetadata({ ...view, durationMs: 0 })).toEqual({ watchViewId: 'view-1', watchCheckpoint: 'final' })
    expect(watchEventMetadata({ ...view, durationMs: Number.NaN })).toEqual({ watchViewId: 'view-1', watchCheckpoint: 'final' })
  })
})
