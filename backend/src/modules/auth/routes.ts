import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { isUniqueConstraintError, prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { newId } from '../../lib/ids.js';
import { config, isProd } from '../../config.js';
import { AppError, conflict, forbidden, rateLimited, unauthorized } from '../../lib/errors.js';
import { authLimit, passwordForgotLimit, verificationEmailLimit } from '../../lib/rate-limits.js';
import { avatarColorFor, toOwnUser } from '../../lib/serialize.js';
import { TermsVersionSchema } from '../account/schemas.js';
import { termsVersionInForce } from '../account/terms-in-force.js';
import { termsChanged } from '../account/terms.js';
import { CAPTCHA_ACTIONS, verifyCaptcha } from '../../lib/recaptcha.js';
import { accountEmailsAvailable, notifyPasswordChanged, requestPasswordReset, sendAccountLink } from './account-emails.js';
import { claimAccountToken, findUsableAccountToken, supersedeAccountTokens } from './account-tokens.js';
import { assertReauthAllowed, recordReauthFailure } from './reauth.js';
import {
  AUTH_ERROR_CODES,
  CaptchaTokenSchema,
  CheckAccountLinkSchema,
  EmailLanguageSchema,
  EmailSchema,
  ForgotPasswordSchema,
  NewPasswordSchema,
  ResetPasswordSchema,
  SendVerificationSchema,
  VerifyEmailSchema,
} from './schemas.js';
import { deleteRefreshToken, issueTokenPair, rotateRefreshToken, toAuthUser } from './tokens.js';

// Participant accounts get a server-generated handle (`participant_` + 10
// random lowercase base32 characters) and a neutral display name: study ids
// (Prolific, SONA, …) must never become a public identity, so participants
// register with their credentials only. The prefix is reserved for them.
const PARTICIPANT_HANDLE_PREFIX = 'participant_';
const PARTICIPANT_DISPLAY_NAME = 'Participant';
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function randomParticipantHandle(): string {
  // 32 divides 256: `byte & 31` is uniform over the alphabet.
  let suffix = '';
  for (const byte of randomBytes(10)) suffix += BASE32_ALPHABET[byte & 31];
  return `${PARTICIPANT_HANDLE_PREFIX}${suffix}`;
}

const RegisterEmailSchema = EmailSchema;
const RegisterPasswordSchema = NewPasswordSchema;
/**
 * The registration form's required "I have read the privacy notice" box
 * (API-CONTRACT.md "Auth"): anything but `true` is a 400. Its time is stored
 * with the account.
 */
const PrivacyNoticeAcknowledgedSchema = z.literal(true, {
  error: 'Confirm that you have read the privacy notice',
});

// Strict per account type: a participant sending a handle or display name
// (or a researcher access code) is a 400, never silently ignored.
const RegisterSchema = z.discriminatedUnion('accountType', [
  z.object({
    accountType: z.literal('researcher'),
    email: RegisterEmailSchema,
    password: RegisterPasswordSchema,
    // The researcher's public channel identity.
    handle: z
      .string({ error: (issue) => issue.input === undefined ? 'Required' : undefined })
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_]{3,30}$/, 'Handle must be 3-30 chars: letters, numbers, underscore')
      .refine((handle) => !handle.startsWith(PARTICIPANT_HANDLE_PREFIX), `Handles starting with "${PARTICIPANT_HANDLE_PREFIX}" are reserved`),
    displayName: z.string().trim().min(1).max(50),
    researcherSignupCode: z.string().max(200).optional(),
    privacyNoticeAcknowledged: PrivacyNoticeAcknowledgedSchema,
    // The required "I accept the Terms of Use" box: the version the form showed.
    termsVersion: TermsVersionSchema,
    // reCAPTCHA's token, when the operator enabled it (lib/recaptcha.ts).
    captchaToken: CaptchaTokenSchema,
  }).strict(),
  z.object({
    accountType: z.literal('participant'),
    email: RegisterEmailSchema,
    password: RegisterPasswordSchema,
    privacyNoticeAcknowledged: PrivacyNoticeAcknowledgedSchema,
    termsVersion: TermsVersionSchema,
    // "May contact me again for future studies": the participant's consent,
    // off unless ticked; changed later in the account settings.
    contactAgain: z.boolean().default(false),
    // The language of the study link the participant came from (`?lang=`):
    // the email confirmation is written in it.
    language: EmailLanguageSchema,
    captchaToken: CaptchaTokenSchema,
  }).strict(),
]);

