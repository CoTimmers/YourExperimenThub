import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RESEARCH_CAPABILITIES,
  OPENROUTER_KEY_REQUIREMENT,
  PYTHON_PROJECTS_UNAVAILABLE_MESSAGE,
  YOUTUBE_KEY_NOTE,
  isMissingOpenRouterKey,
  normalizeResearchCapabilities,
  pythonProjectAvailability,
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

describe('normalizeResearchCapabilities', () => {
  it('reads the P5 fields and clamps the quotas', () => {
    expect(normalizeResearchCapabilities({
      emailDelivery: true,
      pythonProjects: true,
      environments: { maxEnvironments: 3, maxTotalBytes: 1_073_741_824, maxEnvironmentBytes: 524_288_000, dailyComputeSeconds: 7_200 },
      platformVideos: true,
    })).toEqual({
      emailDelivery: true,
      pythonProjects: true,
      environments: { maxEnvironments: 3, maxTotalBytes: 1_073_741_824, maxEnvironmentBytes: 524_288_000, dailyComputeSeconds: 7_200 },
      platformVideos: true,
    })
    expect(normalizeResearchCapabilities({ platformVideos: 'true' }).platformVideos).toBe(false)
    expect(normalizeResearchCapabilities({ pythonProjects: true, environments: { maxEnvironments: -1, dailyComputeSeconds: 'x' } }).environments)
      .toEqual({ maxEnvironments: 0, maxTotalBytes: 0, maxEnvironmentBytes: 0, dailyComputeSeconds: 0 })
  })

  it('reads anything but an explicit true as unavailable', () => {
    expect(normalizeResearchCapabilities({ emailDelivery: false })).toEqual({ ...DEFAULT_RESEARCH_CAPABILITIES, emailDelivery: false })
    expect(normalizeResearchCapabilities(null)).toBe(DEFAULT_RESEARCH_CAPABILITIES)
    expect(normalizeResearchCapabilities({ pythonProjects: 'yes' }).pythonProjects).toBe(false)
  })
})

describe('pythonProjectAvailability', () => {
  it('is pending while capabilities load, then follows the capability flag', () => {
    expect(pythonProjectAvailability(null)).toMatchObject({ available: false, pending: true })
    expect(pythonProjectAvailability({ ...DEFAULT_RESEARCH_CAPABILITIES, pythonProjects: true })).toEqual({ available: true, pending: false, reason: '' })
    const unavailable = pythonProjectAvailability(DEFAULT_RESEARCH_CAPABILITIES)
    expect(unavailable).toMatchObject({ available: false, pending: false, reason: PYTHON_PROJECTS_UNAVAILABLE_MESSAGE })
    expect(unavailable.reason).toContain('EXECUTOR_URL')
  })
})
