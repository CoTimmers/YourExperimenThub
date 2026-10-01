// A study's completion URL (API-CONTRACT.md "Completion URL"): where the web
// app sends a participant who finished the study — typically the recruitment
// platform's completion link (Prolific: `https://app.prolific.com/submissions/complete?cc=CODE`).
// `https://` only, at most MAX_COMPLETION_URL_LENGTH characters, no user name
// or password, no whitespace or control character, and only the placeholders
// below, which the web app replaces with the participant's values
// (URL-encoded) and which cannot be part of the host. The web app checks the
// same rules (frontend `lib/completionUrl.ts`, drift-tested).

export const MAX_COMPLETION_URL_LENGTH = 2_000;
export const COMPLETION_URL_PLACEHOLDERS = ['externalId', 'participantId'] as const;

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
