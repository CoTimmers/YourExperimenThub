import { z } from 'zod';
import { TERMS_VERSION_MAX_LENGTH } from './terms.js';

// The self-service account routes (API-CONTRACT.md "Account"): contact
// consent, personal-data export and account deletion. The web app mirrors
// these constants in frontend/src/lib/accountContract.ts (drift-tested).

/**
 * What a deleted participant account's study data becomes: `withdraw` deletes
 * it everywhere; `anonymize` keeps it in the studies, unlinked, under fresh
 * random identifiers. Native enum `DeletionChoice`.
 */
export const DELETION_CHOICES = ['withdraw', 'anonymize'] as const;
export type DeletionChoiceValue = typeof DELETION_CHOICES[number];

/** `format` / `version` of the personal-data export (`GET /account/export`). */
export const PERSONAL_DATA_EXPORT_FORMAT = 'yourexperimenthub-personal-data';
export const PERSONAL_DATA_EXPORT_VERSION = 1;

/** Error codes the account routes answer with (besides the generic ones). */
export const ACCOUNT_ERROR_CODES = {
  // `DELETE /account`: the password does not match (403, nothing changes).
  invalidPassword: 'INVALID_PASSWORD',
} as const;

/** `PATCH /account`: participants' "may contact me again for future studies". */
export const UpdateAccountSchema = z.object({
  contactAgain: z.boolean(),
}).strict();

/**
 * `DELETE /account`: the current password (re-authentication) and, for a
 * participant account, the explicit choice for their study data. A researcher
 * account's studies are deleted: it sends no choice.
 */
export const DeleteAccountSchema = z.object({
  password: z.string().min(1).max(128),
  choice: z.enum(DELETION_CHOICES).optional(),
}).strict();

/**
 * The Terms of Use version a person accepts (registration's required box,
 * `POST /account/terms`): the version their page showed. Another version than
 * the one in force is `409 TERMS_CHANGED` (the routes check it).
 */
export const TermsVersionSchema = z
  .string({ error: (issue) => issue.input === undefined ? 'Accept the Terms of Use' : undefined })
  .trim()
  .min(1, 'Accept the Terms of Use')
  .max(TERMS_VERSION_MAX_LENGTH);

/** `POST /account/terms`: accepting the Terms of Use in force. */
export const AcceptTermsSchema = z.object({
  version: TermsVersionSchema,
}).strict();
