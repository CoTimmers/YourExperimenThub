/**
 * The account routes (API-CONTRACT.md "Account"): contact consent, the
 * personal-data export and self-service deletion. Mirrors backend
 * `modules/account/schemas.ts` (drift-tested by the backend test
 * `account-contract.test.ts`).
 */

/**
 * A participant deleting their account chooses what happens to their study
 * data: `withdraw` deletes it everywhere; `anonymize` keeps it in the studies,
 * unlinked from them (fresh random identifiers, no account, no recruitment id,
 * no profile, no contact consent). Researcher accounts send no choice: their
 * studies are deleted with them.
 */
export const DELETION_CHOICES = ['withdraw', 'anonymize'] as const
export type DeletionChoice = (typeof DELETION_CHOICES)[number]

/** `format` / `version` of the personal-data export (`GET /account/export`). */
export const PERSONAL_DATA_EXPORT_FORMAT = 'yourexperimenthub-personal-data'
export const PERSONAL_DATA_EXPORT_VERSION = 1

export const ACCOUNT_ERROR_CODES = {
  /** 403 on `DELETE /account`: the password does not match (nothing changed). */
  invalidPassword: 'INVALID_PASSWORD',
} as const

/** `DELETE /account` body limits (the password field of the confirmation). */
export const ACCOUNT_LIMITS = {
  passwordMaxLength: 128,
} as const

/** `GET /account/deletion-preview`: what a deletion removes (researchers confirm with these counts). */
export interface AccountDeletionPreview {
  accountType: 'researcher' | 'participant'
  participation: { studies: number; interactions: number; questionnaireResponses: number }
  platform: {
    comments: number
    commentLikes: number
    reactions: number
    subscriptions: number
    watchHistory: number
    videos: number
    videoBytes: number
  }
  invitations: number
  research: {
    studies: number
    publishedStudies: number
    sharedDatasets: number
    participants: number
    interactions: number
    questionnaireResponses: number
    activeSyntheticRuns: number
    environments: number
    publishedAlgorithms: number
  } | null
}
