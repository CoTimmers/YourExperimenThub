import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { isUniqueConstraintError, prisma } from '../../lib/prisma.js';
import { newId } from '../../lib/ids.js';
import { config, isProd } from '../../config.js';
import { conflict, forbidden, unauthorized } from '../../lib/errors.js';
import { authLimit } from '../../lib/rate-limits.js';
import { avatarColorFor, toOwnUser } from '../../lib/serialize.js';
import { deleteRefreshToken, issueTokenPair, rotateRefreshToken, toAuthUser } from './tokens.js';

const RegisterSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{3,30}$/, 'Handle must be 3-30 chars: letters, numbers, underscore'),
  displayName: z.string().trim().min(1).max(50),
  accountType: z.enum(['researcher', 'participant']),
  researcherSignupCode: z.string().max(200).optional(),
});

const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
});

const PasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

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

function clearRefreshCookie(reply: FastifyReply) {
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
    if (body.accountType === 'researcher') assertResearcherSignupAllowed(body.researcherSignupCode);
    const existing = await prisma.user.findFirst({
      where: { OR: [{ email: body.email }, { handle: body.handle }] },
      select: { id: true },
    });
    if (existing) throw conflict('Email or handle already taken');
    const user = await prisma.user
      .create({
        data: {
          id: newId(),
          email: body.email,
          passwordHash: await bcrypt.hash(body.password, config.BCRYPT_ROUNDS),
          handle: body.handle,
          displayName: body.displayName,
          avatarColor: avatarColorFor(body.handle),
          accountType: body.accountType,
        },
      })
      .catch((error) => {
        // Unique-constraint race between the findFirst and the create. Any
        // other failure must surface as a 500, not a phantom conflict.
        if (isUniqueConstraintError(error)) throw conflict('Email or handle already taken');
        throw error;
      });
    const pair = await issueTokenPair(toAuthUser(user));
    setRefreshCookie(reply, pair.refreshToken);
    return reply.status(201).send({ user: toOwnUser(user), accessToken: pair.accessToken });
  });

  app.post('/login', authLimit(10), async (req, reply) => {
    const body = LoginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    const ok = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw unauthorized('Invalid credentials');
    const pair = await issueTokenPair(toAuthUser(user));
    setRefreshCookie(reply, pair.refreshToken);
    return { user: toOwnUser(user), accessToken: pair.accessToken };
  });

  // Rotates the cookie's refresh token. Any failure clears the cookie so a
  // browser stops retrying with a dead session.
  app.post('/refresh', authLimit(30), async (req, reply) => {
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
    if (!user || !(await bcrypt.compare(body.currentPassword, user.passwordHash))) {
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
        data: { passwordHash, authVersion: { increment: 1 } },
      });
      if (update.count !== 1) return null;
      await tx.refreshToken.deleteMany({ where: { userId: user.id } });
      const fresh = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
      const pair = await issueTokenPair(toAuthUser(fresh), tx);
      return { user: fresh, pair };
    });
    if (!changed) throw unauthorized('Password changed concurrently; sign in again');
    setRefreshCookie(reply, changed.pair.refreshToken);
    return { user: toOwnUser(changed.user), accessToken: changed.pair.accessToken };
  });

  app.get('/me', { preHandler: [app.authenticate] }, async (req) => {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) throw unauthorized();
    return { user: toOwnUser(user) };
  });
}
