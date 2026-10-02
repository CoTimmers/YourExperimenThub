/**
 * A study's completion URL (API-CONTRACT.md "Completion URL"): where a
 * participant who finished the study is sent — usually the recruitment
 * platform's completion link (Prolific: `https://app.prolific.com/submissions/complete?cc=CODE`).
 * Mirrors backend `modules/research/completion-url.ts` (drift-tested by the
 * backend test `research-completion-url.test.ts`): `https://` only, at most
 * 2 000 characters, no user name or password, no whitespace or control
 * character, and only the placeholders `{externalId}` and `{participantId}`,
 * which cannot be part of the host.
 */

export const COMPLETION_URL_MAX_LENGTH = 2_000
export const COMPLETION_URL_PLACEHOLDERS = ['externalId', 'participantId'] as const
export type CompletionUrlPlaceholder = (typeof COMPLETION_URL_PLACEHOLDERS)[number]

/** An example the builder shows (Prolific's completion link). */
export const COMPLETION_URL_EXAMPLE = 'https://app.prolific.com/submissions/complete?cc=YOURCODE'

const PLACEHOLDER = /\{([^{}]*)\}/g
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARACTERS = /[\s\u0000-\u001f\u007f-\u009f]/u

function withPlaceholders(template: string, value: (name: string) => string): string {
  return template.replace(PLACEHOLDER, (_match, name: string) => value(name))
}

/** Why `value` is not an acceptable completion URL, or null ("" — no URL — is acceptable). */
export function completionUrlProblem(value: string): string | null {
  if (value === '') return null
  if (value.length > COMPLETION_URL_MAX_LENGTH) return `must be at most ${COMPLETION_URL_MAX_LENGTH.toLocaleString('en-US')} characters`
  if (FORBIDDEN_CHARACTERS.test(value)) return 'must not contain spaces or control characters'
  for (const [, name] of value.matchAll(PLACEHOLDER)) {
    if (!(COMPLETION_URL_PLACEHOLDERS as readonly string[]).includes(name ?? '')) {
      return `uses an unknown placeholder {${name}}: use {externalId} or {participantId}`
    }
  }
  if (/[{}]/.test(withPlaceholders(value, () => ''))) return 'has a { or } that is not part of a placeholder'
  if (!/^https:\/\//i.test(value)) return 'must start with https://'
  let first: URL
  let second: URL
  try {
    first = new URL(withPlaceholders(value, () => 'x'))
    second = new URL(withPlaceholders(value, () => 'y'))
  } catch {
    return 'is not a valid URL'
  }
  if (first.protocol !== 'https:' || !first.hostname) return 'must start with https://'
  if (first.username || first.password) return 'must not contain a user name or password'
  if (first.host !== second.host) return 'cannot use a placeholder in the host name'
  return null
}

/**
 * The address a participant is sent to: the placeholders replaced by their
 * values, URL-encoded (`encodeURIComponent`). Null without a URL or with one
 * the rules refuse. The server does this for participants (it hands them
 * their link only once their study is completed; backend
 * `completion-url.ts`, drift-tested); here it is the builder's example.
 */
export function completionRedirectUrl(
  template: string,
  values: Readonly<Record<CompletionUrlPlaceholder, string>>,
): string | null {
  if (!template || completionUrlProblem(template)) return null
  return withPlaceholders(template, (name) => encodeURIComponent(values[name as CompletionUrlPlaceholder] ?? ''))
}

/** The host name shown on the button ("Return to app.prolific.com"). */
export function completionUrlHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/**
 * Leaving the platform for the completion URL: `assign` is
 * `window.location.assign`, `delayMs` the automatic redirect's delay on the
 * "Study complete" screen (cancelable). Tests replace both.
 */
export const completionNavigation = {
  assign: (url: string): void => window.location.assign(url),
  delayMs: 5_000,
}
