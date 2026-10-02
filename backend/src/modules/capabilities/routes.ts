import type { FastifyInstance } from 'fastify';
import { config } from '../../config.js';
import { TERMS_VERSION } from '../account/terms.js';
import { accountEmailsAvailable } from '../auth/account-emails.js';

/**
 * What this server offers, so the web app can adapt its navigation before
 * anyone signs in (API-CONTRACT.md "Capabilities"). Public: operator
 * configuration only, never anything about accounts or content.
 * Researcher-only integrations are `GET /research/capabilities`.
 */
export function platformCapabilities() {
  return {
    // POST /videos is accepted (VIDEO_UPLOADS_ENABLED). False: the route
    // answers 403 UPLOADS_DISABLED and the web app hides Upload and Studio;
    // stored videos stay playable either way.
    videoUploads: config.VIDEO_UPLOADS_ENABLED,
    // Password reset and email confirmation links can be sent (email delivery
    // configured; development servers print them). False: the web app hides
    // "Forgot password?" and the routes answer 503 EMAIL_DELIVERY_UNAVAILABLE.
    accountEmails: accountEmailsAvailable(),
    // Researchers confirm their address before research actions
    // (EMAIL_VERIFICATION_REQUIRED, on by default): 403 EMAIL_NOT_VERIFIED
    // until then, and the web app shows a banner.
    emailVerificationRequired: config.EMAIL_VERIFICATION_REQUIRED,
    // Who runs this installation and how to reach them about personal data,
    // for the privacy notice (/privacy); "" when the operator did not say.
    // `policyUrl`: the operator's own full privacy policy, linked by the notice.
    // `backupRetentionDays`: the longest time a backup keeps data (deleted
    // data included), stated by the notice (PRIVACY_BACKUP_RETENTION_DAYS).
    // `logRetentionDays`: the longest time server logs are kept
    // (PRIVACY_LOG_RETENTION_DAYS); null when the operator did not state one.
    privacy: {
      operatorName: config.PRIVACY_OPERATOR_NAME,
      contactEmail: config.PRIVACY_CONTACT_EMAIL,
      policyUrl: config.PRIVACY_POLICY_URL,
      backupRetentionDays: config.PRIVACY_BACKUP_RETENTION_DAYS,
      logRetentionDays: config.PRIVACY_LOG_RETENTION_DAYS,
    },
    // The Terms of Use (/terms): the version in force (an account that
    // accepted another one must accept it before any change, 403
    // TERMS_NOT_ACCEPTED), the governing law and the competent courts as the
    // operator names them ("" when not configured).
    terms: {
      version: TERMS_VERSION,
      governingLaw: config.TERMS_GOVERNING_LAW,
      jurisdiction: config.TERMS_JURISDICTION,
    },
  };
}

export type PlatformCapabilities = ReturnType<typeof platformCapabilities>;

export default async function capabilityRoutes(app: FastifyInstance) {
  app.get('/capabilities', async () => platformCapabilities());
}
