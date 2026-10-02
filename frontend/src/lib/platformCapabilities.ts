/**
 * `GET /capabilities` (public, read before anyone signs in): what this server
 * offers, so the navigation shows only what works here. Operator
 * configuration only. Pure; the loader is `usePlatformCapabilities.ts`.
 * Mirrors backend `modules/capabilities/routes.ts` (drift-tested by the
 * backend test `platform-capabilities.test.ts`).
 */
export interface PlatformCapabilities {
  /**
   * `POST /videos` is accepted (`VIDEO_UPLOADS_ENABLED`, off by default).
   * Otherwise Upload and Studio are hidden, a direct visit explains it, and
   * the API answers `403 UPLOADS_DISABLED`; stored videos stay playable.
   */
  videoUploads: boolean
  /**
   * Password reset and email confirmation links can be sent (email delivery
   * configured; development servers print them). Otherwise "Forgot password?"
   * is hidden and the routes answer `503 EMAIL_DELIVERY_UNAVAILABLE`.
   */
  accountEmails: boolean
  /**
   * Researchers confirm their email address before creating or publishing
   * studies, sending invitations, uploading videos and building environments
   * (`403 EMAIL_NOT_VERIFIED` until then; the web app shows a banner).
   */
  emailVerificationRequired: boolean
  /** Who runs this installation, for the privacy notice (`''` when the operator did not say). */
  privacy: PrivacyOperator
  /**
   * reCAPTCHA v3 site key (`''`: off). On, registration and "Forgot your
   * password?" load Google's script and send its token (`lib/recaptcha.ts`).
   */
  recaptchaSiteKey: string
  /**
   * Google Analytics 4 measurement ID (`''`: off). On, the public and
   * researcher pages ask for consent and measure only after it, never in
   * studies or for participants (`components/AnalyticsConsent.tsx`).
   */
  gaMeasurementId: string
  /** The Terms of Use in force and how the operator names their law and courts (`/terms`). */
  terms: TermsSettings
}

/**
 * `terms.version`: the Terms of Use version in force on the server (this
 * build shows `TERMS_VERSION` plus the optional services the server runs,
 * `termsVersionFor`); `governingLaw` and `jurisdiction`: as the
 * operator names them (`TERMS_GOVERNING_LAW`, `TERMS_JURISDICTION`), `''`
 * when not configured — the page then uses its generic wording.
 */
export interface TermsSettings {
  version: string
  governingLaw: string
  jurisdiction: string
}

/**
 * `PRIVACY_OPERATOR_NAME`, `PRIVACY_CONTACT_EMAIL` and `PRIVACY_POLICY_URL`
 * (the operator's own full policy, linked from the notice), how long backups
 * keep data (`PRIVACY_BACKUP_RETENTION_DAYS`) and how long server logs are
 * kept (`PRIVACY_LOG_RETENTION_DAYS`). A retention is `null` until the server
 * said (or, for logs, when the operator states none): the notice then falls
 * back to "the operator's retention rules".
 */
export interface PrivacyOperator {
  operatorName: string
  contactEmail: string
  policyUrl: string
  backupRetentionDays: number | null
  logRetentionDays: number | null
}

/** Error code of `POST /videos` on a server with uploads disabled (403). */
export const UPLOADS_DISABLED_CODE = 'UPLOADS_DISABLED'

export const EMPTY_PRIVACY_OPERATOR: PrivacyOperator = { operatorName: '', contactEmail: '', policyUrl: '', backupRetentionDays: null, logRetentionDays: null }

export const EMPTY_TERMS_SETTINGS: TermsSettings = { version: '', governingLaw: '', jurisdiction: '' }

/** What the web app assumes until the server answered (or when it could not be reached): nothing optional. */
export const DEFAULT_PLATFORM_CAPABILITIES: PlatformCapabilities = {
  videoUploads: false,
  accountEmails: false,
  // The server's default: a researcher's unconfirmed address is reported as such until the server says otherwise.
  emailVerificationRequired: true,
  privacy: EMPTY_PRIVACY_OPERATOR,
  recaptchaSiteKey: '',
  gaMeasurementId: '',
  terms: EMPTY_TERMS_SETTINGS,
}

/** The shapes the server validates (`config.ts`); anything else reads as off. */
const RECAPTCHA_SITE_KEY_PATTERN = /^[A-Za-z0-9_-]{20,100}$/
const GA_MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9]{4,20}$/

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Whole days in the server's range (1–3650), else unknown. */
function retentionDays(days: unknown): number | null {
  return typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 3650 ? days : null
}

function normalizePrivacyOperator(value: unknown): PrivacyOperator {
  if (!value || typeof value !== 'object') return EMPTY_PRIVACY_OPERATOR
  const candidate = value as Partial<Record<keyof PrivacyOperator, unknown>>
  const policyUrl = text(candidate.policyUrl)
  return {
    operatorName: text(candidate.operatorName),
    contactEmail: text(candidate.contactEmail),
    // Only a web page is linked (never a javascript: or data: URL).
    policyUrl: /^https?:\/\//i.test(policyUrl) ? policyUrl : '',
    backupRetentionDays: retentionDays(candidate.backupRetentionDays),
    logRetentionDays: retentionDays(candidate.logRetentionDays),
  }
}

function normalizeTermsSettings(value: unknown): TermsSettings {
  if (!value || typeof value !== 'object') return EMPTY_TERMS_SETTINGS
  const candidate = value as Partial<Record<keyof TermsSettings, unknown>>
  return {
    version: text(candidate.version),
    governingLaw: text(candidate.governingLaw),
    jurisdiction: text(candidate.jurisdiction),
  }
}

/** Field by field: anything but an exact `true` reads as unavailable (and only an exact `false` turns the email requirement off). */
export function normalizePlatformCapabilities(value: unknown): PlatformCapabilities {
  if (!value || typeof value !== 'object') return DEFAULT_PLATFORM_CAPABILITIES
  const candidate = value as Partial<Record<keyof PlatformCapabilities, unknown>>
  return {
    videoUploads: candidate.videoUploads === true,
    accountEmails: candidate.accountEmails === true,
    emailVerificationRequired: candidate.emailVerificationRequired !== false,
    privacy: normalizePrivacyOperator(candidate.privacy),
    recaptchaSiteKey: RECAPTCHA_SITE_KEY_PATTERN.test(text(candidate.recaptchaSiteKey)) ? text(candidate.recaptchaSiteKey) : '',
    gaMeasurementId: GA_MEASUREMENT_ID_PATTERN.test(text(candidate.gaMeasurementId)) ? text(candidate.gaMeasurementId) : '',
    terms: normalizeTermsSettings(candidate.terms),
  }
}
