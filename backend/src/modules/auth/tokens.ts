import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../../config.js';
import { prisma } from '../../lib/prisma.js';
import { newId } from '../../lib/ids.js';
import { unauthorized } from '../../lib/errors.js';
import { signAccessToken, type AuthUser } from '../../plugins/auth.js';

// Refresh tokens: 256-bit random values handed to the client once and stored
// only as SHA-256 hashes, so a database leak does not leak usable tokens.
// Rotation: each /auth/refresh revokes the presented token and issues a new
// one. Reuse of a revoked token is treated as theft and revokes the whole
// family (all of the user's refresh tokens).

const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex');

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

export async function issueTokenPair(user: AuthUser) {
  const token = newRefreshToken(user.id);
  await prisma.refreshToken.create({ data: token.data });
  return { accessToken: signAccessToken(user), refreshToken: token.raw };
}

export async function rotateRefreshToken(raw: string) {
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const record = await tx.refreshToken.findUnique({
      where: { tokenHash: hashToken(raw) },
      include: { user: true },
    });
    if (!record || record.expiresAt < now) return { kind: 'invalid' } as const;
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

    const user: AuthUser = {
      id: record.user.id,
      handle: record.user.handle,
      accountType: record.user.accountType === 'participant' ? 'participant' : 'researcher',
      authVersion: record.user.authVersion,
    };
    const next = newRefreshToken(user.id);
    await tx.refreshToken.create({ data: next.data });
    return {
      kind: 'success',
      user,
      pair: { accessToken: signAccessToken(user), refreshToken: next.raw },
    } as const;
  });

  if (result.kind !== 'success') throw unauthorized('Invalid refresh token');
  return { user: result.user, pair: result.pair };
}

// Possession of the refresh token is the credential — no Bearer required, so
// logout works even after the access token expired.
export async function revokeRefreshToken(raw: string) {
  await prisma.refreshToken.updateMany({
    where: { tokenHash: hashToken(raw), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function revokeAllForUser(userId: string) {
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

// Stateless token authorizing media access (stream + thumb) for one private
// video, because <video src>/<img src> cannot send Authorization headers.
// 6 h TTL outlives any plausible playback; the player refetches the video
// metadata on 401 to re-mint.
export function signMediaToken(userId: string, videoId: string): string {
  return jwt.sign({ sub: userId, vid: videoId, scope: 'media' }, config.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '6h',
  });
}

export function verifyMediaToken(token: string, videoId: string): string | null {
  try {
    const decoded = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (decoded.scope !== 'media' || decoded.vid !== videoId || typeof decoded.sub !== 'string') return null;
    return decoded.sub;
  } catch {
    return null;
  }
}
