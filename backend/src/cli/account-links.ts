// Command-line entry for operators (OPERATIONS.md "Email"): a one-time
// account link printed on stdout instead of emailed — for a server without
// email delivery, or a person whose mailbox never receives the platform's
// emails. Run inside the API image:
//
//   docker compose exec -T api node dist/cli/account-links.js verify-email <email> [--language fr]
//     an email confirmation link (48 hours): opening it confirms the address;
//   docker compose exec -T api node dist/cli/account-links.js reset-password <email> [--language fr]
//     a password reset link (1 hour).
//
// The link works like the emailed one: single use, and the account's earlier
// unused link of the same purpose stops working. Hand it only to the person
// who owns the address, through a channel you trust. Nothing is logged.
// Exit status: 0 printed, 1 error, 2 usage, 3 no such account (or being deleted).

import type { AccountTokenPurpose, ParticipantLanguage } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { accountLinkUrl } from '../modules/auth/account-emails.js';
import { issueAccountToken } from '../modules/auth/account-tokens.js';

const USAGE = 'Usage: account-links.js verify-email|reset-password <email> [--language en|fr|nl|de]';
const COMMANDS: Readonly<Record<string, AccountTokenPurpose>> = {
  'verify-email': 'email_verification',
  'reset-password': 'password_reset',
};
const LANGUAGES: readonly ParticipantLanguage[] = ['en', 'fr', 'nl', 'de'];

async function main(argv: string[]): Promise<number> {
  const [command, email, ...rest] = argv;
  const purpose = command ? COMMANDS[command] : undefined;
  let language: ParticipantLanguage = 'en';
  if (rest.length === 2 && rest[0] === '--language' && LANGUAGES.includes(rest[1] as ParticipantLanguage)) {
    language = rest[1] as ParticipantLanguage;
  } else if (rest.length > 0) {
    console.error(USAGE);
    return 2;
  }
  if (!purpose || !email) {
    console.error(USAGE);
    return 2;
  }
  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() }, select: { id: true } });
  const issued = user ? await issueAccountToken(user.id, purpose, new Date(), { hourlyCap: false }) : { status: 'gone' as const };
  if (issued.status !== 'issued') {
    console.error('account links: no account with this email address (or it is being deleted); nothing was issued');
    return 3;
  }
  console.log(accountLinkUrl(purpose, issued.token, language));
  return 0;
}

main(process.argv.slice(2))
  .then(async (status) => {
    await prisma.$disconnect();
    process.exit(status);
  })
  .catch(async (error: unknown) => {
    console.error(`account links: ${error instanceof Error ? error.message : String(error)}`);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
