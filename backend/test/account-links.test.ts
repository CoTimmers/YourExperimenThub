import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_TOKEN_LENGTH as FRONTEND_TOKEN_LENGTH,
  AUTH_ERROR_CODES as FRONTEND_AUTH_ERROR_CODES,
} from '../../frontend/src/lib/accountLinks.ts';
import { createTestUser, type TestUser } from './helpers/integration.js';
import { multipartBody, mp4Bytes } from './helpers/media.js';
import { createExperiment, experimentDraft, jsonResponse, putExperiment, videoRow } from './helpers/research.js';
import { bearer, buildTestAppWith, loginUser, refreshSession, registerUser } from './helpers/session.js';

// Password reset and email confirmation (API-CONTRACT.md "Auth"): one-time
// links (hashed, single use, expiring, superseded by a newer one), answers
// that never tell whether an account exists, the researcher actions that need
// a confirmed address and the participant flows that never do, the dev-only
// link output, and no token in any log line.

const backendRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsxLoader = join(backendRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

type Emails = typeof import('../src/modules/auth/account-emails.js');
type Config = typeof import('../src/config.js')['config'];
type Prisma = typeof import('../src/lib/prisma.js')['prisma'];

let app: FastifyInstance;
let prisma: Prisma;
let config: Config;
let emails: Emails;
const logLines: string[] = [];

beforeAll(async () => {
  app = await buildTestAppWith({
    logStream: new Writable({
      write(chunk, _encoding, done) {
        logLines.push(...String(chunk).split('\n').filter(Boolean));
        done();
      },
    }),
  });
  ({ prisma } = await import('../src/lib/prisma.js'));
  ({ config } = await import('../src/config.js'));
  emails = await import('../src/modules/auth/account-emails.js');
});

afterAll(async () => {
  await app.close();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The token of the last dev-only link sent to `email` for `purpose` (after the background sends settled). */
async function lastLink(email: string, purpose: 'password_reset' | 'email_verification'): Promise<{ url: URL; token: string } | null> {
  await emails.waitForAccountEmails();
  const link = [...emails.devEmailLinks.recent].reverse().find((entry) => entry.to === email && entry.purpose === purpose);
  if (!link) return null;
  const url = new URL(link.url);
  return { url, token: url.hash.slice(1) };
}

const linksTo = (email: string) => emails.devEmailLinks.recent.filter((entry) => entry.to === email).length;
const forgot = (email: string, extra: Record<string, unknown> = {}) =>
  app.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', payload: { email, ...extra } });
const reset = (token: string, password: string) =>
  app.inject({ method: 'POST', url: '/api/v1/auth/password/reset', payload: { token, password } });
const verify = (token: string) => app.inject({ method: 'POST', url: '/api/v1/auth/email/verify', payload: { token } });
const check = (token: string, purpose: string = 'password_reset') =>
  app.inject({ method: 'POST', url: '/api/v1/auth/account-links/check', payload: { token, purpose } });
const resend = (accessToken: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: 'POST', url: '/api/v1/auth/email/verification', headers: bearer(accessToken), payload });
const me = (accessToken: string) => app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(accessToken) });

async function registered(overrides: Parameters<typeof registerUser>[1] = {}) {
  const { response, body, refreshToken } = await registerUser(app, overrides);
  expect(response.statusCode, response.body).toBe(201);
  const json = response.json() as { user: { id: string; emailVerified: boolean }; accessToken: string };
  return { ...json, email: body.email, password: body.password, refreshToken };
}

