import { config } from '../config.js';

/*
 * The platform's email provider (Resend, the only one): participant
 * invitations (modules/research/invitations.ts) and the account links —
 * password reset and email confirmation (modules/auth/account-emails.ts).
 * Every email has a fixed subject and the platform's sender (EMAIL_FROM); the
 * callers build the plain-text and HTML parts (HTML-escaped).
 */

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** A call to the provider that takes longer than this fails. */
const SEND_TIMEOUT_MS = 20_000;

export function emailDeliveryConfigured(): boolean {
  return Boolean(config.RESEND_API_KEY);
}

/** The provider's request body: the platform's sender, one recipient. */
export function providerPayload(message: EmailMessage) {
  return {
    from: config.EMAIL_FROM,
    to: [message.to],
    subject: message.subject,
    text: message.text,
    html: message.html,
  };
}

/** Hands one email to the provider; throws when it does not accept it. */
export async function sendEmail(message: EmailMessage): Promise<void> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(providerPayload(message)),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Email provider returned ${response.status}: ${detail}`);
  }
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/** The host people see in an email: operator configuration (PUBLIC_APP_URL), never user input. */
export function platformHost(): string {
  try {
    return new URL(config.PUBLIC_APP_URL).host;
  } catch {
    return 'the study platform';
  }
}
