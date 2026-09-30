// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { anchorLeavesPage, experimentFeedbackRequirementMessage, isExperimentFeedbackComplete, requiredFeedbackTypes } from './experimentFeedback'
import type { FeedbackType } from './experimentContract'
import { participantStrings } from './i18n/participant'

describe('isExperimentFeedbackComplete', () => {
  it('requires every configured signal', () => {
    const experiment = { feedbackTypes: ['likeDislike', 'rating', 'text', 'implicit', 'clicks'] as FeedbackType[] }
    expect(isExperimentFeedbackComplete(experiment, {})).toBe(false)
    expect(isExperimentFeedbackComplete(experiment, { likeDislike: 'like', rating: 3, textSubmitted: 'ok', implicit: true, clicks: true })).toBe(true)
    expect(isExperimentFeedbackComplete(experiment, { likeDislike: 'like', rating: 3, textDraft: 'unsaved', implicit: true, clicks: true })).toBe(false)
  })

  it('treats unavailable videos as complete, waits for an in-flight save and never strands the participant on a refused one', () => {
    const experiment = { feedbackTypes: ['rating'] as FeedbackType[] }
    expect(isExperimentFeedbackComplete(experiment, { unavailable: true })).toBe(true)
    expect(isExperimentFeedbackComplete(experiment, { rating: 5, syncState: 'saving' })).toBe(false)
    // Refused for good (dropped from the outbox, discreet notice): the participant may continue.
    expect(isExperimentFeedbackComplete(experiment, { rating: 5, syncState: 'failed' })).toBe(true)
    expect(isExperimentFeedbackComplete(experiment, { rating: 5, syncState: 'queued' })).toBe(true)
  })

  it('requires the watch requirement when the study configures no feedback (the server completion rule)', () => {
    expect(isExperimentFeedbackComplete({ feedbackTypes: [] }, undefined)).toBe(false)
    expect(isExperimentFeedbackComplete({ feedbackTypes: [] }, { implicit: true })).toBe(true)
    expect(isExperimentFeedbackComplete({ feedbackTypes: [] }, { unavailable: true })).toBe(true)
    expect(experimentFeedbackRequirementMessage({ feedbackTypes: [] }, {}, participantStrings('en'), 'en'))
      .toBe('Please watch the video for a moment before continuing.')
  })

  it('explains what is missing in the study language', () => {
    const experiment = { feedbackTypes: ['rating', 'text'] as FeedbackType[] }
    expect(experimentFeedbackRequirementMessage(experiment, { textDraft: 'draft' }, participantStrings('en'), 'en'))
      .toBe('Please give a rating and save your comment before continuing.')
    expect(experimentFeedbackRequirementMessage(experiment, {}, participantStrings('fr'), 'fr'))
      .toBe(participantStrings('fr').feedback.requirementSentence(
        `${participantStrings('fr').feedback.requirement.rating} et ${participantStrings('fr').feedback.requirement.textEnter}`,
      ))
  })
})

describe('requiredFeedbackTypes', () => {
  it('is the configured feedback, or the watch requirement alone when there is none', () => {
    expect(requiredFeedbackTypes({ feedbackTypes: ['rating', 'rating', 'text'] })).toEqual(['rating', 'text'])
    expect(requiredFeedbackTypes({ feedbackTypes: [] })).toEqual(['implicit'])
  })

  it('adds the watch requirement to a warm-up video', () => {
    expect(requiredFeedbackTypes({ feedbackTypes: ['rating'] }, { warmup: true })).toEqual(['rating', 'implicit'])
    expect(requiredFeedbackTypes({ feedbackTypes: ['implicit', 'rating'] }, { warmup: true })).toEqual(['implicit', 'rating'])
    expect(requiredFeedbackTypes({ feedbackTypes: [] }, { warmup: true })).toEqual(['implicit'])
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
