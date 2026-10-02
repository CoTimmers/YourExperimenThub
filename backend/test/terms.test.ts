import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TERMS_ERROR_CODES as FRONTEND_TERMS_ERROR_CODES, TERMS_VERSION as FRONTEND_TERMS_VERSION } from '../../frontend/src/lib/terms.ts';
import { TERMS_ERROR_CODES, TERMS_VERSION } from '../src/modules/account/terms.js';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { bearer, registerBody } from './helpers/session.js';

// The Terms of Use (API-CONTRACT.md "Terms of Use"): accepted at
// registration (the version the form showed), recorded with the account and
// in its data export; an account that has not accepted the version in force
// may read, accept it, download or delete its data — nothing else changes
// (403 TERMS_NOT_ACCEPTED) until it accepts.
describe('Terms of Use', () => {
  let app: FastifyInstance;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
  });

  afterAll(async () => {
    await app.close();
  });

  const register = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/v1/auth/register', payload });
  const accept = (user: TestUser, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/v1/account/terms', headers: user.headers, payload });
  const renameChannel = (user: TestUser) =>
    app.inject({ method: 'PATCH', url: '/api/v1/channels/me', headers: user.headers, payload: { displayName: 'Renamed lab' } });
  const exportOf = async (user: TestUser) => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/account/export', headers: user.headers });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as { consents: Record<string, unknown> };
  };

  it('keeps the web app on the same version and error codes', () => {
    expect(FRONTEND_TERMS_VERSION).toBe(TERMS_VERSION);
    expect(FRONTEND_TERMS_ERROR_CODES).toEqual(TERMS_ERROR_CODES);
  });

  it('requires accepting the version in force at registration, for both account types, and records it', async () => {
    for (const accountType of ['participant', 'researcher'] as const) {
      const { termsVersion: _omitted, ...withoutTerms } = registerBody({ accountType });
      const missing = await register(withoutTerms);
      expect(missing.statusCode, accountType).toBe(400);
      expect(missing.json().error.message).toMatch(/Accept the Terms of Use/);

      // A form older than the terms in force: nothing is created, the page reloads.
      const stale = registerBody({ accountType, termsVersion: '2000-01-01' });
      const changed = await register(stale as unknown as Record<string, unknown>);
      expect(changed.statusCode, accountType).toBe(409);
      expect(changed.json().error.code).toBe('TERMS_CHANGED');
      expect(await prisma.user.count({ where: { email: stale.email } })).toBe(0);

      const before = Date.now();
      const body = registerBody({ accountType });
      const created = await register(body as unknown as Record<string, unknown>);
      expect(created.statusCode, created.body).toBe(201);
      const user = created.json().user;
      expect(user.termsVersion).toBe(TERMS_VERSION);
      expect(Date.parse(user.termsAcceptedAt)).toBeGreaterThanOrEqual(before - 1_000);
      const stored = await prisma.user.findUniqueOrThrow({ where: { email: body.email } });
      expect(stored.termsVersion).toBe(TERMS_VERSION);
    }
  });

  it('refuses every change of an account that has not accepted the version in force, until it accepts', async () => {
    const researcher = await createTestUser({ accountType: 'researcher', termsAccepted: false });

    // Reading works, and says which version was accepted ("" = none).
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: researcher.headers });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ termsVersion: '', termsAcceptedAt: null });

    // Any state-changing request is refused before it does anything.
    const refused = await renameChannel(researcher);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('TERMS_NOT_ACCEPTED');
    const study = await app.inject({
      method: 'PUT',
      url: '/api/v1/research/experiments/terms-gate-study/database',
      headers: researcher.headers,
      payload: { experiment: {}, database: {} },
    });
    expect(study.statusCode).toBe(403);
    expect(study.json().error.code).toBe('TERMS_NOT_ACCEPTED');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: researcher.id } })).displayName).not.toBe('Renamed lab');

    // The account's own data stays reachable: the export (a GET) and the deletion (checked further: wrong password).
    expect((await exportOf(researcher)).consents).toMatchObject({ termsVersion: '', termsAcceptedAt: null });
    const deletion = await app.inject({ method: 'DELETE', url: '/api/v1/account', headers: researcher.headers, payload: { password: 'not-the-password' } });
    expect(deletion.statusCode).toBe(403);
    expect(deletion.json().error.code).toBe('INVALID_PASSWORD');

    // Accepting: only the version in force, nothing else in the body.
    expect((await accept(researcher, { version: '2000-01-01' })).json().error.code).toBe('TERMS_CHANGED');
    expect((await accept(researcher, { version: TERMS_VERSION, extra: true })).statusCode).toBe(400);
    expect((await accept(researcher, {})).statusCode).toBe(400);
    const accepted = await accept(researcher, { version: TERMS_VERSION });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json().user.termsVersion).toBe(TERMS_VERSION);
    const acceptedAt = accepted.json().user.termsAcceptedAt as string;

    // The same token works again, and the record is in the export.
    expect((await renameChannel(researcher)).statusCode).toBe(200);
    expect((await exportOf(researcher)).consents).toMatchObject({ termsVersion: TERMS_VERSION, termsAcceptedAt: acceptedAt });

    // Accepting again keeps the first time.
    const again = await accept(researcher, { version: TERMS_VERSION });
    expect(again.json().user.termsAcceptedAt).toBe(acceptedAt);
  });

  it('asks again when the version in force changes (an older acceptance does not count)', async () => {
    const participant = await createTestUser({ accountType: 'participant' });
    const patch = (contactAgain: boolean) =>
      app.inject({ method: 'PATCH', url: '/api/v1/account', headers: bearer(participant.accessToken), payload: { contactAgain } });
    const rename = () => renameChannel({ ...participant, headers: bearer(participant.accessToken) } as TestUser);
    expect((await patch(true)).statusCode).toBe(200);
    // The account accepted an earlier version.
    await prisma.user.update({ where: { id: participant.id }, data: { termsVersion: '2000-01-01' } });
    const refused = await rename();
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('TERMS_NOT_ACCEPTED');
    // Withdrawing the contact consent never waits for the Terms (GDPR: as easy as giving it).
    const withdrawn = await patch(false);
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: participant.id } })).contactAgain).toBe(false);
    expect((await accept(participant, { version: TERMS_VERSION })).statusCode).toBe(200);
    expect((await rename()).statusCode).not.toBe(403);
  });

  it('counts an account that has not accepted them as anonymous where a route allows both (the administration stays hidden, reads included)', async () => {
    const admin = await createTestUser({ accountType: 'researcher', termsAccepted: false });
    await prisma.user.update({ where: { id: admin.id }, data: { isAdmin: true } });
    const other = await createTestUser();
    const action = await app.inject({ method: 'POST', url: `/api/v1/admin/users/${other.id}/suspend`, headers: admin.headers });
    expect(action.statusCode).toBe(404);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).suspendedAt).toBeNull();
    // The lists too (every email address): the same not-found answer until the terms are accepted (REVIEW-D 10).
    const unknown = await app.inject({ method: 'GET', url: '/api/v1/admin/nothing-here' });
    for (const url of ['/api/v1/admin/users', '/api/v1/admin/videos', '/api/v1/admin/studies']) {
      const list = await app.inject({ method: 'GET', url, headers: admin.headers });
      expect(list.statusCode, url).toBe(404);
      expect(list.json(), url).toEqual(unknown.json());
    }
    expect((await accept(admin, { version: TERMS_VERSION })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/users', headers: admin.headers })).statusCode).toBe(200);
  });
});
