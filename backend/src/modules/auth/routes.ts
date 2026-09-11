import type { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { isUniqueConstraintError, prisma } from '../../lib/prisma.js';
import { newId } from '../../lib/ids.js';
import { config, isTest } from '../../config.js';
import { conflict, unauthorized } from '../../lib/errors.js';
import { avatarColorFor, toOwnUser } from '../../lib/serialize.js';
import { issueTokenPair, revokeRefreshToken, rotateRefreshToken } from './tokens.js';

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
});

const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
});

const RefreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

// Hash comparison target when the email doesn't exist — keeps login timing
// indistinguishable between "no such user" and "wrong password".
const DUMMY_HASH = bcrypt.hashSync('definitely-not-a-real-password', 10);

// Tight limits on credential endpoints; disabled under test.
const authLimit = (max: number) =>
  isTest ? {} : { config: { rateLimit: { max, timeWindow: '1 minute' } } };

export default async function authRoutes(app: FastifyInstance) {
  app.post('/register', authLimit(10), async (req, reply) => {
    const body = RegisterSchema.parse(req.body);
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
    const pair = await issueTokenPair({
      id: user.id,
      handle: user.handle,
      accountType: user.accountType === 'participant' ? 'participant' : 'researcher',
      authVersion: user.authVersion,
    });
    return reply.status(201).send({ user: toOwnUser(user), ...pair });
  });

  app.post('/login', authLimit(10), async (req) => {
    const body = LoginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    const ok = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw unauthorized('Invalid credentials');
    const pair = await issueTokenPair({
      id: user.id,
      handle: user.handle,
      accountType: user.accountType === 'participant' ? 'participant' : 'researcher',
      authVersion: user.authVersion,
    });
    return { user: toOwnUser(user), ...pair };
  });

  app.post('/refresh', authLimit(30), async (req) => {
    const { refreshToken } = RefreshSchema.parse(req.body);
    const { pair } = await rotateRefreshToken(refreshToken);
    return pair;
  });

  // No Bearer needed: the refresh token itself is the credential, so logout
  // still works with an expired access token.
  app.post('/logout', async (req, reply) => {
    const { refreshToken } = RefreshSchema.parse(req.body);
    await revokeRefreshToken(refreshToken);
    return reply.status(204).send();
  });

  app.patch('/password', { ...authLimit(10), preHandler: [app.authenticate] }, async (req, reply) => {
    const body = z
      .object({ currentPassword: z.string().min(1).max(128), newPassword: z.string().min(8).max(128) })
      .parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user || !(await bcrypt.compare(body.currentPassword, user.passwordHash))) {
      throw unauthorized('Invalid credentials');
    }
    const passwordHash = await bcrypt.hash(body.newPassword, config.BCRYPT_ROUNDS);
    const changed = await prisma.$transaction(async (tx) => {
      // Guard against two password changes racing after both compared the same
      // old hash. Password update, access-token invalidation, and refresh-token
      // revocation commit together or not at all.
      const update = await tx.user.updateMany({
        where: { id: user.id, passwordHash: user.passwordHash },
        data: { passwordHash, authVersion: { increment: 1 } },
      });
      if (update.count !== 1) return false;
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return true;
    });
    if (!changed) throw unauthorized('Password changed concurrently; sign in again');
    return reply.status(204).send();
  });

  app.get('/me', { preHandler: [app.authenticate] }, async (req) => {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) throw unauthorized();
    return { user: toOwnUser(user) };
  });
}
