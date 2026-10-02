// A study's completion URL (API-CONTRACT.md "Completion URL"): where the web
// app sends a participant who finished the study — typically the recruitment
// platform's completion link (Prolific: `https://app.prolific.com/submissions/complete?cc=CODE`).
// `https://` only, at most MAX_COMPLETION_URL_LENGTH characters, no user name
// or password, no whitespace or control character, and only the placeholders
// below, which are replaced with the participant's values (URL-encoded) and
// which cannot be part of the host. The web app checks the same rules
// (frontend `lib/completionUrl.ts`, drift-tested).
//
// The URL usually carries the recruitment platform's completion code: it is
// a credential. Participants never see the template; their own link, with
// the placeholders filled in, is only in the progress answers once the
// server counts their study as completed (`participantCompletionUrl`).

export const MAX_COMPLETION_URL_LENGTH = 2_000;
export const COMPLETION_URL_PLACEHOLDERS = ['externalId', 'participantId'] as const;

export type CompletionUrlPlaceholder = (typeof COMPLETION_URL_PLACEHOLDERS)[number];

const PLACEHOLDER = /\{([^{}]*)\}/g;

function withPlaceholders(template: string, value: string): string {
  return template.replace(PLACEHOLDER, () => value);
}

/** Why `value` is not an acceptable completion URL, or null ("" — no URL — is acceptable). */
export function completionUrlProblem(value: string): string | null {
  if (value === '') return null;
  if (value.length > MAX_COMPLETION_URL_LENGTH) return `must be at most ${MAX_COMPLETION_URL_LENGTH} characters`;
  if (/[\s\u0000-\u001f\u007f-\u009f]/u.test(value)) return 'must not contain spaces or control characters';
  for (const [, name] of value.matchAll(PLACEHOLDER)) {
    if (!(COMPLETION_URL_PLACEHOLDERS as readonly string[]).includes(name ?? '')) {
      return `unknown placeholder {${name}}: use {externalId} or {participantId}`;
    }
  }
  if (/[{}]/.test(withPlaceholders(value, ''))) return 'has a { or } that is not part of a placeholder';
  if (!/^https:\/\//i.test(value)) return 'must start with https://';
  let first: URL;
  let second: URL;
  try {
    first = new URL(withPlaceholders(value, 'x'));
    second = new URL(withPlaceholders(value, 'y'));
  } catch {
    return 'is not a valid URL';
  }
  if (first.protocol !== 'https:' || !first.hostname) return 'must start with https://';
  if (first.username || first.password) return 'must not contain a user name or password';
  if (first.host !== second.host) return 'placeholders cannot be part of the host name';
  return null;
}

/**
 * The address a participant is sent to: the placeholders replaced by their
 * values, URL-encoded (`encodeURIComponent`); "" without a URL or with one
 * the rules refuse. The web app's `completionRedirectUrl` (the builder's
 * example) does the same (drift-tested).
 */
export function completionRedirectUrl(template: string, values: Readonly<Record<CompletionUrlPlaceholder, string>>): string {
  if (!template || completionUrlProblem(template)) return '';
  return template.replace(PLACEHOLDER, (_match, name: string) => encodeURIComponent(values[name as CompletionUrlPlaceholder] ?? ''));
}

/**
 * `completionUrl` of a progress answer (`GET …/progress`, the assignment):
 * the participant's own completion link once the server counts their study
 * as completed, "" before (and without a URL).
 */
export function participantCompletionUrl(
  template: string,
  progress: { completed: boolean },
  participant: { externalId: string; participantId: string },
): string {
  if (!progress.completed) return '';
  return completionRedirectUrl(template, { externalId: participant.externalId, participantId: participant.participantId });
}
