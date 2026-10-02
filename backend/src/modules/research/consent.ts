import { createHash } from 'node:crypto';

// Informed consent (API-CONTRACT.md "Informed consent"): a study's consent
// text is the researcher's plain text; a participant agrees to it before the
// first join, and the participant row keeps when and to which text (its
// SHA-256). The structural lock freezes the text once data collection started,
// so every participant of a study agreed to the same text.

/** SHA-256 (hex) of a consent text; "" for a study without one (no consent step). */
export function consentTextHash(text: string): string {
  return text ? createHash('sha256').update(text, 'utf8').digest('hex') : '';
}

/** The consent a first join records: nothing for a study without consent text. */
export function recordedConsent(text: string, at: Date): { consentedAt: Date | null; consentTextHash: string } {
  const hash = consentTextHash(text);
  return hash ? { consentedAt: at, consentTextHash: hash } : { consentedAt: null, consentTextHash: '' };
}
