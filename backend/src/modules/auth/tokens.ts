import { createHash, randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient, User } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { config } from '../../config.js';
import { prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { newId } from '../../lib/ids.js';
import { unauthorized } from '../../lib/errors.js';
import { signAccessToken, type AuthUser } from '../../plugins/auth.js';

// Refresh tokens: 256-bit random values handed to the client once (in the
// HttpOnly session cookie) and stored only as SHA-256 hashes, so a database
// leak does not leak usable tokens.
// Rotation: each /auth/refresh revokes the presented token and issues a new
// one. Reuse of a *rotated* token is treated as theft and revokes the whole
// family (all of the user's refresh tokens). Logout and password changes
// delete rows instead, so a token presented after either is just invalid.

type Db = PrismaClient | Prisma.TransactionClient;

const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex');

export function toAuthUser(user: Pick<User, 'id' | 'handle' | 'accountType' | 'authVersion'>): AuthUser {
  return {
    id: user.id,
    handle: user.handle,
    accountType: user.accountType,
    authVersion: user.authVersion,
  };
}

function newRefreshToken(userId: string) {
  const raw = randomBytes(32).toString('base64url');
  return {
    raw,
    data: {
      id: newId(),
      tokenHash: hashToken(raw),
      userId,
      expiresAt: new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000),
    },
  };
}

export async function issueTokenPair(user: AuthUser, db: Db = prisma) {
  const token = newRefreshToken(user.id);
  await db.refreshToken.create({ data: token.data });
  return { accessToken: signAccessToken(user), refreshToken: token.raw };
}

export async function rotateRefreshToken(raw: string) {
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const record = await tx.refreshToken.findUnique({
      where: { tokenHash: hashToken(raw) },
      include: { user: true },
    });
    // An account being deleted or suspended has no session left (its tokens
    // were deleted first); the flags also cover a token issued in between.
    if (!record || record.expiresAt < now || record.user.deletionRequestedAt || record.user.suspendedAt) {
      return { kind: 'invalid' } as const;
    }
    if (record.revokedAt) {
      // Return instead of throwing inside the transaction so the family
      // revocation commits before the request is rejected.
      await tx.refreshToken.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: now },
      });
      return { kind: 'reuse' } as const;
    }

    // Claim the presented token and create its replacement in one transaction.
    // A database failure therefore cannot consume the only usable token without
    // also returning its successor.
    const claimed = await tx.refreshToken.updateMany({
      where: { id: record.id, revokedAt: null },
      data: { revokedAt: now },
    });
    if (claimed.count !== 1) return { kind: 'invalid' } as const;

    const next = newRefreshToken(record.userId);
    await tx.refreshToken.create({ data: next.data });
    return {
      kind: 'success',
      user: record.user,
      pair: { accessToken: signAccessToken(toAuthUser(record.user)), refreshToken: next.raw },
    } as const;
  }, SHORT_TRANSACTION);

  if (result.kind !== 'success') throw unauthorized('Invalid refresh token');
  return { user: result.user, pair: result.pair };
}

// Possession of the refresh token is the credential — no Bearer required, so
// logout works even after the access token expired. The row is deleted, not
// revoked: a logged-out token presented later must not look like theft.
export async function deleteRefreshToken(raw: string) {
  await prisma.refreshToken.deleteMany({ where: { tokenHash: hashToken(raw) } });
}

// Stateless token authorizing media access (stream + thumb) for one private
// video, because <video src>/<img src> cannot send Authorization headers.
// 6 h TTL outlives any plausible playback; the player refetches the video
// metadata on 401 to re-mint. The owner's authVersion is embedded so a
// password change also invalidates outstanding media URLs.
export function signMediaToken(userId: string, authVersion: number, videoId: string): string {
  return jwt.sign({ sub: userId, vid: videoId, ver: authVersion, scope: 'media' }, config.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '6h',
  });
}

export function verifyMediaToken(
  token: string,
  videoId: string,
): { userId: string; authVersion: number } | null {
  try {
    const decoded = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (
      decoded.scope !== 'media'
      || decoded.vid !== videoId
      || typeof decoded.sub !== 'string'
      || !Number.isInteger(decoded.ver)
    ) return null;
    return { userId: decoded.sub, authVersion: decoded.ver as number };
  } catch {
    return null;
  }
}
