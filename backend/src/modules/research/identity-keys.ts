import { createHmac } from 'node:crypto';
import { dataKey } from '../../lib/data-keys.js';

// Server-derived research identities (API-CONTRACT.md "Participant identity")
// are keyed digests: a participant id derived from an account id (open-code
// studies) or from an invitee's email (invitation studies) cannot be
// recomputed by someone who knows that account id or email — a researcher, or
// anyone reading public comment author ids — so the id alone links a row to
// no person. The key is derived from DATA_KEY_SECRET (lib/data-keys.ts), never
// from the session secret; stored ids never change.

const participantIdKey = () => dataKey('research-participant-ids-v1');

/** 20 hex characters of HMAC(key, `<kind>:<experimentId>:<value>`). */
export function participantIdDigest(kind: 'account' | 'invitation', experimentId: string, value: string): string {
  return createHmac('sha256', participantIdKey()).update(`${kind}:${experimentId}:${value}`).digest('hex').slice(0, 20);
}
