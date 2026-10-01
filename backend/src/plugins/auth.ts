import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { unauthorized } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';

export interface AuthUser {
  id: string;
  handle: string;
  accountType: 'researcher' | 'participant';
  authVersion: number;
}

/** The account of an authenticated request: its token claims, re-read from the database. */
export interface RequestUser extends AuthUser {
  /** The owner confirmed the email address (`emailVerifiedAt`); lib/authz.ts `requireConfirmedEmail`. */
  emailVerified: boolean;
  /** A platform administrator (granted by the operator's CLI); modules/admin. */
  isAdmin: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: RequestUser;
  }
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    optionalAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

interface AccessPayload {
  sub: string;
  handle: string;
  accountType: 'researcher' | 'participant';
  authVersion: number;
  scope: 'access';
}

export function signAccessToken(user: AuthUser): string {
  const payload: AccessPayload = {
    sub: user.id,
    handle: user.handle,
    accountType: user.accountType,
    authVersion: user.authVersion,
    scope: 'access',
  };
  return jwt.sign(payload, config.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: config.ACCESS_TOKEN_TTL as jwt.SignOptions['expiresIn'],
  });
}

function verifyAccessToken(token: string): Pick<AuthUser, 'id' | 'authVersion'> | null {
  try {
    const decoded = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (
      decoded.scope !== 'access'
      || typeof decoded.sub !== 'string'
      || !Number.isInteger(decoded.authVersion)
      || decoded.authVersion < 0
    ) return null;
    return {
      id: decoded.sub,
      authVersion: decoded.authVersion,
    };
  } catch {
    return null;
  }
}

async function authenticatedUser(token: string): Promise<RequestUser | null> {
  const claims = verifyAccessToken(token);
  if (!claims) return null;
  const user = await prisma.user.findUnique({
    where: { id: claims.id },
    select: {
      id: true,
      handle: true,
      accountType: true,
      authVersion: true,
      deletionRequestedAt: true,
      emailVerifiedAt: true,
      isAdmin: true,
      suspendedAt: true,
    },
  });
  // A deletion or a suspension bumps authVersion too; the flags also cover a
  // token minted in between.
  if (!user || user.authVersion !== claims.authVersion || user.deletionRequestedAt || user.suspendedAt) return null;
  return {
    id: user.id,
    handle: user.handle,
    accountType: user.accountType,
    authVersion: user.authVersion,
    emailVerified: user.emailVerifiedAt !== null,
    isAdmin: user.isAdmin,
  };
}

function extractBearer(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length).trim() || null;
}

/**
 * Stateless identity for rate-limit keying: the Bearer token's subject when
 * signature and expiry check out, without the per-request user lookup (a
 * stale authVersion still identifies the same budget).
 */
export function accessTokenSubject(req: FastifyRequest): string | null {
  const token = extractBearer(req);
  return token ? (verifyAccessToken(token)?.id ?? null) : null;
}

export default fp(async function authPlugin(app: FastifyInstance) {
  app.decorate('authenticate', async (req: FastifyRequest) => {
    const token = extractBearer(req);
    const user = token ? await authenticatedUser(token) : null;
    if (!user) throw unauthorized();
    req.user = user;
  });

  // Invalid/expired tokens degrade to anonymous rather than erroring, so
  // public pages keep working for logged-out or stale sessions.
  app.decorate('optionalAuth', async (req: FastifyRequest) => {
    const token = extractBearer(req);
    if (!token) return;
    const user = await authenticatedUser(token);
    if (user) req.user = user;
  });
});