// Random-handle collisions are astronomically unlikely (32^10); a few
// retries make them impossible to observe.
const PARTICIPANT_HANDLE_ATTEMPTS = 5;

const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
});

const PasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: NewPasswordSchema,
  // The language of the "your password was changed" notice.
  language: EmailLanguageSchema,
});

const emailDeliveryUnavailable = () => new AppError(
  503,
  AUTH_ERROR_CODES.emailDeliveryUnavailable,
  'This server cannot send email: password reset and email confirmation are unavailable. Contact its operator.',
);

const accountSuspended = () => new AppError(
  403,
  AUTH_ERROR_CODES.accountSuspended,
  'This account is suspended. Contact the operator of this platform.',
);

const captchaFailed = () => new AppError(
  400,
  AUTH_ERROR_CODES.captchaFailed,
  'The security check (reCAPTCHA) did not succeed. Reload the page and try again.',
);

const captchaUnavailable = () => new AppError(
  503,
  AUTH_ERROR_CODES.captchaUnavailable,
  'The security check (reCAPTCHA) cannot be reached right now. Try again in a few minutes.',
);

const invalidAccountLink = () => new AppError(
  400,
  AUTH_ERROR_CODES.invalidToken,
  'This link is invalid or has expired: it may have been used already, or a newer one was sent. Ask for a new link.',
);

// Hash comparison target when the email doesn't exist — keeps login timing
// indistinguishable between "no such user" and "wrong password", so it must
// use the same cost as real password hashes.
const DUMMY_HASH = bcrypt.hashSync('definitely-not-a-real-password', config.BCRYPT_ROUNDS);

// ---------------------------------------------------------------------------
// Session cookie (API-CONTRACT.md): the refresh token lives in an HttpOnly
// cookie scoped to the auth routes and never appears in JSON. Browser access
// tokens stay in memory.
// ---------------------------------------------------------------------------

export const REFRESH_COOKIE = 'yeh_refresh';
const REFRESH_COOKIE_PATH = '/api/v1/auth';
const SESSION_HEADER = 'x-yeh-session';

const cookieAttributes = () => ({
  httpOnly: true,
  sameSite: 'strict' as const,
  path: REFRESH_COOKIE_PATH,
  secure: config.COOKIE_SECURE,
});

function setRefreshCookie(reply: FastifyReply, raw: string) {
  reply.setCookie(REFRESH_COOKIE, raw, {
    ...cookieAttributes(),
    maxAge: config.REFRESH_TOKEN_TTL_DAYS * 86_400,
  });
}

export function clearRefreshCookie(reply: FastifyReply) {
  reply.clearCookie(REFRESH_COOKIE, cookieAttributes());
}

// CSRF guard for the cookie-authenticated routes: a cross-site form post
// cannot set custom headers, so requiring one is enough alongside SameSite.
function requireSessionHeader(req: FastifyRequest) {
  if (req.headers[SESSION_HEADER] !== '1') throw forbidden('Missing X-YEH-Session header');
}

// ---------------------------------------------------------------------------
// Researcher self-registration gate
// ---------------------------------------------------------------------------

export type ResearcherSignupMode = 'open' | 'code' | 'closed';

export function researcherSignupMode(): ResearcherSignupMode {
  if (config.RESEARCHER_SIGNUP_CODE) return 'code';
  return !isProd || config.ALLOW_OPEN_RESEARCHER_SIGNUP ? 'open' : 'closed';
}

// Digest both sides so the comparison is constant-time regardless of length.
function signupCodeMatches(candidate: string | undefined): boolean {
  const expected = createHash('sha256').update(config.RESEARCHER_SIGNUP_CODE).digest();
  const actual = createHash('sha256').update(candidate?.trim() ?? '').digest();
  return timingSafeEqual(expected, actual);
}

