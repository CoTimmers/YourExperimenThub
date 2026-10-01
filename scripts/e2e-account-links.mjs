// One-time account links for the end-to-end journeys (scripts/e2e-*.mjs):
// email confirmation and password reset (API-CONTRACT.md "Auth").
//
// These scripts cannot read a mailbox, and a production server never prints a
// link. So the link is issued by the operator's command inside the API image,
// which prints it instead of emailing it — the same single-use link the person
// would receive:
//
//   docker compose exec -T api node dist/cli/account-links.js verify-email <email>
//
// Run the scripts from the repository root of the stack (COMPOSE_FILE and
// COMPOSE_PROJECT_NAME select it, as for any `docker compose` command), or
// set E2E_ACCOUNT_LINKS_CMD to another command that takes the same arguments,
// e.g. against a development API:
//   E2E_ACCOUNT_LINKS_CMD="node --env-file=backend/.env --import ./backend/node_modules/tsx/dist/loader.mjs backend/src/cli/account-links.ts"

import { execFile } from 'node:child_process';

const DEFAULT_COMMAND = 'docker compose exec -T api node dist/cli/account-links.js';
const ACCOUNT_LINKS_COMMAND = (process.env.E2E_ACCOUNT_LINKS_CMD ?? DEFAULT_COMMAND).trim().split(/\s+/);

/** The link the operator command prints for `email` (`verify-email` or `reset-password`). */
export function accountLink(kind, email) {
  const [command, ...args] = ACCOUNT_LINKS_COMMAND;
  return new Promise((resolve, reject) => {
    execFile(command, [...args, kind, email], { timeout: 60_000 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${ACCOUNT_LINKS_COMMAND.join(' ')} ${kind}: ${String(stderr || error.message).trim().slice(0, 400)}`
          + ' (run from the stack\'s directory, or set E2E_ACCOUNT_LINKS_CMD)'));
        return;
      }
      const url = stdout.trim().split('\n').at(-1) ?? '';
      try {
        resolve(new URL(url));
      } catch {
        reject(new Error(`${kind}: the command printed no link (${stdout.trim().slice(0, 200)})`));
      }
    });
  });
}

/** The token of a link (its URL fragment, which the web app reads). */
export const linkToken = (url) => url.hash.slice(1);

// The administrator role (OPERATIONS.md "Administrators") is granted the same
// way, by the operator's command in the API image; E2E_ADMIN_CMD overrides it
// like E2E_ACCOUNT_LINKS_CMD (e.g. `... backend/src/cli/admin.ts`).
const ADMIN_COMMAND = (process.env.E2E_ADMIN_CMD ?? 'docker compose exec -T api node dist/cli/admin.js').trim().split(/\s+/);

/** Runs `admin.js grant|revoke <email>` (or `list`); resolves with its output. */
export function adminCommand(...commandArgs) {
  const [command, ...args] = ADMIN_COMMAND;
  return new Promise((resolve, reject) => {
    execFile(command, [...args, ...commandArgs], { timeout: 60_000 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${ADMIN_COMMAND.join(' ')} ${commandArgs[0]}: ${String(stderr || error.message).trim().slice(0, 400)}`
          + ' (run from the stack\'s directory, or set E2E_ADMIN_CMD)'));
        return;
      }
      resolve(stdout);
    });
  });
}
