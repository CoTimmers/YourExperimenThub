// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as endpoints from '../../api/endpoints'
import NoPlayableVideosLeft from './NoPlayableVideosLeft'

vi.mock('../../api/endpoints', () => ({
  getResearchExperimentProgress: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

function progress(videoPhaseComplete: boolean) {
  return {
    participantId: 'p-1',
    preview: false,
    progress: { completedVideoIds: ['v-1', 'v-2'], completedVideoCount: 2, skippedVideoIds: ['v-3', 'v-4', 'v-5'], videoPhaseComplete, questionnaireSubmitted: false, completed: false },
  }
}

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

async function render(onContinue: () => void, autoContinue = false) {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  await act(async () => {
    root.render(<NoPlayableVideosLeft experimentId="exp-1" studyCode="RECO-42" onContinue={onContinue} autoContinue={autoContinue} />)
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  cleanup = () => {
    act(() => root.unmount())
    container.remove()
  }
  return container
}

describe('out of playable videos but not complete (FIX-2A handoff §2)', () => {
  it('explains the state, names the study code and what is done, and offers no way back into an empty feed', async () => {
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progress(false) as never)
    const onContinue = vi.fn()
    const container = await render(onContinue)
    expect(container.textContent).toContain('No more videos can be played')
    expect(container.textContent).toContain('RECO-42')
    expect(container.textContent).toContain('2 videos watched, 3 videos could not be played.')
    expect(container.querySelector('button')).toBeNull()
  })

  it('continues when the server says every video is done', async () => {
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progress(true) as never)
    const onContinue = vi.fn()
    const container = await render(onContinue)
    expect(container.textContent).not.toContain('No more videos can be played')
    act(() => container.querySelector('button')!.click())
    expect(onContinue).toHaveBeenCalledTimes(1)
  })

  it('autoContinue (end of the list): continues without the "all watched" step when complete, never when not', async () => {
    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progress(true) as never)
    const onContinue = vi.fn()
    const container = await render(onContinue, true)
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(container.textContent).not.toContain('No more videos can be played')
    cleanup?.()
    cleanup = null

    vi.mocked(endpoints.getResearchExperimentProgress).mockResolvedValue(progress(false) as never)
    const notComplete = vi.fn()
    const second = await render(notComplete, true)
    expect(notComplete).not.toHaveBeenCalled()
    expect(second.textContent).toContain('No more videos can be played')
  })

  it('autoContinue: an unreadable progress (offline) continues; the completion screen still waits for delivery', async () => {
    vi.mocked(endpoints.getResearchExperimentProgress).mockRejectedValue(new TypeError('offline'))
    const onContinue = vi.fn()
    await render(onContinue, true)
    expect(onContinue).toHaveBeenCalledTimes(1)
  })
})
