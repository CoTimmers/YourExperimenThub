import type { User } from '@prisma/client';

// Public channel/author shape — never leaks email or passwordHash.
export function toPublicChannel(u: Pick<User, 'id' | 'handle' | 'displayName' | 'avatarColor'>) {
  return {
    id: u.id,
    handle: u.handle,
    displayName: u.displayName,
    avatarColor: u.avatarColor,
  };
}

// Shape for the authenticated owner only.
export function toOwnUser(u: User) {
  return {
    id: u.id,
    email: u.email,
    handle: u.handle,
    displayName: u.displayName,
    description: u.description,
    avatarColor: u.avatarColor,
    accountType: u.accountType,
    createdAt: u.createdAt,
    // Participants' "may contact me again for future studies" consent and when
    // it was chosen (researchers: false / null). Changed with PATCH /account.
    contactAgain: u.contactAgain,
    contactAgainUpdatedAt: u.contactAgainUpdatedAt,
    // The owner opened an email confirmation (or password reset) link.
    // Researchers need it for research actions unless the server does not
    // require it (GET /capabilities `emailVerificationRequired`).
    emailVerified: u.emailVerifiedAt !== null,
    // A platform administrator (the web app shows "Administration"); granted
    // and revoked by the operator only (OPERATIONS.md "Administrators").
    isAdmin: u.isAdmin,
    // The Terms of Use the owner accepted ("" = none) and when; the web app
    // asks for the version in force (`GET /capabilities` → terms.version)
    // when they differ.
    termsVersion: u.termsVersion,
    termsAcceptedAt: u.termsAcceptedAt,
  };
}

const AVATAR_PALETTE = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'];

export function avatarColorFor(handle: string): string {
  let h = 0;
  for (const ch of handle) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length]!;
}
