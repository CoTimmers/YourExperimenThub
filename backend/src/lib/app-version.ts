import { readFileSync } from 'node:fs';

// What exports name as the software that produced them (study export `meta`):
// the backend package version and, when the image was built with it, the git
// commit (`APP_COMMIT`, a build argument of backend/Dockerfile:
// `APP_COMMIT=$(git rev-parse --short HEAD) docker compose build`).

function packageVersion(): string {
  try {
    // src/lib and dist/lib both sit two levels below the package root.
    const raw = readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
    const version = (JSON.parse(raw) as { version?: unknown }).version;
    return typeof version === 'string' ? version : '';
  } catch {
    return '';
  }
}

const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;

export const APP_VERSION = {
  version: packageVersion(),
  /** Git commit the image was built from; "" when unknown. */
  commit: COMMIT_PATTERN.test(process.env.APP_COMMIT?.trim() ?? '') ? process.env.APP_COMMIT!.trim() : '',
} as const;
