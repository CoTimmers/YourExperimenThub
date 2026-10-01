import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

export type TestAccountType = 'researcher' | 'participant';

export interface TestUser {
  id: string;
  email: string;
  handle: string;
  accountType: TestAccountType;
  accessToken: string;
  headers: { authorization: string };
}

/** Builds the real application against this test file's PostgreSQL database. */
export async function buildTestApp(): Promise<FastifyInstance> {
  const { buildApp } = await import('../../src/app.js');
  const app = await buildApp();
  await app.ready();
  return app;
}

/**
 * Inserts a user directly and mints a valid access token for it. Its email
 * address is confirmed unless `emailVerified: false` (researchers need a
 * confirmed address for research actions).
 */
export async function createTestUser(
  options: { accountType?: TestAccountType; email?: string; handle?: string; emailVerified?: boolean; termsAccepted?: boolean } = {},
): Promise<TestUser> {
  const { prisma } = await import('../../src/lib/prisma.js');
  const { TERMS_VERSION } = await import('../../src/modules/account/terms.js');
  const { signAccessToken } = await import('../../src/plugins/auth.js');
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const accountType = options.accountType ?? 'participant';
  const handle = options.handle ?? `u_${suffix}`;
  const user = await prisma.user.create({
    data: {
      id: randomUUID(),
      email: options.email ?? `${handle}@example.test`,
      // bcrypt hash of "password123" (cost 4) — keeps tests fast.
      passwordHash: '$2a$04$zGeI3IgOtrEFYe4Lf241bOblGeoY8HgqqAMzKV7ki9rwAwQn9Tps.',
      handle,
      displayName: `Test ${handle}`,
      avatarColor: '#3C3C3B',
      accountType,
      emailVerifiedAt: options.emailVerified === false ? null : new Date(),
      // The Terms of Use in force are accepted unless the test says otherwise.
      ...(options.termsAccepted === false ? {} : { termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }),
    },
  });
  const accessToken = signAccessToken({
    id: user.id,
    handle: user.handle,
    accountType,
    authVersion: user.authVersion,
  });
  return {
    id: user.id,
    email: user.email,
    handle: user.handle,
    accountType,
    accessToken,
    headers: { authorization: `Bearer ${accessToken}` },
  };
}