function assertResearcherSignupAllowed(code: string | undefined) {
  const mode = researcherSignupMode();
  if (mode === 'closed') throw forbidden('Researcher registration is disabled on this server');
  if (mode === 'code' && !signupCodeMatches(code)) {
    throw forbidden('A valid researcher access code is required');
  }
}

export default async function authRoutes(app: FastifyInstance) {
  app.get('/registration-options', async () => ({ researcherSignup: researcherSignupMode() }));

  app.post('/register', authLimit(10), async (req, reply) => {
    const body = RegisterSchema.parse(req.body);
    // reCAPTCHA (when on) before anything else; fails closed when Google
    // cannot be asked — a bot wave must not get through an outage.
    const captcha = await verifyCaptcha(body.captchaToken, CAPTCHA_ACTIONS.register, req.log);
    if (captcha === 'unavailable') throw captchaUnavailable();
    if (captcha === 'failed') throw captchaFailed();
    // The form showed another version than the one in force: reload and read it.
    const termsVersion = termsVersionInForce();
    if (body.termsVersion !== termsVersion) throw termsChanged();
    const researcher = body.accountType === 'researcher' ? body : null;
    if (researcher) assertResearcherSignupAllowed(researcher.researcherSignupCode);
    const existing = await prisma.user.findFirst({
      where: { OR: [{ email: body.email }, ...(researcher ? [{ handle: researcher.handle }] : [])] },
      select: { id: true },
    });
    if (existing) throw conflict('Email or handle already taken');
    const passwordHash = await bcrypt.hash(body.password, config.BCRYPT_ROUNDS);
    const registeredAt = new Date();
    const participant = body.accountType === 'participant' ? body : null;

    let user;
    for (let attempt = 1; ; attempt += 1) {
      const handle = researcher?.handle ?? randomParticipantHandle();
      try {
        user = await prisma.user.create({
          data: {
            id: newId(),
            email: body.email,
            passwordHash,
            handle,
            displayName: researcher?.displayName ?? PARTICIPANT_DISPLAY_NAME,
            avatarColor: avatarColorFor(handle),
            accountType: body.accountType,
            // Contact consent is a participant's choice (researchers have none).
            contactAgain: participant?.contactAgain ?? false,
            contactAgainUpdatedAt: participant ? registeredAt : null,
            privacyNoticeAcknowledgedAt: registeredAt,
            termsVersion,
            termsAcceptedAt: registeredAt,
          },
        });
        break;
      } catch (error) {
        // Any failure other than a unique violation must surface as a 500,
        // not a phantom conflict.
        if (!isUniqueConstraintError(error)) throw error;
        // A researcher's chosen handle or anyone's email raced with another
        // registration between the findFirst and the create; a participant's
        // generated handle collided: draw another one.
        const emailTaken = await prisma.user.findUnique({ where: { email: body.email }, select: { id: true } });
        if (researcher || emailTaken || attempt >= PARTICIPANT_HANDLE_ATTEMPTS) {
          throw conflict('Email or handle already taken');
        }
      }
    }
    const pair = await issueTokenPair(toAuthUser(user));
    // The email confirmation link (sent in the background); a failure here
    // never fails the registration — the account settings can send another.
    if (accountEmailsAvailable()) {
      await sendAccountLink(
        { userId: user.id, email: user.email, purpose: 'email_verification', language: participant?.language ?? 'en' },
        req.log,
      ).catch((err: unknown) => req.log.warn({ err, userId: user.id }, 'email confirmation link not issued'));
    }
    setRefreshCookie(reply, pair.refreshToken);
    return reply.status(201).send({ user: toOwnUser(user), accessToken: pair.accessToken });
  });

  app.post('/login', authLimit(10), async (req, reply) => {
    const body = LoginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    const ok = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY_HASH);
    // An account being deleted (modules/account/deletion.ts) can no longer sign in.
    if (!user || !ok || user.deletionRequestedAt) throw unauthorized('Invalid credentials');
    // Suspended by an administrator (modules/admin): said only to whoever knows the password.
    if (user.suspendedAt) throw accountSuspended();
    const pair = await issueTokenPair(toAuthUser(user));
    setRefreshCookie(reply, pair.refreshToken);
    return { user: toOwnUser(user), accessToken: pair.accessToken };
  });

  // Rotates the cookie's refresh token. Any failure clears the cookie so a
  // browser stops retrying with a dead session. The token is 256 random bits
  // (nothing to brute-force), so the per-IP budget only bounds load; it is
  // generous because a classroom or lab behind one NAT refreshes together
  // and a 429 here logs a tab out (nginx: auth_session_zone).
  app.post('/refresh', authLimit(300), async (req, reply) => {
    requireSessionHeader(req);
    const raw = req.cookies[REFRESH_COOKIE];
    if (!raw || raw.length < 20 || raw.length > 200) {
      clearRefreshCookie(reply);
      throw unauthorized('Invalid refresh token');
    }
    let rotated: Awaited<ReturnType<typeof rotateRefreshToken>>;
    try {
      rotated = await rotateRefreshToken(raw);
    } catch (err) {
      clearRefreshCookie(reply);
      throw err;
    }
    setRefreshCookie(reply, rotated.pair.refreshToken);
    return { user: toOwnUser(rotated.user), accessToken: rotated.pair.accessToken };
  });

  // No Bearer needed: the refresh token itself is the credential, so logout
  // still works with an expired access token. Idempotent.
  app.post('/logout', async (req, reply) => {
    requireSessionHeader(req);
    const raw = req.cookies[REFRESH_COOKIE];
    if (raw) await deleteRefreshToken(raw);
    clearRefreshCookie(reply);
    return reply.status(204).send();
  });

  app.patch('/password', { ...authLimit(10), preHandler: [app.authenticate] }, async (req, reply) => {
    const body = PasswordSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user || user.deletionRequestedAt) throw unauthorized('Invalid credentials');
    // Wrong current passwords are counted per account (reauth.ts), like DELETE /account's.
    assertReauthAllowed(user);
    if (!(await bcrypt.compare(body.currentPassword, user.passwordHash))) {
      await recordReauthFailure(user.id);
      throw unauthorized('Invalid credentials');
    }
    const passwordHash = await bcrypt.hash(body.newPassword, config.BCRYPT_ROUNDS);
    const changed = await prisma.$transaction(async (tx) => {
      // Guard against two password changes racing after both compared the same
      // old hash. Password update, access-token invalidation (authVersion),
      // refresh-token removal and the caller's fresh session commit together
      // or not at all. Old refresh tokens are deleted rather than flagged so a
      // stale device presenting one later is a plain 401, not a theft signal
      // that would revoke this new session too.
      const update = await tx.user.updateMany({
        where: { id: user.id, passwordHash: user.passwordHash },
        data: { passwordHash, authVersion: { increment: 1 }, reauthFailures: 0, reauthLockedUntil: null },
      });
      if (update.count !== 1) return null;
      await tx.refreshToken.deleteMany({ where: { userId: user.id } });
      // A reset link sent before the change no longer works.
      await supersedeAccountTokens(tx, user.id, 'password_reset');
      const fresh = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
      const pair = await issueTokenPair(toAuthUser(fresh), tx);
      return { user: fresh, pair };
    }, SHORT_TRANSACTION);
    if (!changed) throw unauthorized('Password changed concurrently; sign in again');
    notifyPasswordChanged({ userId: user.id, email: changed.user.email, language: body.language }, req.log);
    setRefreshCookie(reply, changed.pair.refreshToken);
    return { user: toOwnUser(changed.user), accessToken: changed.pair.accessToken };
  });

  // ---- Account links (API-CONTRACT.md "Auth": password reset, email confirmation) ----

  // The same 202 whatever the address: the lookup and the email happen after
  // the answer (account-emails.ts), so neither the answer nor its timing
  // says whether an account exists. reCAPTCHA (when on) is asked first and
  // depends on the token only: a refused token is a 400 whatever the
  // address; Google unreachable is not the person's fault, so the request
  // goes on (the per-address and per-client caps still bound it).
  app.post('/password/forgot', passwordForgotLimit, async (req, reply) => {
    const body = ForgotPasswordSchema.parse(req.body);
    if (!accountEmailsAvailable()) throw emailDeliveryUnavailable();
    const captcha = await verifyCaptcha(body.captchaToken, CAPTCHA_ACTIONS.forgotPassword, req.log);
    if (captcha === 'failed') throw captchaFailed();
    requestPasswordReset(body.email, body.language, req.log);
    return reply.status(202).send({ status: 'accepted' });
  });

  // A new password from a reset link: every session ends (authVersion, refresh
  // tokens), the re-authentication lock is cleared, and the address counts as
  // confirmed (the link reached its inbox). The person signs in afterwards;
  // the address gets a "your password was changed" notice (a forwarded or
  // leaked link must not take an account over silently).
  app.post('/password/reset', authLimit(10), async (req, reply) => {
    const body = ResetPasswordSchema.parse(req.body);
    // An unusable link answers before the (slow) password hash.
    if (!(await findUsableAccountToken(body.token, 'password_reset'))) throw invalidAccountLink();
    const passwordHash = await bcrypt.hash(body.password, config.BCRYPT_ROUNDS);
    const reset = await prisma.$transaction(async (tx) => {
      const now = new Date();
      const userId = await claimAccountToken(tx, body.token, 'password_reset', now);
      if (!userId) return null;
      const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true, deletionRequestedAt: true, emailVerifiedAt: true } });
      if (!user || user.deletionRequestedAt) return null;
      await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          authVersion: { increment: 1 },
          reauthFailures: 0,
          reauthLockedUntil: null,
          emailVerifiedAt: user.emailVerifiedAt ?? now,
        },
      });
      await tx.refreshToken.deleteMany({ where: { userId } });
      return { userId, email: user.email };
    }, SHORT_TRANSACTION);
    if (!reset) throw invalidAccountLink();
    notifyPasswordChanged({ ...reset, language: body.language }, req.log);
    return reply.status(204).send();
  });

  // No session needed: the link may be opened on another device.
  app.post('/email/verify', authLimit(30), async (req) => {
    const body = VerifyEmailSchema.parse(req.body);
    const verified = await prisma.$transaction(async (tx) => {
      const now = new Date();
      const userId = await claimAccountToken(tx, body.token, 'email_verification', now);
      if (!userId) return false;
      const account = await tx.user.findUnique({ where: { id: userId }, select: { deletionRequestedAt: true, emailVerifiedAt: true } });
      if (!account || account.deletionRequestedAt) return false;
      // An address confirmed meanwhile (a reset link) keeps its first time.
      if (!account.emailVerifiedAt) await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: now } });
      return true;
    }, SHORT_TRANSACTION);
    if (!verified) throw invalidAccountLink();
    return { emailVerified: true };
  });

  // Whether a link still works, without using it: the reset page asks when it
  // opens, so an expired link says so before a password is typed. The same
  // 400 as the routes that use the link; nothing about the account.
  app.post('/account-links/check', authLimit(30), async (req) => {
    const body = CheckAccountLinkSchema.parse(req.body);
    const usable = await findUsableAccountToken(body.token, body.purpose);
    if (!usable) throw invalidAccountLink();
    return { valid: true, expiresAt: usable.expiresAt.toISOString() };
  });

  // A new confirmation link for the signed-in account (the earlier one stops working).
  app.post('/email/verification', { ...verificationEmailLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    const body = SendVerificationSchema.parse(req.body ?? {});
    if (req.user!.emailVerified) throw conflict('Your email address is already confirmed');
    if (!accountEmailsAvailable()) throw emailDeliveryUnavailable();
    const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { email: true } });
    if (!user) throw unauthorized();
    const sent = await sendAccountLink(
      { userId: req.user!.id, email: user.email, purpose: 'email_verification', language: body.language },
      req.log,
    );
    if (sent.status === 'gone') throw unauthorized();
    if (sent.status === 'throttled') {
      throw rateLimited('Too many confirmation emails were sent to this address. Wait a while before asking for another one.', sent.retryAfterSeconds);
    }
    return reply.status(202).send({ status: 'sent' });
  });

  app.get('/me', { preHandler: [app.authenticate] }, async (req) => {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user || user.deletionRequestedAt) throw unauthorized();
    return { user: toOwnUser(user) };
  });
}
