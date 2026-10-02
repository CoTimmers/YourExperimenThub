import type { AccountTokenPurpose, ParticipantLanguage } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { config, isTest } from '../../config.js';
import { emailDeliveryConfigured, platformHost, sendEmail } from '../../lib/email.js';
import { prisma } from '../../lib/prisma.js';
import { accountEmailContent, passwordChangedEmailContent } from './account-email-content.js';
import { issueAccountToken, type IssuedAccountToken } from './account-tokens.js';

/*
 * Sending the account links (API-CONTRACT.md "Auth"): a password reset or an
 * email confirmation, through the email provider — and, after a password
 * change or reset, a notice without a link (`notifyPasswordChanged`).
 * Without a provider, a development or test server prints the link on the
 * API's standard output instead, marked dev-only; a production server has
 * no way to deliver them, so both features are unavailable there (`503
 * EMAIL_DELIVERY_UNAVAILABLE`) and the API warns at startup (config.ts). A
 * token or link never reaches the API's structured log: the scrubber masks
 * fragments (lib/logging.ts), and the dev-only lines bypass the logger on
 * purpose and exist only outside production.
 */

export type AccountEmailDelivery = 'provider' | 'dev-log' | 'unavailable';

/** How account links reach their owner on this server. */
export function accountEmailDelivery(
  settings: Pick<typeof config, 'NODE_ENV' | 'RESEND_API_KEY'> = config,
): AccountEmailDelivery {
  if (settings.RESEND_API_KEY) return 'provider';
  return settings.NODE_ENV === 'production' ? 'unavailable' : 'dev-log';
}

/** Password reset and email confirmation links can be sent (GET /capabilities `accountEmails`). */
export function accountEmailsAvailable(): boolean {
  return accountEmailDelivery() !== 'unavailable';
}

/**
 * `${PUBLIC_APP_URL}/reset-password[?lang=xx]#<token>` or `…/verify-email…`.
 * The token travels in the fragment, so it never reaches a server or proxy
 * log, nor a Referer; the web app strips it from the address bar.
 */
export function accountLinkUrl(purpose: AccountTokenPurpose, token: string, language: ParticipantLanguage = 'en'): string {
  const url = new URL(purpose === 'password_reset' ? '/reset-password' : '/verify-email', config.PUBLIC_APP_URL);
  if (language !== 'en') url.searchParams.set('lang', language);
  url.hash = token;
  return url.toString();
}

export interface DevEmailLink {
  to: string;
  purpose: AccountTokenPurpose;
  url: string;
}

/**
 * The dev-only output of a server without email delivery outside production:
 * `write` prints on standard output in development (tests replace it), and
 * `recent` keeps this process's last links (the tests read them).
 */
export const devEmailLinks = {
  recent: [] as DevEmailLink[],
  write: (text: string): void => {
    if (!isTest) process.stdout.write(text);
  },
};
const DEV_LINKS_KEPT = 100;

/** The lines a development server prints instead of sending an account email. */
export function devEmailLinkLines(link: DevEmailLink): string {
  const what = link.purpose === 'password_reset' ? 'password reset' : 'email confirmation';
  return `[dev-only] Email delivery is not configured: the ${what} email to ${link.to} was not sent. `
    + 'Open its link instead (a production server never prints it):\n'
    + `[dev-only] ${link.url}\n`;
}

// Sends that outlived their request; drained on shutdown and by the tests.
const inFlight = new Set<Promise<void>>();

/** Resolves once every account email this process started has been handed over (or failed). */
export async function waitForAccountEmails(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}

function track(work: Promise<void>): void {
  inFlight.add(work);
  void work.finally(() => inFlight.delete(work));
}

async function deliver(
  input: { to: string; purpose: AccountTokenPurpose; token: string; language: ParticipantLanguage },
  logger: FastifyBaseLogger | undefined,
): Promise<void> {
  const url = accountLinkUrl(input.purpose, input.token, input.language);
  if (emailDeliveryConfigured()) {
    await sendEmail({ to: input.to, ...accountEmailContent({ purpose: input.purpose, language: input.language, host: platformHost(), url }) });
    return;
  }
  if (config.NODE_ENV === 'production') {
    // Unreachable through the routes (they check first); never print a link in production.
    logger?.warn({ purpose: input.purpose }, 'account email not sent: email delivery is not configured');
    return;
  }
  const link = { to: input.to, purpose: input.purpose, url };
  devEmailLinks.recent.push(link);
  if (devEmailLinks.recent.length > DEV_LINKS_KEPT) devEmailLinks.recent.shift();
  devEmailLinks.write(devEmailLinkLines(link));
}

/**
 * Issues a token of `purpose` for the account and emails its link in the
 * background (the request does not wait for the provider). The result says
 * whether a link was issued.
 */
export async function sendAccountLink(
  input: { userId: string; email: string; purpose: AccountTokenPurpose; language: ParticipantLanguage },
  logger?: FastifyBaseLogger,
): Promise<Exclude<IssuedAccountToken, { status: 'issued' }> | { status: 'issued' }> {
  const issued = await issueAccountToken(input.userId, input.purpose);
  if (issued.status !== 'issued') return issued;
  track(deliver({ to: input.email, purpose: input.purpose, token: issued.token, language: input.language }, logger).catch((err: unknown) => {
    logger?.warn({ err, userId: input.userId, purpose: input.purpose }, 'account email delivery failed');
  }));
  return { status: 'issued' };
}

/**
 * The notices this process printed instead of sending them (a development or
 * test server without email delivery; the tests read them).
 */
export const devEmailNotices = {
  recent: [] as Array<{ to: string; subject: string; text: string }>,
};

/**
 * "Your password was changed" (after `PATCH /auth/password` or a reset), in
 * the background: no link, no token — if it was not the account's owner,
 * they choose a new password with "Forgot your password?" and contact the
 * operator (PRIVACY_CONTACT_EMAIL, when configured). A server without email
 * delivery sends nothing (development prints a dev-only line).
 */
export function notifyPasswordChanged(
  input: { userId: string; email: string; language: ParticipantLanguage },
  logger?: FastifyBaseLogger,
): void {
  const content = passwordChangedEmailContent({ language: input.language, host: platformHost(), contact: config.PRIVACY_CONTACT_EMAIL });
  track((async () => {
    if (emailDeliveryConfigured()) {
      await sendEmail({ to: input.email, ...content });
      return;
    }
    if (config.NODE_ENV === 'production') return;
    devEmailNotices.recent.push({ to: input.email, subject: content.subject, text: content.text });
    if (devEmailNotices.recent.length > DEV_LINKS_KEPT) devEmailNotices.recent.shift();
    devEmailLinks.write(`[dev-only] Email delivery is not configured: the "${content.subject}" email to ${input.email} was not sent.\n`);
  })().catch((err: unknown) => {
    logger?.warn({ err, userId: input.userId }, 'password change notice delivery failed');
  }));
}

/**
 * `POST /auth/password/forgot` after its answer: the same `202` whatever the
 * address, so the lookup, the token and the email all happen in the
 * background — no answer and no timing tells whether an account exists. An
 * unknown address, an account being deleted or an account past its hourly cap
 * (account-tokens.ts) get nothing.
 */
export function requestPasswordReset(email: string, language: ParticipantLanguage, logger?: FastifyBaseLogger): void {
  track((async () => {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, deletionRequestedAt: true } });
    if (!user || user.deletionRequestedAt) return;
    await sendAccountLink({ userId: user.id, email: user.email, purpose: 'password_reset', language }, logger);
  })().catch((err: unknown) => {
    logger?.warn({ err }, 'password reset request failed');
  }));
}
