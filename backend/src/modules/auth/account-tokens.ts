import { createHash, randomBytes } from 'node:crypto';
import type { AccountTokenPurpose, Prisma } from '@prisma/client';
import { newId } from '../../lib/ids.js';
import { lockRowForUpdate, prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';

/*
 * One-time links sent by email (API-CONTRACT.md "Auth"): a password reset or
 * an email confirmation. The token is 256 random bits handed out once (in the
 * link's URL fragment, which browsers never send to a server) and stored only
 * as its SHA-256. It works once, until it expires, and only while it is the
 * newest of its purpose: issuing another one, using it and — for a reset — a
 * password change or a successful reset set `consumedAt` (an administrator's
 * unsuspension or address confirmation leaves the links alone). Deleting the
 * account deletes the rows.
 *
 * Lock order: the account's `User` row, then its tokens — issuing, claiming,
 * a password change and the account deletion all take them in that order, so
 * they wait for one another instead of deadlocking.
 */

export type { AccountTokenPurpose } from '@prisma/client';

export const ACCOUNT_TOKEN_TTL_MS: Readonly<Record<AccountTokenPurpose, number>> = {
  password_reset: 60 * 60_000,
  email_verification: 48 * 60 * 60_000,
};

/**
 * Emails of one purpose an account receives per hour at most (rows of the
 * last hour, superseded ones included): bounds what a stranger can make the
 * platform send to someone's inbox, whatever the number of addresses they use.
 */
export const ACCOUNT_EMAILS_PER_HOUR = 3;
const HOUR_MS = 60 * 60_000;

/** `[A-Za-z0-9_-]{43}`: 32 random bytes, base64url. */
export const ACCOUNT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const accountTokenHash = (raw: string) => createHash('sha256').update(raw).digest('hex');

export type IssuedAccountToken =
  | { status: 'issued'; token: string; expiresAt: Date }
  /** The hourly cap is reached; the next email is possible in `retryAfterSeconds`. */
  | { status: 'throttled'; retryAfterSeconds: number }
  /** No such account, or it is being deleted. */
  | { status: 'gone' };

/**
 * A fresh token of `purpose` for the account; the earlier unused ones of that
 * purpose stop working. Issuances of one account serialize on its row, so a
 * burst of requests cannot pass the hourly cap together.
 */
export async function issueAccountToken(
  userId: string,
  purpose: AccountTokenPurpose,
  now = new Date(),
  options: { hourlyCap?: boolean } = {},
): Promise<IssuedAccountToken> {
  return prisma.$transaction(async (tx): Promise<IssuedAccountToken> => {
    await lockRowForUpdate(tx, 'User', userId);
    const account = await tx.user.findUnique({ where: { id: userId }, select: { deletionRequestedAt: true } });
    if (!account || account.deletionRequestedAt) return { status: 'gone' };
    const recent = await tx.accountToken.findMany({
      where: { userId, purpose, createdAt: { gt: new Date(now.getTime() - HOUR_MS) } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    // The operator's command-line tool (cli/account-links.ts) sends no email: no cap.
    if (options.hourlyCap !== false && recent.length >= ACCOUNT_EMAILS_PER_HOUR) {
      const oldest = recent[recent.length - ACCOUNT_EMAILS_PER_HOUR]!.createdAt.getTime();
      return { status: 'throttled', retryAfterSeconds: Math.max(1, Math.ceil((oldest + HOUR_MS - now.getTime()) / 1000)) };
    }
    await supersedeAccountTokens(tx, userId, purpose, now);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + ACCOUNT_TOKEN_TTL_MS[purpose]);
    await tx.accountToken.create({
      data: { id: newId(), userId, purpose, tokenHash: accountTokenHash(token), expiresAt, createdAt: now },
    });
    return { status: 'issued', token, expiresAt };
  }, SHORT_TRANSACTION);
}

/** Every unused token of `purpose` stops working (a newer one, a password change). */
export async function supersedeAccountTokens(
  db: Prisma.TransactionClient,
  userId: string,
  purpose: AccountTokenPurpose,
  now = new Date(),
): Promise<void> {
  await db.accountToken.updateMany({ where: { userId, purpose, consumedAt: null }, data: { consumedAt: now } });
}

/**
 * The account and expiry of a token of `purpose` that `claimAccountToken`
 * would accept now — not used, superseded or expired, of an account not
 * being deleted — without claiming it. Read only: it never uses the link.
 */
export async function findUsableAccountToken(
  raw: string,
  purpose: AccountTokenPurpose,
  now = new Date(),
): Promise<{ userId: string; expiresAt: Date } | null> {
  if (!ACCOUNT_TOKEN_PATTERN.test(raw)) return null;
  const row = await prisma.accountToken.findUnique({
    where: { tokenHash: accountTokenHash(raw) },
    select: { userId: true, purpose: true, consumedAt: true, expiresAt: true, user: { select: { deletionRequestedAt: true } } },
  });
  if (!row || row.purpose !== purpose || row.consumedAt || row.expiresAt.getTime() <= now.getTime()) return null;
  if (row.user.deletionRequestedAt) return null;
  return { userId: row.userId, expiresAt: row.expiresAt };
}

/**
 * Claims a usable token of `purpose` in `tx` (single use: a concurrent claim
 * of the same token finds it used) and returns its account, or null. The
 * account's other unused tokens of that purpose stop working too. The
 * account row is locked first (the file comment's lock order).
 */
export async function claimAccountToken(
  tx: Prisma.TransactionClient,
  raw: string,
  purpose: AccountTokenPurpose,
  now = new Date(),
): Promise<string | null> {
  if (!ACCOUNT_TOKEN_PATTERN.test(raw)) return null;
  const tokenHash = accountTokenHash(raw);
  const owner = await tx.accountToken.findUnique({ where: { tokenHash }, select: { userId: true } });
  if (!owner) return null;
  await lockRowForUpdate(tx, 'User', owner.userId);
  const claimed = await tx.accountToken.updateManyAndReturn({
    where: { tokenHash, purpose, consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
    select: { userId: true },
  });
  const userId = claimed[0]?.userId;
  if (!userId) return null;
  await supersedeAccountTokens(tx, userId, purpose, now);
  return userId;
}
