// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { anchorLeavesPage, experimentFeedbackRequirementMessage, isExperimentFeedbackComplete } from './experimentFeedback'
import type { FeedbackType } from './experimentContract'

describe('isExperimentFeedbackComplete', () => {
  it('requires every configured signal', () => {
    const experiment = { feedbackTypes: ['likeDislike', 'rating', 'text', 'implicit', 'clicks'] as FeedbackType[] }
    expect(isExperimentFeedbackComplete(experiment, {})).toBe(false)
    expect(isExperimentFeedbackComplete(experiment, { likeDislike: 'like', rating: 3, textSubmitted: 'ok', implicit: true, clicks: true })).toBe(true)
    expect(isExperimentFeedbackComplete(experiment, { likeDislike: 'like', rating: 3, textDraft: 'unsaved', implicit: true, clicks: true })).toBe(false)
  })

  it('treats unavailable videos as complete and never counts in-flight or failed saves', () => {
    const experiment = { feedbackTypes: ['rating'] as FeedbackType[] }
    expect(isExperimentFeedbackComplete(experiment, { unavailable: true })).toBe(true)
    expect(isExperimentFeedbackComplete(experiment, { rating: 5, syncState: 'saving' })).toBe(false)
    expect(isExperimentFeedbackComplete(experiment, { rating: 5, syncState: 'failed' })).toBe(false)
    expect(isExperimentFeedbackComplete(experiment, { rating: 5, syncState: 'queued' })).toBe(true)
    expect(isExperimentFeedbackComplete({ feedbackTypes: [] }, undefined)).toBe(true)
  })

  it('explains what is missing', () => {
    const message = experimentFeedbackRequirementMessage({ feedbackTypes: ['rating', 'text'] }, { textDraft: 'draft' })
    expect(message).toBe('Please provide a rating and save your text feedback before continuing.')
  })
})

describe('anchorLeavesPage', () => {
  function anchor(href: string, attrs: Record<string, string> = {}): HTMLAnchorElement {
    const element = document.createElement('a')
    element.setAttribute('href', href)
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value)
    return element
  }
  const current = new URL('https://study.example/experiment/ABC?video=1') as unknown as Location

  it('only intercepts links that really navigate away', () => {
    expect(anchorLeavesPage(anchor('/participant'), current)).toBe(true)
    expect(anchorLeavesPage(anchor('https://other.example/'), current)).toBe(true)
    expect(anchorLeavesPage(anchor('/experiment/ABC?video=1'), current)).toBe(false)
    expect(anchorLeavesPage(anchor('#feedback'), current)).toBe(false)
    expect(anchorLeavesPage(anchor('/report.csv', { download: '' }), current)).toBe(false)
    expect(anchorLeavesPage(anchor('/help', { target: '_blank' }), current)).toBe(false)
    expect(anchorLeavesPage(anchor('mailto:team@example.org'), current)).toBe(false)
  })
})
