import { createHmac } from 'node:crypto';
import { config } from '../../config.js';

// Server-derived research identities (API-CONTRACT.md "Participant identity")
// are keyed digests: a participant id derived from an account id (open-code
// studies) or from an invitee's email (invitation studies) cannot be
// recomputed by someone who knows that account id or email — a researcher, or
// anyone reading public comment author ids — so the id alone links a row to
// no person. The key is derived from the server secret; stored ids never
// change (a rotated secret only affects participants who join afterwards).

const participantIdKey = () =>
  createHmac('sha256', config.JWT_SECRET).update('research-participant-ids-v1').digest();

/** 20 hex characters of HMAC(key, `<kind>:<experimentId>:<value>`). */
export function participantIdDigest(kind: 'account' | 'invitation', experimentId: string, value: string): string {
  return createHmac('sha256', participantIdKey()).update(`${kind}:${experimentId}:${value}`).digest('hex').slice(0, 20);
}
