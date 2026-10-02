// The version of the Terms of Use in force on this server: the text's
// version (terms.ts) plus the optional Google services the configuration
// enables. Read at call time, so the configuration decides.

import { config } from '../../config.js';
import { termsVersionFor, type TermsServices } from './terms.js';

/** The optional services this server runs (README.md "Optional Google services"). */
export function termsServices(): TermsServices {
  return {
    recaptcha: Boolean(config.RECAPTCHA_SITE_KEY && config.RECAPTCHA_SECRET_KEY),
    analytics: Boolean(config.GA_MEASUREMENT_ID),
  };
}

/** The version of the Terms of Use in force (`GET /capabilities` → `terms.version`). */
export function termsVersionInForce(): string {
  return termsVersionFor(termsServices());
}

/** Whether an account's accepted version is the one in force. */
export function termsAccepted(acceptedVersion: string | null | undefined): boolean {
  return acceptedVersion === termsVersionInForce();
}
