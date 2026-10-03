import { AccountTokenPurpose, ParticipantLanguage } from '@prisma/client';
import { z } from 'zod';

// The account-link routes (API-CONTRACT.md "Auth"): password reset and email
// confirmation. The web app mirrors the error codes in
// frontend/src/lib/accountLinks.ts (drift-tested by the backend test
// `account-links.test.ts`). A leaf module — lib/authz.ts imports it — so no
// research imports here.

/** Error codes of the auth routes and of the actions that need a confirmed address (besides the generic ones). */
export const AUTH_ERROR_CODES = {
  // 403 on creating or publishing a study, sending invitations, uploading a
  // video, building a Python environment: the address is not confirmed yet.
  emailNotVerified: 'EMAIL_NOT_VERIFIED',
  // 503 on POST /auth/password/forgot and POST /auth/email/verification: this
  // server cannot send email (production without RESEND_API_KEY).
  emailDeliveryUnavailable: 'EMAIL_DELIVERY_UNAVAILABLE',
  // 400 on POST /auth/password/reset, POST /auth/email/verify and POST
  // /auth/account-links/check: the link is unknown, already used, replaced by
  // a newer one, or expired.
  invalidToken: 'INVALID_TOKEN',
  // 403 on POST /auth/login with the right password: an administrator
  // suspended the account (API-CONTRACT.md "Administration").
  accountSuspended: 'ACCOUNT_SUSPENDED',
  // 400 on POST /auth/register and POST /auth/password/forgot when reCAPTCHA
  // is on (lib/recaptcha.ts): no token, or Google did not vouch for it.
  captchaFailed: 'CAPTCHA_FAILED',
  // 503 on POST /auth/register when reCAPTCHA is on and Google cannot be
  // asked (registration fails closed; "Forgot your password?" goes on).
  captchaUnavailable: 'CAPTCHA_UNAVAILABLE',
} as const;

export const EmailSchema = z.string().trim().toLowerCase().email().max(254);
/** Every new password: registration, password change and reset. */
export const NewPasswordSchema = z.string().min(8).max(128);
/** The language of the page that asked for the email (`?lang=`); English by default. */
export const EmailLanguageSchema = z.nativeEnum(ParticipantLanguage).default('en');
/**
 * The reCAPTCHA token of a protected form (registration, "Forgot your
 * password?"; ~2 KB, so anything far larger is not one); checked only when
 * reCAPTCHA is on (lib/recaptcha.ts).
 */
export const CaptchaTokenSchema = z.string().max(10_000).optional();
/** A link's token as the web app read it from the fragment (checked against ACCOUNT_TOKEN_PATTERN later). */
const TokenSchema = z.string().min(1).max(200);

export const ForgotPasswordSchema = z.object({
  email: EmailSchema,
  language: EmailLanguageSchema,
  captchaToken: CaptchaTokenSchema,
}).strict();

export const ResetPasswordSchema = z.object({
  token: TokenSchema,
  password: NewPasswordSchema,
  // The language of the "your password was changed" notice (the link's `?lang=`).
  language: EmailLanguageSchema,
}).strict();

export const VerifyEmailSchema = z.object({
  token: TokenSchema,
}).strict();

export const CheckAccountLinkSchema = z.object({
  token: TokenSchema,
  purpose: z.nativeEnum(AccountTokenPurpose),
}).strict();

export const SendVerificationSchema = z.object({
  language: EmailLanguageSchema,
}).strict();
