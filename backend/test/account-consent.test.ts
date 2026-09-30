import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, videoRow } from './helpers/research.js';
import { bearer, registerBody, registerUser } from './helpers/session.js';

// Registration consents (API-CONTRACT.md "Auth", "Account"): the privacy
// notice box is required, the participant's "may contact me again" choice is
// stored with the account (timestamped), changed with PATCH /account, and a
// study snapshots it when the participant joins; a withdrawal reaches every
// study the account joined.
describe('registration and contact consent', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
    owner = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  const register = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/v1/auth/register', payload });
  const patchAccount = (token: string, payload: unknown) =>
    app.inject({ method: 'PATCH', url: '/api/v1/account', headers: bearer(token), payload: payload as Record<string, unknown> });
  const join = (token: string, experimentId: string) =>
    app.inject({ method: 'POST', url: `/api/v1/research/experiments/${experimentId}/assignment`, headers: bearer(token), payload: {} });

  it('requires the privacy notice box for both account types', async () => {
    for (const accountType of ['participant', 'researcher'] as const) {
      const { privacyNoticeAcknowledged: _omitted, ...withoutBox } = registerBody({ accountType });
      const missing = await register(withoutBox);
      expect(missing.statusCode, accountType).toBe(400);
      expect(missing.json().error.message).toMatch(/privacyNoticeAcknowledged/);
      const unticked = await register({ ...registerBody({ accountType }), privacyNoticeAcknowledged: false });
      expect(unticked.statusCode, accountType).toBe(400);
      expect(unticked.json().error.message).toMatch(/privacy notice/);
    }
  });

  it('stores the participant\'s contact consent with its time; researchers have none', async () => {
    const before = Date.now();
    const { response, body } = await registerUser(app, { accountType: 'participant', contactAgain: true });
    expect(response.statusCode, response.body).toBe(201);
    const user = response.json().user;
    expect(user).toMatchObject({ contactAgain: true, accountType: 'participant' });
    expect(Date.parse(user.contactAgainUpdatedAt)).toBeGreaterThanOrEqual(before - 1_000);
    const stored = await prisma.user.findUniqueOrThrow({ where: { email: body.email } });
    expect(stored.contactAgain).toBe(true);
    expect(stored.privacyNoticeAcknowledgedAt?.getTime()).toBeGreaterThanOrEqual(before - 1_000);

    // Off unless ticked.
    const { response: silent } = await registerUser(app, { accountType: 'participant' });
    expect(silent.json().user).toMatchObject({ contactAgain: false });

    // A researcher sending it is a 400 (strict per account type).
    const researcher = await register({ ...registerBody({ accountType: 'researcher' }), contactAgain: true });
    expect(researcher.statusCode).toBe(400);
    const { response: created } = await registerUser(app, { accountType: 'researcher' });
    expect(created.json().user).toMatchObject({ contactAgain: false, contactAgainUpdatedAt: null });
  });

  it('snapshots the account\'s consent at join and propagates a withdrawal to every joined study', async () => {
    const { response } = await registerUser(app, { accountType: 'participant', contactAgain: true });
    const token = response.json().accessToken as string;
    const studies = await Promise.all([1, 2].map(() => createExperiment(app, owner, { status: 'published' }, {
      videos: [videoRow('placeholder', 'video-1')],
    })));
    for (const { draft } of studies) expect((await join(token, draft.id)).statusCode).toBe(200);
    const rows = () => prisma.researchExperimentUser.findMany({
      where: { experimentId: { in: studies.map(({ draft }) => draft.id) } },
      select: { experimentId: true, contactAgain: true },
    });
    expect((await rows()).map((row) => row.contactAgain)).toEqual([true, true]);

    // Withdrawn in the account settings: every study the account joined now says no.
    const withdrawn = await patchAccount(token, { contactAgain: false });
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    expect(withdrawn.json().user).toMatchObject({ contactAgain: false });
    expect((await rows()).map((row) => row.contactAgain)).toEqual([false, false]);

    // Granted again: studies joined earlier keep what was given when joining;
    // a study joined from now on records it.
    const granted = await patchAccount(token, { contactAgain: true });
    expect(granted.json().user).toMatchObject({ contactAgain: true });
    expect((await rows()).map((row) => row.contactAgain)).toEqual([false, false]);
    const { draft: later } = await createExperiment(app, owner, { status: 'published' }, { videos: [videoRow('placeholder', 'video-1')] });
    expect((await join(token, later.id)).statusCode).toBe(200);
    expect(await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: later.id } })).toMatchObject({ contactAgain: true });
    // The owner table shows the snapshot.
    const users = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${later.id}/tables/users`, headers: owner.headers });
    expect(users.json().items[0]).toMatchObject({ contactAgain: true, consentedAt: '', consentTextHash: '' });
  });

  it('keeps PATCH /account strict and for participants only', async () => {
    const participant = await createTestUser({ accountType: 'participant' });
    expect((await patchAccount(participant.accessToken, { contactAgain: 'yes' })).statusCode).toBe(400);
    expect((await patchAccount(participant.accessToken, { contactAgain: true, email: 'x@example.test' })).statusCode).toBe(400);
    expect((await patchAccount(owner.accessToken, { contactAgain: true })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/account', payload: { contactAgain: true } })).statusCode).toBe(401);
  });
});
