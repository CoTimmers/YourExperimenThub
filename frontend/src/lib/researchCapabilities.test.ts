import { describe, expect, it } from 'vitest'
import {
  OPENROUTER_KEY_REQUIREMENT,
  YOUTUBE_KEY_NOTE,
  isMissingOpenRouterKey,
} from './researchCapabilities'

describe('researcher-owned API keys', () => {
  it('always requires the researcher OpenRouter key and says it is never stored', () => {
    expect(OPENROUTER_KEY_REQUIREMENT.required).toBe(true)
    expect(OPENROUTER_KEY_REQUIREMENT.note).toContain('never stored')
  })

  it('treats blank keys as missing', () => {
    expect(isMissingOpenRouterKey('')).toBe(true)
    expect(isMissingOpenRouterKey('   ')).toBe(true)
    expect(isMissingOpenRouterKey('sk-or-abc')).toBe(false)
  })

  it('explains that the YouTube key is optional and only enriches metadata', () => {
    expect(YOUTUBE_KEY_NOTE).toContain('Optional')
    expect(YOUTUBE_KEY_NOTE).toContain('oEmbed')
  })
})
