/**
 * Third-party keys belong to the researcher. The platform has no OpenRouter or
 * YouTube Data API key: synthetic runs always need the researcher's OpenRouter
 * key, and full YouTube metadata needs their YouTube key. Both are sent once
 * with the request that uses them and never stored. `GET /research/capabilities`
 * only reports the operator-provided email delivery. Pure; no network here.
 */
export interface ResearchCapabilities {
  /** Invitation emails can be delivered by the server. */
  emailDelivery: boolean
}

export interface ApiKeyRequirement {
  required: boolean
  label: string
  placeholder: string
  note: string
}

export const OPENROUTER_KEY_REQUIRED_MESSAGE = 'Enter your OpenRouter API key (this server does not provide one).'

export const OPENROUTER_KEY_REQUIREMENT: ApiKeyRequirement = {
  required: true,
  label: 'OpenRouter API key (required)',
  placeholder: 'sk-or-…',
  note: 'The key is yours: it is sent once for this run, charged to your OpenRouter account, and never stored.',
}

/** True when a synthetic run cannot start because the researcher's key is missing. */
export function isMissingOpenRouterKey(key: string): boolean {
  return key.trim().length === 0
}

export const YOUTUBE_KEY_NOTE =
  'Optional: your own YouTube Data API key fetches full metadata (views, likes, duration). Without it only basic oEmbed details (title, channel, thumbnail) are collected. The key is sent once and never stored.'
