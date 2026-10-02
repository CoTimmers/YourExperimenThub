/**
 * Third-party keys belong to the researcher. The platform has no OpenRouter or
 * YouTube Data API key: synthetic runs always need the researcher's OpenRouter
 * key, and full YouTube metadata needs their YouTube key. Both are sent once
 * with the request that uses them and never stored. `GET /research/capabilities`
 * reports the operator-provided email delivery and, since contract P5, whether
 * the sandbox executor for Python projects is configured and ready together
 * with the per-researcher environment quotas, and whether a platform video
 * can be picked for a study. Pure; no network here.
 */
export interface ResearchEnvironmentQuotas {
  maxEnvironments: number
  maxTotalBytes: number
  maxEnvironmentBytes: number
  dailyComputeSeconds: number
}

export interface ResearchCapabilities {
  /** Invitation emails can be delivered by the server. */
  emailDelivery: boolean
  /** Full Python projects can be validated and ranked in gVisor sandboxes (executor configured and ready). */
  pythonProjects: boolean
  environments: ResearchEnvironmentQuotas
  /**
   * There is a platform video this researcher can build a study on (a public
   * one, or one of their own unlisted uploads). With uploads enabled
   * (`GET /capabilities`) the builder offers "Videos on this platform" anyway.
   */
  platformVideos: boolean
}

export const DEFAULT_RESEARCH_CAPABILITIES: ResearchCapabilities = {
  emailDelivery: false,
  pythonProjects: false,
  environments: { maxEnvironments: 0, maxTotalBytes: 0, maxEnvironmentBytes: 0, dailyComputeSeconds: 0 },
  platformVideos: false,
}

function nonNegativeNumber(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

/**
 * Validates `GET /research/capabilities` field by field: anything that is not
 * exactly `true` reads as unavailable, quotas must be positive finite numbers.
 */
export function normalizeResearchCapabilities(value: unknown): ResearchCapabilities {
  if (!value || typeof value !== 'object') return DEFAULT_RESEARCH_CAPABILITIES
  const candidate = value as Partial<Record<keyof ResearchCapabilities, unknown>>
  const quotas = candidate.environments && typeof candidate.environments === 'object'
    ? (candidate.environments as Partial<Record<keyof ResearchEnvironmentQuotas, unknown>>)
    : {}
  return {
    emailDelivery: candidate.emailDelivery === true,
    pythonProjects: candidate.pythonProjects === true,
    environments: {
      maxEnvironments: nonNegativeNumber(quotas.maxEnvironments),
      maxTotalBytes: nonNegativeNumber(quotas.maxTotalBytes),
      maxEnvironmentBytes: nonNegativeNumber(quotas.maxEnvironmentBytes),
      dailyComputeSeconds: nonNegativeNumber(quotas.dailyComputeSeconds),
    },
    platformVideos: candidate.platformVideos === true,
  }
}

export const PYTHON_PROJECTS_UNAVAILABLE_MESSAGE =
  'Python projects are not available on this server: the sandbox executor is not configured, not ready, or its sandbox runtime has not proved kernel isolation (EXECUTOR_URL / EXECUTOR_TOKEN, gVisor). Use the quick function mode, or ask the operator to enable the executor.'

export interface PythonProjectAvailability {
  /** Projects can be edited, validated and published. */
  available: boolean
  /** Capabilities are still loading; do not block the researcher yet. */
  pending: boolean
  reason: string
}

/** Capability-driven availability of the project mode; `null` capabilities mean "still loading". */
export function pythonProjectAvailability(capabilities: ResearchCapabilities | null): PythonProjectAvailability {
  if (capabilities === null) return { available: false, pending: true, reason: 'Checking whether this server can run Python projects…' }
  if (capabilities.pythonProjects) return { available: true, pending: false, reason: '' }
  return { available: false, pending: false, reason: PYTHON_PROJECTS_UNAVAILABLE_MESSAGE }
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