describe('email confirmation', () => {
  it('sends a link at registration, in the language of the study link; opening it confirms the address once', async () => {
    const participant = await registered({ accountType: 'participant', language: 'fr' });
    expect(participant.user.emailVerified).toBe(false);
    const link = await lastLink(participant.email, 'email_verification');
    expect(link?.url.pathname).toBe('/verify-email');
    expect(link?.url.searchParams.get('lang')).toBe('fr');
    expect(link?.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Only the hash is stored.
    const row = await prisma.accountToken.findFirstOrThrow({ where: { userId: participant.user.id } });
    expect(row.tokenHash).toBe(sha256(link!.token));
    expect(JSON.stringify(row)).not.toContain(link!.token);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(48 * 3600_000);

    const opened = await verify(link!.token);
    expect(opened.statusCode, opened.body).toBe(200);
    expect(opened.json()).toEqual({ emailVerified: true });
    expect((await me(participant.accessToken)).json().user.emailVerified).toBe(true);
    // Single use.
    const again = await verify(link!.token);
    expect(again.statusCode).toBe(400);
    expect(again.json().error.code).toBe('INVALID_TOKEN');
    // Already confirmed: nothing to resend.
    expect((await resend(participant.accessToken)).statusCode).toBe(409);
  });

  it('writes a researcher\'s link in English and refuses unknown, malformed and expired links alike', async () => {
    const researcher = await registered({ accountType: 'researcher' });
    const link = await lastLink(researcher.email, 'email_verification');
    expect(link?.url.searchParams.has('lang')).toBe(false);
    for (const token of ['x'.repeat(43), 'not a token', link!.token.slice(0, 20)]) {
      const response = await verify(token);
      expect(response.statusCode, token).toBe(400);
      expect(response.json().error.code).toBe('INVALID_TOKEN');
    }
    await prisma.accountToken.updateMany({ where: { userId: researcher.user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await verify(link!.token)).json().error.code).toBe('INVALID_TOKEN');
    expect((await me(researcher.accessToken)).json().user.emailVerified).toBe(false);
  });

  it('resends a link that replaces the previous one, at most 3 an hour per account', async () => {
    const researcher = await registered({ accountType: 'researcher' }); // link 1 of the hour
    const first = await lastLink(researcher.email, 'email_verification');
    const sent = await resend(researcher.accessToken, { language: 'de' }); // link 2
    expect(sent.statusCode, sent.body).toBe(202);
    expect(sent.json()).toEqual({ status: 'sent' });
    const second = await lastLink(researcher.email, 'email_verification');
    expect(second?.token).not.toBe(first?.token);
    expect(second?.url.searchParams.get('lang')).toBe('de');
    // The earlier link stopped working.
    expect((await verify(first!.token)).statusCode).toBe(400);
    expect((await resend(researcher.accessToken)).statusCode).toBe(202); // link 3
    const capped = await resend(researcher.accessToken);
    expect(capped.statusCode).toBe(429);
    expect(capped.json().error.code).toBe('RATE_LIMITED');
    expect(Number(capped.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(capped.headers['retry-after'])).toBeLessThanOrEqual(3600);
    const latest = await lastLink(researcher.email, 'email_verification');
    expect((await verify(latest!.token)).statusCode).toBe(200);
  });

  it('needs a session to resend, and accepts only the documented fields', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/email/verification', payload: {} })).statusCode).toBe(401);
    const participant = await registered();
    expect((await resend(participant.accessToken, { language: 'xx' })).statusCode).toBe(400);
    expect((await resend(participant.accessToken, { email: 'other@example.test' })).statusCode).toBe(400);
  });
});

describe('forgot password', () => {
  it('answers the same for unknown and existing addresses and emails only the existing account', async () => {
    const participant = await registered();
    const unknown = await forgot('nobody-here@example.test');
    const known = await forgot(participant.email.toUpperCase(), { language: 'nl' });
    for (const response of [unknown, known]) {
      expect(response.statusCode).toBe(202);
      expect(response.json()).toEqual({ status: 'accepted' });
    }
    expect(Object.keys(unknown.headers).sort()).toEqual(Object.keys(known.headers).sort());
    expect(await lastLink('nobody-here@example.test', 'password_reset')).toBeNull();
    const link = await lastLink(participant.email, 'password_reset');
    expect(link?.url.pathname).toBe('/reset-password');
    expect(link?.url.searchParams.get('lang')).toBe('nl');
    const row = await prisma.accountToken.findFirstOrThrow({ where: { userId: participant.user.id, purpose: 'password_reset' } });
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(3600_000);
    // A malformed address is a 400 whatever exists (it says nothing about accounts).
    expect((await forgot('not-an-email')).statusCode).toBe(400);
  });

  it('sends an account at most 3 reset emails an hour, still answering 202', async () => {
    const participant = await registered();
    const before = linksTo(participant.email);
    for (let index = 0; index < 5; index += 1) expect((await forgot(participant.email)).statusCode).toBe(202);
    await emails.waitForAccountEmails();
    expect(linksTo(participant.email) - before).toBe(3);
  });

  it('sends nothing to an account being deleted', async () => {
    const participant = await registered();
    await prisma.user.update({ where: { id: participant.user.id }, data: { deletionRequestedAt: new Date() } });
    expect((await forgot(participant.email)).statusCode).toBe(202);
    expect(await lastLink(participant.email, 'password_reset')).toBeNull();
  });
});

describe('password reset', () => {
  it('sets the new password, ends every session, clears the re-authentication lock and confirms the address', async () => {
    const participant = await registered();
    await prisma.user.update({
      where: { id: participant.user.id },
      data: { reauthFailures: 9, reauthLockedUntil: new Date(Date.now() + 3600_000) },
    });
    await forgot(participant.email);
    const link = await lastLink(participant.email, 'password_reset');

    // Same strength rules as registration; a refused password does not use the link.
    const weak = await reset(link!.token, 'short');
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error.code).toBe('VALIDATION');

    const done = await reset(link!.token, 'a-new-password-1');
    expect(done.statusCode, done.body).toBe(204);
    expect((await me(participant.accessToken)).statusCode).toBe(401);
    expect((await refreshSession(app, participant.refreshToken)).statusCode).toBe(401);
    expect((await loginUser(app, participant.email, participant.password)).response.statusCode).toBe(401);
    const signedIn = await loginUser(app, participant.email, 'a-new-password-1');
    expect(signedIn.response.statusCode).toBe(200);
    expect(signedIn.response.json().user.emailVerified).toBe(true);
    const account = await prisma.user.findUniqueOrThrow({ where: { id: participant.user.id } });
    expect(account.reauthFailures).toBe(0);
    expect(account.reauthLockedUntil).toBeNull();
    // Single use.
    const reused = await reset(link!.token, 'another-password-2');
    expect(reused.statusCode).toBe(400);
    expect(reused.json().error.code).toBe('INVALID_TOKEN');
  });

  it('refuses a link replaced by a newer request, an expired one, and one sent before a password change', async () => {
    const participant = await registered();
    await forgot(participant.email);
    const first = await lastLink(participant.email, 'password_reset');
    await forgot(participant.email);
    const second = await lastLink(participant.email, 'password_reset');
    expect((await reset(first!.token, 'a-new-password-1')).json().error.code).toBe('INVALID_TOKEN');

    await prisma.accountToken.updateMany({
      where: { tokenHash: sha256(second!.token) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await reset(second!.token, 'a-new-password-1')).json().error.code).toBe('INVALID_TOKEN');

    await forgot(participant.email);
    const third = await lastLink(participant.email, 'password_reset');
    const changed = await app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/password',
      headers: bearer(participant.accessToken),
      payload: { currentPassword: participant.password, newPassword: 'changed-password-9' },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await reset(third!.token, 'a-new-password-1')).json().error.code).toBe('INVALID_TOKEN');
    expect((await loginUser(app, participant.email, 'changed-password-9')).response.statusCode).toBe(200);
  });

  it('tells the address its password was changed, after a reset (in the link\'s language) and a change, without any link (REVIEW-D 5)', async () => {
    const notices = (email: string) => emails.devEmailNotices.recent.filter((notice) => notice.to === email);
    const participant = await registered();
    await forgot(participant.email, { language: 'de' });
    const link = await lastLink(participant.email, 'password_reset');
    // A refused link changes nothing and tells nothing.
    expect((await reset('x'.repeat(43), 'a-new-password-1')).statusCode).toBe(400);
    await emails.waitForAccountEmails();
    expect(notices(participant.email)).toEqual([]);

    const done = await app.inject({
      method: 'POST', url: '/api/v1/auth/password/reset', payload: { token: link!.token, password: 'a-new-password-1', language: 'de' },
    });
    expect(done.statusCode, done.body).toBe(204);
    await emails.waitForAccountEmails();
    expect(notices(participant.email).map((notice) => notice.subject)).toEqual(['Ihr Passwort wurde geändert']);

    const signedIn = await loginUser(app, participant.email, 'a-new-password-1');
    const accessToken = signedIn.response.json().accessToken as string;
    const change = (currentPassword: string) => app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/password',
      headers: bearer(accessToken),
      payload: { currentPassword, newPassword: 'changed-password-9' },
    });
    expect((await change('not-the-password')).statusCode).toBe(401);
    await emails.waitForAccountEmails();
    expect(notices(participant.email)).toHaveLength(1);
    expect((await change('a-new-password-1')).statusCode).toBe(200);
    await emails.waitForAccountEmails();
    expect(notices(participant.email).map((notice) => notice.subject)).toEqual(['Ihr Passwort wurde geändert', 'Your password was changed']);
    for (const notice of notices(participant.email)) {
      expect(notice.text).not.toMatch(/https?:\/\//);
      expect(notice.text).not.toContain(link!.token);
    }
  });

  it('a verification link does not reset a password, nor a reset link confirm an address', async () => {
    const participant = await registered();
    const confirmation = await lastLink(participant.email, 'email_verification');
    expect((await reset(confirmation!.token, 'a-new-password-1')).statusCode).toBe(400);
    await forgot(participant.email);
    const resetLink = await lastLink(participant.email, 'password_reset');
    expect((await verify(resetLink!.token)).statusCode).toBe(400);
    // Both still work for their own purpose.
    expect((await verify(confirmation!.token)).statusCode).toBe(200);
    expect((await reset(resetLink!.token, 'a-new-password-1')).statusCode).toBe(204);
  });

  it('two resets racing on one link: exactly one wins', async () => {
    const participant = await registered();
    await forgot(participant.email);
    const link = await lastLink(participant.email, 'password_reset');
    const results = await Promise.all([reset(link!.token, 'racing-password-1'), reset(link!.token, 'racing-password-2')]);
    expect(results.map((response) => response.statusCode).sort()).toEqual([204, 400]);
  });

  it('a reset racing new links of the same account waits instead of deadlocking (REVIEW-D 3)', async () => {
    const { issueAccountToken } = await import('../src/modules/auth/account-tokens.js');
    const statuses: number[] = [];
    for (let round = 0; round < 15; round += 1) {
      const user = await createTestUser({ accountType: 'participant' });
      const first = await issueAccountToken(user.id, 'password_reset', new Date(), { hourlyCap: false });
      if (first.status !== 'issued') throw new Error('no link issued');
      const claim = reset(first.token, 'racing-password-1');
      // Issuance locks the account, then its links; the claim must take them in the same order.
      const issues = Array.from({ length: 4 }, (_, index) => new Promise((resolve) => setTimeout(resolve, index * 3 + (round % 7)))
        .then(() => issueAccountToken(user.id, 'password_reset', new Date(), { hourlyCap: false })));
      const [response, ...issued] = await Promise.all([claim, ...issues]);
      statuses.push(response.statusCode);
      for (const result of issued) expect(result.status).toBe('issued');
    }
    // Each reset either won (204) or found its link replaced by a newer one (400) — never a 500.
    expect(statuses.filter((status) => status !== 204 && status !== 400)).toEqual([]);
  });

  it('account deletion removes the account\'s links', async () => {
    const participant = await registered();
    await forgot(participant.email);
    const link = await lastLink(participant.email, 'password_reset');
    const deleted = await app.inject({
      method: 'DELETE',
      url: '/api/v1/account',
      headers: bearer(participant.accessToken),
      payload: { password: participant.password, choice: 'withdraw' },
    });
    expect([202, 204]).toContain(deleted.statusCode);
    expect(await prisma.accountToken.count({ where: { userId: participant.user.id } })).toBe(0);
    expect((await reset(link!.token, 'a-new-password-1')).statusCode).toBe(400);
  });
});

