import {
  ENVIRONMENT_LIMITS,
  EXECUTOR_ERROR_CODES,
  GPU_PACKAGE_PREFIXES,
  LARGE_PACKAGE_NAMES,
  RESEARCH_ERROR_CODES,
  type EnvironmentStatus,
} from './experimentContract.ts'

/**
 * Researcher environments (contract P3): pinned-requirements validation that
 * mirrors the API rules so the create form can explain a problem before the
 * request, plus display helpers for sizes, budgets and statuses. Pure.
 */

export const CPU_ONLY_NOTE =
  'CPU only — GPU packages are not supported and are refused. Large packages such as torch exceed the environment size limit; prefer scikit-learn, scipy, pandas and numpy, which the base image already provides.'

// Same grammar as the API (backend environment-requirements.ts): PEP 508 name,
// optional extras, exactly one `==` version starting with a digit.
const REQUIREMENT_LINE_RE = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(\[([A-Za-z0-9._-]+(?:\s*,\s*[A-Za-z0-9._-]+)*)\])?\s*==\s*([0-9][A-Za-z0-9.+!-]*)$/
const OTHER_SPECIFIER_RE = /(===|~=|!=|<=|>=|<|>)/

export interface RequirementLineIssue {
  /** One-based line number in the textarea. */
  line: number
  text: string
  message: string
}

export interface RequirementsValidation {
  valid: boolean
  errors: RequirementLineIssue[]
  /** Allowed lines that deserve a heads-up (size). */
  warnings: RequirementLineIssue[]
  /** Non-empty, non-comment lines in order. */
  requirements: string[]
}

/** PEP 503 normalisation: lower case, runs of `-_.` collapse to `-`. */
export function normalizePackageName(name: string): string {
  return name.trim().toLowerCase().replace(/[-_.]+/g, '-')
}

/**
 * Same rule as the API: GPU-only names, `-cuda`/`-gpu`/`cu1x`/TensorRT
 * suffixes, jax CUDA extras, and CUDA/ROCm local version labels (`+cu121`).
 */
function isGpuPackage(name: string, extras: readonly string[], version: string): boolean {
  const normalized = normalizePackageName(name)
  if (GPU_PACKAGE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true
  if (/(^|-)(cuda|cu1[0-9]|gpu|tensorrt|pycuda)(-|\d|$)/.test(normalized)) return true
  if ((normalized === 'jax' || normalized === 'jaxlib') && extras.some((extra) => /cuda|gpu/i.test(extra))) return true
  return /\+.*(cuda|cu1[0-9]|rocm)/i.test(version)
}

/**
 * Explains why one requirement line is refused, or null when it is a pinned
 * `name[extra]==version`. Mirrors the API's checks and their order.
 */
export function validateRequirementLine(rawLine: string): string | null {
  const line = rawLine.trim()
  if (!line || line.startsWith('#')) return null
  if (line.startsWith('-')) return 'pip options such as -e, -r or --index-url are not supported; list packages only.'
  if (/--hash/i.test(line)) return 'Hashes are not supported; the platform pins exact versions instead.'
  if (line.includes(';')) return 'Environment markers (";") are not supported.'
  if (/:\/\/|@|git\+/i.test(line)) return 'URLs and VCS references are not supported; pin a PyPI release as name==version.'
  if (/^[./\\~]|[/\\]/.test(line)) return 'Local paths are not supported; pin a PyPI release as name==version.'
  if (line.includes('#')) return 'Inline comments are not supported; put comments on their own line.'
  const match = REQUIREMENT_LINE_RE.exec(line)
  if (!match) {
    if (!line.includes('==') && OTHER_SPECIFIER_RE.test(line)) return 'Pin exactly one version with == (for example numpy==2.1.1); ranges are not supported.'
    if (!line.includes('==')) return 'A pinned version is required (name==version, for example numpy==2.1.1).'
    if (/==\s*[0-9][^\s]*\*/.test(line)) return 'Wildcard versions (==1.*) are not supported; pin one exact release.'
    return 'Expected name==version or name[extra]==version with a PEP 503 package name.'
  }
  const name = match[1] ?? ''
  const extras = (match[3] ?? '').split(',').map((extra) => extra.trim()).filter(Boolean)
  if (isGpuPackage(name, extras, match[4] ?? '')) {
    return `"${name}" is a GPU package; this platform runs CPU-only sandboxes and refuses GPU wheels.`
  }
  return null
}

/** Warns about packages whose CPU wheels usually exceed the size cap. */
export function requirementSizeWarning(rawLine: string): string | null {
  const match = REQUIREMENT_LINE_RE.exec(rawLine.trim())
  if (!match) return null
  const rawName = match[1] ?? ''
  if ((LARGE_PACKAGE_NAMES as readonly string[]).includes(normalizePackageName(rawName))) {
    return `${rawName} is several hundred megabytes; its CPU wheel usually exceeds the environment size limit and the build will be refused.`
  }
  return null
}

/** Validates a whole requirements textarea against the P3 rules. Blank lines and `#` comments are ignored. */
export function validateRequirements(text: string): RequirementsValidation {
  const errors: RequirementLineIssue[] = []
  const warnings: RequirementLineIssue[] = []
  const requirements: string[] = []
  const seen = new Map<string, number>()
  if (text.length > ENVIRONMENT_LIMITS.requirementsMaxChars) {
    errors.push({
      line: 0,
      text: '',
      message: `Requirements support at most ${ENVIRONMENT_LIMITS.requirementsMaxChars.toLocaleString()} characters (${text.length.toLocaleString()} now).`,
    })
  }
  text.split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) return
    requirements.push(line)
    const message = validateRequirementLine(line)
    if (message) {
      errors.push({ line: index + 1, text: line, message })
      return
    }
    const name = normalizePackageName(line.split(/[\s[=]/)[0] ?? '')
    const firstLine = seen.get(name)
    if (firstLine !== undefined) {
      errors.push({ line: index + 1, text: line, message: `${name} is already pinned on line ${firstLine}.` })
      return
    }
    seen.set(name, index + 1)
    const warning = requirementSizeWarning(line)
    if (warning) warnings.push({ line: index + 1, text: line, message: warning })
  })
  if (requirements.length > ENVIRONMENT_LIMITS.requirementLinesMax) {
    errors.push({
      line: 0,
      text: '',
      message: `Pin at most ${ENVIRONMENT_LIMITS.requirementLinesMax} packages (${requirements.length} now).`,
    })
  }
  return { valid: errors.length === 0, errors, warnings, requirements }
}

