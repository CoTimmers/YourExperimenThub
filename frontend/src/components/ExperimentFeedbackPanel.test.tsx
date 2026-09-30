// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExperimentFeedbackStatus, RecordFeedbackEvent } from '../lib/experimentFeedback'
import type { FeedbackType } from '../lib/experiments'
import { ParticipantLanguageContext, loadParticipantStrings } from '../lib/i18n/participant'
import ExperimentFeedbackPanel, { CHOICE_COMMIT_DELAY_MS } from './ExperimentFeedbackPanel'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement | null = null
const onRecord = vi.fn<RecordFeedbackEvent>()

// A study page provides the language only once its dictionary is loaded (lib/i18n/participant.ts).
beforeAll(async () => {
  await loadParticipantStrings('fr')
})

function Harness({ types }: { types: FeedbackType[] }) {
  const [status, setStatus] = useState<ExperimentFeedbackStatus>({})
  return (
    <ExperimentFeedbackPanel
      experiment={{ feedbackTypes: types }}
      videoId="v-1"
      title="Video"
      algorithmId="popularity"
      rank={1}
      format="long"
      source="youtube"
      status={status}
      onStatusChange={(patch) => setStatus((current) => ({ ...current, ...patch }))}
      onRecord={onRecord}
    />
  )
}

async function mount(types: FeedbackType[], language: 'en' | 'fr' = 'en') {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root!.render(
    <ParticipantLanguageContext.Provider value={language}>
      <Harness types={types} />
    </ParticipantLanguageContext.Provider>,
  ))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onRecord.mockReset()
  onRecord.mockResolvedValue({ syncState: 'synced' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
  vi.useRealTimers()
})

describe('rating and relevance widgets (accessibility)', () => {
  it('are radio groups with a legend, one named option per value and the checked state', async () => {
    await mount(['rating', 'likeDislike'])
    const groups = Array.from(container!.querySelectorAll('fieldset'))
    expect(groups.map((group) => group.querySelector('legend')?.textContent)).toEqual(['Is this video relevant to you?', 'Your rating'])
    const ratings = Array.from(groups[1]!.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    expect(ratings.map((input) => input.getAttribute('aria-label'))).toEqual(['1 out of 5', '2 out of 5', '3 out of 5', '4 out of 5', '5 out of 5'])
    // One radio group per question: arrow keys move within it, Tab leaves it.
    expect(new Set(ratings.map((input) => input.name)).size).toBe(1)
    expect(ratings.every((input) => input.tabIndex === 0 && !input.disabled)).toBe(true)
    await act(async () => ratings[3]!.click())
    expect(ratings[3]!.checked).toBe(true)
    const relevance = Array.from(groups[0]!.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    expect(relevance.map((input) => input.closest('label')?.textContent)).toEqual(['Relevant', 'Not relevant'])
  })

  it('records a choice once it settles (arrowing through the scale records only the final value)', async () => {
    await mount(['rating'])
    const ratings = Array.from(container!.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    for (const index of [0, 1, 2]) await act(async () => ratings[index]!.click())
    expect(container!.textContent).toContain('Saving…')
    expect(onRecord).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHOICE_COMMIT_DELAY_MS)
    })
    expect(onRecord).toHaveBeenCalledTimes(1)
    expect(onRecord.mock.calls[0]![0]).toMatchObject({ eventType: 'rating', rating: 3, videoId: 'v-1' })
    expect(container!.textContent).toContain('Saved')
  })

  it('records at once when focus leaves the group', async () => {
    await mount(['rating'])
    const ratings = Array.from(container!.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    await act(async () => ratings[4]!.click())
    await act(async () => {
      ratings[4]!.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }))
    })
    expect(onRecord).toHaveBeenCalledTimes(1)
    expect(onRecord.mock.calls[0]![0]).toMatchObject({ rating: 5 })
  })

  it('limits free text to the server limit, with a counter', async () => {
    await mount(['text'], 'fr')
    const textarea = container!.querySelector('textarea')!
    expect(textarea.maxLength).toBe(10_000)
    expect(document.getElementById(textarea.getAttribute('aria-describedby')!)?.textContent).toMatch(/^0 \/ 10\s000 caractères$/)
  })

  it('never blocks the participant on an answer the server refused: a discreet note instead', async () => {
    onRecord.mockResolvedValue({ syncState: 'failed' })
    await mount(['clicks'])
    await act(async () => container!.querySelector<HTMLButtonElement>('button')!.click())
    expect(container!.textContent).toContain('This answer could not be saved. You can continue with the study.')
    expect(container!.textContent).not.toContain('Complete the required feedback to continue.')
  })
})