describe('checking a link without using it', () => {
  const unusable: string[] = [];
  const expectUnusable = (response: { statusCode: number; body: string; json: () => any }, what: string) => {
    expect(response.statusCode, what).toBe(400);
    expect(response.json().error.code, what).toBe('INVALID_TOKEN');
    unusable.push(response.body);
  };

  it('says a usable link works and until when, as often as asked, and never uses it', async () => {
    const participant = await registered();
    await forgot(participant.email);
    const link = await lastLink(participant.email, 'password_reset');
    const row = await prisma.accountToken.findUniqueOrThrow({ where: { tokenHash: sha256(link!.token) } });
    for (let index = 0; index < 3; index += 1) {
      const checked = await check(link!.token);
      expect(checked.statusCode, checked.body).toBe(200);
      expect(checked.json()).toEqual({ valid: true, expiresAt: row.expiresAt.toISOString() });
    }
    expect((await prisma.accountToken.findUniqueOrThrow({ where: { id: row.id } })).consumedAt).toBeNull();
    expect((await reset(link!.token, 'a-new-password-1')).statusCode).toBe(204);
    // Used now.
    expectUnusable(await check(link!.token), 'a used reset link');

    const confirmation = await lastLink(participant.email, 'email_verification');
    expect((await check(confirmation!.token, 'email_verification')).statusCode).toBe(200);
    expect((await verify(confirmation!.token)).statusCode).toBe(200);
    expectUnusable(await check(confirmation!.token, 'email_verification'), 'a used confirmation link');
  });

  it('answers one 400 for an unknown, malformed, expired, replaced or wrong-purpose link and an account being deleted', async () => {
    const participant = await registered();
    const confirmation = await lastLink(participant.email, 'email_verification');
    await forgot(participant.email);
    const first = await lastLink(participant.email, 'password_reset');
    await forgot(participant.email);
    const second = await lastLink(participant.email, 'password_reset');

    expectUnusable(await check('x'.repeat(43)), 'an unknown link');
    expectUnusable(await check('not a token'), 'a malformed link');
    expectUnusable(await check(second!.token.slice(0, 20)), 'a truncated link');
    expectUnusable(await check(first!.token), 'a replaced link');
    expectUnusable(await check(second!.token, 'email_verification'), 'a reset link checked as a confirmation');
    expectUnusable(await check(confirmation!.token), 'a confirmation link checked as a reset');
    expect((await check(second!.token)).statusCode).toBe(200);

    await prisma.accountToken.updateMany({ where: { tokenHash: sha256(second!.token) }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expectUnusable(await check(second!.token), 'an expired link');
    expect((await reset(second!.token, 'a-new-password-1')).statusCode).toBe(400);

    await forgot(participant.email);
    const third = await lastLink(participant.email, 'password_reset');
    expect((await check(third!.token)).statusCode).toBe(200);
    await prisma.user.update({ where: { id: participant.user.id }, data: { deletionRequestedAt: new Date() } });
    expectUnusable(await check(third!.token), 'the link of an account being deleted');
    expectUnusable(await check(confirmation!.token, 'email_verification'), 'the confirmation link of an account being deleted');
    expect((await reset(third!.token, 'a-new-password-1')).statusCode).toBe(400);

    // One answer for every case: nothing tells them apart.
    expect(new Set(unusable).size).toBe(1);
  });

  it('agrees with the reset for a suspended account (an administrator may send it a link)', async () => {
    const participant = await registered();
    await forgot(participant.email);
    const link = await lastLink(participant.email, 'password_reset');
    await prisma.user.update({ where: { id: participant.user.id }, data: { suspendedAt: new Date() } });
    expect((await check(link!.token)).statusCode).toBe(200);
    expect((await reset(link!.token, 'a-new-password-1')).statusCode).toBe(204);
  });

  it('accepts only a token and a known purpose', async () => {
    const participant = await registered();
    const link = await lastLink(participant.email, 'email_verification');
    for (const payload of [
      { token: link!.token },
      { token: link!.token, purpose: 'login' },
      { token: link!.token, purpose: 'email_verification', email: participant.email },
      { token: 'x'.repeat(201), purpose: 'email_verification' },
      { purpose: 'email_verification' },
    ]) {
      const response = await app.inject({ method: 'POST', url: '/api/v1/auth/account-links/check', payload });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION');
    }
    expect((await check(link!.token, 'email_verification')).statusCode).toBe(200);
  });
});

describe('what needs a confirmed address', () => {
  const forbiddenUnverified = (response: { statusCode: number; json: () => any }) => {
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('EMAIL_NOT_VERIFIED');
  };

  it('blocks an unconfirmed researcher from creating, publishing, inviting, uploading, building environments and publishing algorithms', async () => {
    const researcher = await createTestUser({ accountType: 'researcher', emailVerified: false });
    forbiddenUnverified(await putExperiment(app, researcher, experimentDraft()));

    // A study created before (e.g. while the requirement was off) can be edited but not published.
    await prisma.user.update({ where: { id: researcher.id }, data: { emailVerifiedAt: new Date() } });
    const { draft } = await createExperiment(app, researcher, { participantMode: 'emailInvites', participantEmails: ['p@example.test'] });
    await prisma.user.update({ where: { id: researcher.id }, data: { emailVerifiedAt: null } });
    expect((await putExperiment(app, researcher, { ...draft, name: 'Renamed' })).statusCode).toBe(200);
    forbiddenUnverified(await app.inject({
      method: 'PATCH', url: `/api/v1/research/experiments/${draft.id}`, headers: researcher.headers, payload: { status: 'published' },
    }));
    forbiddenUnverified(await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/invitations/send`, headers: researcher.headers, payload: {},
    }));
    const upload = multipartBody([
      { name: 'title', value: 'Clip' },
      { name: 'file', filename: 'clip.mp4', contentType: 'video/mp4', data: mp4Bytes() },
    ]);
    forbiddenUnverified(await app.inject({
      method: 'POST', url: '/api/v1/videos', headers: { ...researcher.headers, ...upload.headers }, payload: upload.payload,
    }));
    forbiddenUnverified(await app.inject({
      method: 'POST', url: '/api/v1/research/environments', headers: researcher.headers, payload: { name: 'env', requirements: 'tabulate==0.9.0' },
    }));
    forbiddenUnverified(await app.inject({
      method: 'POST', url: '/api/v1/research/environments/env-x/rebuild', headers: researcher.headers, payload: {},
    }));
    // The public algorithm catalog (REVIEW-D 2): refused before the source is validated.
    forbiddenUnverified(await app.inject({
      method: 'POST',
      url: '/api/v1/research/published-algorithms',
      headers: researcher.headers,
      payload: { name: 'spam', description: 'visit evil', source: 'def rank(context):\n    return []\n' },
    }));
    expect(await prisma.publishedRecommenderAlgorithm.count({ where: { ownerId: researcher.id } })).toBe(0);
    // Archiving needs nothing.
    const archived = await app.inject({
      method: 'PATCH', url: `/api/v1/research/experiments/${draft.id}`, headers: researcher.headers, payload: { status: 'archived' },
    });
    expect(archived.statusCode, archived.body).toBe(200);
  });

  it('lets a researcher create a study once the address is confirmed', async () => {
    const researcher = await registered({ accountType: 'researcher' });
    const user: TestUser = {
      id: researcher.user.id, email: researcher.email, handle: '', accountType: 'researcher',
      accessToken: researcher.accessToken, headers: bearer(researcher.accessToken),
    };
    forbiddenUnverified(await putExperiment(app, user, experimentDraft()));
    const link = await lastLink(researcher.email, 'email_verification');
    expect((await verify(link!.token)).statusCode).toBe(200);
    // The same access token: the confirmation is read per request.
    expect((await putExperiment(app, user, experimentDraft())).statusCode).toBe(200);
  });

  it('never blocks a participant: an unconfirmed account joins a published study', async () => {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const consent = 'Study information.';
    const { draft } = await createExperiment(app, researcher, { status: 'published', consentText: consent }, { videos: [videoRow('x', 'video-1')] });
    const participant = await registered();
    expect(participant.user.emailVerified).toBe(false);
    const joined = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/assignment`,
      headers: bearer(participant.accessToken),
      payload: { consentTextHash: sha256(consent) },
    });
    expect(joined.statusCode, joined.body).toBe(200);
  });

  it('lets every researcher work when the operator turned the requirement off', async () => {
    const researcher = await createTestUser({ accountType: 'researcher', emailVerified: false });
    config.EMAIL_VERIFICATION_REQUIRED = false;
    try {
      expect((await putExperiment(app, researcher, experimentDraft())).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/api/v1/capabilities' })).json().emailVerificationRequired).toBe(false);
    } finally {
      config.EMAIL_VERIFICATION_REQUIRED = true;
    }
  });
});

describe('email delivery', () => {
  it('prints dev-only links outside production, never in production', () => {
    expect(emails.accountEmailDelivery({ NODE_ENV: 'development', RESEND_API_KEY: '' })).toBe('dev-log');
    expect(emails.accountEmailDelivery({ NODE_ENV: 'test', RESEND_API_KEY: '' })).toBe('dev-log');
    expect(emails.accountEmailDelivery({ NODE_ENV: 'production', RESEND_API_KEY: '' })).toBe('unavailable');
    expect(emails.accountEmailDelivery({ NODE_ENV: 'production', RESEND_API_KEY: 're_key' })).toBe('provider');
    const lines = emails.devEmailLinkLines({ to: 'a@example.test', purpose: 'password_reset', url: 'http://localhost:5173/reset-password#abc' });
    expect(lines.split('\n').filter(Boolean).every((line) => line.startsWith('[dev-only] '))).toBe(true);
    expect(lines).toContain('http://localhost:5173/reset-password#abc');
    expect(lines).toContain('never prints it');
  });

  it('writes the dev-only link to the standard output of a server without a provider', async () => {
    const written: string[] = [];
    const original = emails.devEmailLinks.write;
    emails.devEmailLinks.write = (text) => { written.push(text); };
    try {
      const participant = await registered();
      await emails.waitForAccountEmails();
      const link = await lastLink(participant.email, 'email_verification');
      expect(written.join('')).toContain(`[dev-only] ${link!.url.toString()}`);
    } finally {
      emails.devEmailLinks.write = original;
    }
  });

  it('a production server without a provider offers neither feature and prints nothing', async () => {
    const participant = await registered();
    const before = emails.devEmailLinks.recent.length;
    const written: string[] = [];
    const original = emails.devEmailLinks.write;
    emails.devEmailLinks.write = (text) => { written.push(text); };
    config.NODE_ENV = 'production';
    try {
      const capabilities = (await app.inject({ method: 'GET', url: '/api/v1/capabilities' })).json();
      expect(capabilities.accountEmails).toBe(false);
      for (const response of [await forgot(participant.email), await resend(participant.accessToken)]) {
        expect(response.statusCode).toBe(503);
        expect(response.json().error.code).toBe('EMAIL_DELIVERY_UNAVAILABLE');
      }
      // Registration still works; no link is issued.
      const other = await registered();
      expect(await prisma.accountToken.count({ where: { userId: other.user.id } })).toBe(0);
      await emails.waitForAccountEmails();
      expect(emails.devEmailLinks.recent.length).toBe(before);
      expect(written).toEqual([]);
    } finally {
      config.NODE_ENV = 'test';
      emails.devEmailLinks.write = original;
    }
  });

  it('says loudly at startup what a production server without a provider cannot do', async () => {
    const { emailDeliveryWarning } = await import('../src/config.js');
    expect(emailDeliveryWarning({ NODE_ENV: 'development', RESEND_API_KEY: '', EMAIL_VERIFICATION_REQUIRED: true })).toBeNull();
    expect(emailDeliveryWarning({ NODE_ENV: 'production', RESEND_API_KEY: 're_key', EMAIL_VERIFICATION_REQUIRED: true })).toBeNull();
    expect(emailDeliveryWarning({ NODE_ENV: 'production', RESEND_API_KEY: '', EMAIL_VERIFICATION_REQUIRED: true }))
      .toMatch(/NOT CONFIGURED.*cannot create or publish studies.*EMAIL_VERIFICATION_REQUIRED=false/s);
    expect(emailDeliveryWarning({ NODE_ENV: 'production', RESEND_API_KEY: '', EMAIL_VERIFICATION_REQUIRED: false }))
      .toMatch(/NOT CONFIGURED.*work without a confirmed address/s);
  });

  it('sends through the provider with a fixed subject, and no log line carries the token or the address', async () => {
    const participant = await registered();
    config.RESEND_API_KEY = 'resend-test-key';
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ id: 'email-1' }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      logLines.length = 0;
      expect((await forgot(participant.email, { language: 'fr' })).statusCode).toBe(202);
      await emails.waitForAccountEmails();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe('https://api.resend.com/emails');
      const sent = JSON.parse(String(init!.body)) as { from: string; to: string[]; subject: string; text: string; html: string };
      expect(sent.from).toBe(config.EMAIL_FROM);
      expect(sent.to).toEqual([participant.email]);
      expect(sent.subject).toBe('Réinitialisez votre mot de passe');
      const token = /#([A-Za-z0-9_-]{43})/.exec(sent.text)![1]!;
      expect(sent.html).toContain(`/reset-password?lang=fr#${token}`);
      // Nothing printed: the provider got it.
      expect(await lastLink(participant.email, 'password_reset')).toBeNull();

      // A provider failure is logged — without the token or the address.
      fetchMock.mockImplementation(async () => new Response(`bad request for ${participant.email} #${token}`, { status: 422 }));
      expect((await forgot(participant.email)).statusCode).toBe(202);
      await emails.waitForAccountEmails();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(logLines.some((line) => line.includes('account email delivery failed'))).toBe(true);
      const log = logLines.join('\n');
      expect(log).not.toContain(token);
      expect(log).not.toContain(participant.email);
      const resetToken = /#([A-Za-z0-9_-]{43})/.exec(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body)).text as string)![1]!;
      expect((await reset(resetToken, 'a-new-password-1')).statusCode).toBe(204);
      expect(logLines.join('\n')).not.toContain(resetToken);
    } finally {
      config.RESEND_API_KEY = '';
    }
  });

  it('writes both emails in the four languages, escaping the HTML part', async () => {
    const { ACCOUNT_EMAIL_STRINGS, accountEmailContent } = await import('../src/modules/auth/account-email-content.js');
    const subjects = new Set<string>();
    for (const purpose of ['password_reset', 'email_verification'] as const) {
      for (const language of ['en', 'fr', 'nl', 'de'] as const) {
        const content = accountEmailContent({ purpose, language, host: 'yeh.example', url: 'https://yeh.example/x?a=1&b="2"#tok' });
        expect(content.subject).toBe(ACCOUNT_EMAIL_STRINGS[purpose][language].subject);
        subjects.add(content.subject);
        expect(content.text).toContain('https://yeh.example/x?a=1&b="2"#tok');
        expect(content.text).toContain('yeh.example');
        expect(content.html).toContain(`<div lang="${language}">`);
        expect(content.html).toContain('href="https://yeh.example/x?a=1&amp;b=&quot;2&quot;#tok"');
        expect(content.html).not.toContain('"2"');
      }
    }
    expect(subjects.size).toBe(8);
  });

  it('writes the "password changed" notice in the four languages: no link, the operator\'s contact when configured', async () => {
    const { PASSWORD_CHANGED_EMAIL_STRINGS, passwordChangedEmailContent } = await import('../src/modules/auth/account-email-content.js');
    const subjects = new Set<string>();
    for (const language of ['en', 'fr', 'nl', 'de'] as const) {
      const content = passwordChangedEmailContent({ language, host: 'yeh.example', contact: 'privacy@yeh.example' });
      expect(content.subject).toBe(PASSWORD_CHANGED_EMAIL_STRINGS[language].subject);
      subjects.add(content.subject);
      expect(content.text).toContain('yeh.example');
      expect(content.text).toContain('(privacy@yeh.example)');
      expect(content.html).toContain(`<div lang="${language}">`);
      expect(content.html).not.toContain('href');
      expect(content.text).not.toMatch(/https?:\/\//);
      expect(passwordChangedEmailContent({ language, host: 'yeh.example', contact: '' }).text).not.toContain('()');
    }
    expect(subjects.size).toBe(4);
  });
});

describe('rate limits', () => {
  it('bounds forgot-password requests per client address', async () => {
    const limited = await buildTestAppWith({ rateLimit: true });
    try {
      const statuses: number[] = [];
      for (let index = 0; index < 11; index += 1) {
        const response = await limited.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', payload: { email: `n${index}@example.test` } });
        statuses.push(response.statusCode);
      }
      expect(statuses.slice(0, 10).every((status) => status === 202)).toBe(true);
      expect(statuses[10]).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it('bounds link checks per client address: 30 a minute', async () => {
    const limited = await buildTestAppWith({ rateLimit: true });
    try {
      const statuses: number[] = [];
      for (let index = 0; index < 31; index += 1) {
        const response = await limited.inject({
          method: 'POST', url: '/api/v1/auth/account-links/check', payload: { token: 'x'.repeat(43), purpose: 'password_reset' },
        });
        statuses.push(response.statusCode);
      }
      expect(statuses.slice(0, 30).every((status) => status === 400)).toBe(true);
      expect(statuses[30]).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe('personal data and the web app contract', () => {
  it('exports the confirmation time and the links sent, never a token or its hash', async () => {
    const participant = await registered();
    const link = await lastLink(participant.email, 'email_verification');
    await verify(link!.token);
    await forgot(participant.email);
    const resetLink = await lastLink(participant.email, 'password_reset');
    const exported = await app.inject({ method: 'GET', url: '/api/v1/account/export', headers: bearer(participant.accessToken) });
    expect(exported.statusCode).toBe(200);
    const body = exported.json();
    expect(typeof body.account.emailVerifiedAt).toBe('string');
    expect(body.emailLinks).toHaveLength(2);
    expect(body.emailLinks[0]).toEqual({
      purpose: 'email_verification', sentAt: expect.any(String), expiresAt: expect.any(String), usedOrReplacedAt: expect.any(String),
    });
    expect(body.emailLinks[1]).toMatchObject({ purpose: 'password_reset', usedOrReplacedAt: null });
    for (const secret of [link!.token, resetLink!.token, sha256(link!.token), sha256(resetLink!.token)]) {
      expect(exported.body).not.toContain(secret);
    }
  });

  it('agrees with the web app on the error codes and the token format', async () => {
    const { AUTH_ERROR_CODES } = await import('../src/modules/auth/schemas.js');
    const { ACCOUNT_TOKEN_PATTERN } = await import('../src/modules/auth/account-tokens.js');
    expect(FRONTEND_AUTH_ERROR_CODES).toEqual(AUTH_ERROR_CODES);
    expect(ACCOUNT_TOKEN_PATTERN.test('a'.repeat(FRONTEND_TOKEN_LENGTH))).toBe(true);
    expect(ACCOUNT_TOKEN_PATTERN.test('a'.repeat(FRONTEND_TOKEN_LENGTH + 1))).toBe(false);
  });
});

describe('operator command', () => {
  it('prints a one-time link instead of emailing it', async () => {
    const researcher = await createTestUser({ accountType: 'researcher', emailVerified: false });
    const run = (args: string[]) => spawnSync(
      process.execPath,
      ['--import', tsxLoader, join(backendRoot, 'src', 'cli', 'account-links.ts'), ...args],
      { cwd: backendRoot, env: { ...process.env, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 60_000 },
    );
    const printed = run(['verify-email', researcher.email.toUpperCase()]);
    expect(printed.status, printed.stderr).toBe(0);
    const url = new URL(printed.stdout.trim());
    expect(url.pathname).toBe('/verify-email');
    expect((await verify(url.hash.slice(1))).statusCode).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: researcher.id } })).emailVerifiedAt).not.toBeNull();

    const resetLink = run(['reset-password', researcher.email, '--language', 'fr']);
    expect(resetLink.status, resetLink.stderr).toBe(0);
    const resetUrl = new URL(resetLink.stdout.trim());
    expect(resetUrl.pathname).toBe('/reset-password');
    expect(resetUrl.searchParams.get('lang')).toBe('fr');
    expect((await reset(resetUrl.hash.slice(1), 'operator-reset-1')).statusCode).toBe(204);

    expect(run(['verify-email', 'nobody@example.test']).status).toBe(3);
    expect(run(['bogus', researcher.email]).status).toBe(2);
    expect(run(['verify-email', researcher.email, '--language', 'xx']).status).toBe(2);
  }, 180_000);
});