export function validateEnvironmentName(name: string): string | null {
  const clean = name.trim()
  if (clean.length < ENVIRONMENT_LIMITS.nameMinLength) return 'Give the environment a name.'
  if (clean.length > ENVIRONMENT_LIMITS.nameMaxLength) {
    return `Environment names support at most ${ENVIRONMENT_LIMITS.nameMaxLength} characters.`
  }
  return null
}

/* ---------- display helpers ---------- */

export const ENVIRONMENT_STATUS_LABELS: Record<EnvironmentStatus, string> = {
  building: 'Building',
  ready: 'Ready',
  failed: 'Failed',
}

/** Only ready environments can back a published project arm; the base always can. */
export function isEnvironmentSelectable(environment: { status: EnvironmentStatus } | null | undefined): boolean {
  return environment?.status === 'ready'
}

export function formatBytes(bytes: number): string {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  if (value < 1_024) return `${Math.round(value)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let scaled = value / 1_024
  let unit = 0
  while (scaled >= 1_024 && unit < units.length - 1) {
    scaled /= 1_024
    unit += 1
  }
  return `${scaled < 10 ? scaled.toFixed(1) : Math.round(scaled)} ${units[unit]}`
}

export function formatComputeSeconds(seconds: number): string {
  const value = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0
  if (value < 60) return `${value} s`
  const minutes = Math.floor(value / 60)
  if (minutes < 60) return `${minutes} min${value % 60 ? ` ${value % 60} s` : ''}`
  const hours = Math.floor(minutes / 60)
  return `${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`
}

export interface QuotaUsage {
  used: number
  limit: number
  /** 0–100, capped; 0 when the limit is unknown. */
  percent: number
  exhausted: boolean
}

export function quotaUsage(used: number, limit: number): QuotaUsage {
  const safeUsed = Number.isFinite(used) && used > 0 ? used : 0
  const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 0
  const percent = safeLimit > 0 ? Math.min(100, Math.round((safeUsed / safeLimit) * 100)) : 0
  return { used: safeUsed, limit: safeLimit, percent, exhausted: safeLimit > 0 && safeUsed >= safeLimit }
}

export const ENVIRONMENT_IN_USE_MESSAGE =
  'This environment cannot be deleted while any experiment references it — archived experiments included (contract C18). Point those experiments at another environment (or the base) or delete them first.'

/** The experiments that keep an environment in use: every status, archived ones included (contract C18). */
export function experimentsUsingEnvironment<T extends { customProjectEnvironmentId: string }>(
  experiments: readonly T[],
  environmentId: string,
): T[] {
  return experiments.filter((experiment) => experiment.customProjectEnvironmentId === environmentId)
}

/**
 * Researcher-facing text for a failed sandbox request (environment build or
 * rebuild, project validation): the executor codes the API forwards, the
 * per-researcher quotas and rate limits. Duck-typed on `{ status, code,
 * message, retryAfterSeconds }` so this module stays free of I/O imports.
 */
export function sandboxRequestErrorMessage(reason: unknown, fallback: string): string {
  if (!reason || typeof reason !== 'object') return fallback
  const { status, code, message, retryAfterSeconds } = reason as {
    status?: unknown
    code?: unknown
    message?: unknown
    retryAfterSeconds?: unknown
  }
  const text = typeof message === 'string' && message ? message : fallback
  const wait = typeof retryAfterSeconds === 'number' && retryAfterSeconds > 0 ? `in ${retryAfterSeconds} s` : 'in a moment'
  switch (code) {
    case EXECUTOR_ERROR_CODES.executorBusy:
      return `The sandbox executor is busy with other builds or runs; try again ${wait}.`
    case EXECUTOR_ERROR_CODES.runtimeUnverified:
      return `The sandbox executor has not yet verified that its sandbox runtime isolates researcher code, so nothing can run on it. Try again ${wait}; if this persists, contact the platform operator.`
    case EXECUTOR_ERROR_CODES.executorUnavailable:
      return `The sandbox executor is unavailable right now (restarting, overloaded or unreachable). ${text}`
    case EXECUTOR_ERROR_CODES.envStorageFull:
      return `${text}`
    case RESEARCH_ERROR_CODES.computeQuotaExceeded:
      return `Your daily compute budget is exhausted; it resets at midnight UTC. ${text}`
    case RESEARCH_ERROR_CODES.rateLimited:
      return `Too many requests in a row; try again ${wait}.`
    default:
      if (status === 429) return `Too many requests in a row; try again ${wait}.`
      return text
  }
}
