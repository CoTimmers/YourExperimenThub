import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import { bearer, loginUser, registerUser } from './helpers/session.js';

// A participant's study id (Prolific, SONA, …) must never become a public
// identity: participants register with credentials only, get a generated
// handle and a neutral display name, and have no channel.
const PARTICIPANT_HANDLE = /^participant_[a-z2-7]{10}$/;

describe('participant identity', () => {
  let app: FastifyInstance;
  let researcher: TestUser;
  let viewer: TestUser;

  beforeAll(async () => {
    app = await buildTestApp();
    researcher = await createTestUser({ accountType: 'researcher', handle: 'lab_channel_qx' });
    viewer = await createTestUser({ accountType: 'researcher' });
    await createTestVideo({ ownerId: researcher.id, title: 'Quokka field notes' });
  });

  afterAll(async () => {
    await app.close();
  });

  const get = (url: string, user?: TestUser) => app.inject({ method: 'GET', url, headers: user?.headers });

  it('gives a registering participant a random handle and a neutral name', async () => {
    const first = await registerUser(app, { accountType: 'participant' });
    expect(first.response.statusCode).toBe(201);
    const user = first.response.json().user;
    expect(user.handle).toMatch(PARTICIPANT_HANDLE);
    expect(user.displayName).toBe('Participant');
    expect(user.accountType).toBe('participant');

    const second = await registerUser(app, { accountType: 'participant' });
    expect(second.response.statusCode).toBe(201);
    expect(second.response.json().user.handle).toMatch(PARTICIPANT_HANDLE);
    expect(second.response.json().user.handle).not.toBe(user.handle);

    const login = await loginUser(app, first.body.email, first.body.password);
    expect(login.response.statusCode).toBe(200);
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(login.response.json().accessToken) });
    expect(me.json().user).toMatchObject({ handle: user.handle, displayName: 'Participant' });
  });

  it('refuses a handle, display name or researcher code from a participant', async () => {
    const studyId = '5f3a9c21e7b04d2a8c6e1f90';
    for (const extra of [{ handle: `p_${studyId}` }, { displayName: studyId }, { researcherSignupCode: 'code-code-code' }]) {
      const refused = await registerUser(app, { accountType: 'participant', ...extra });
      expect(refused.response.statusCode, JSON.stringify(extra)).toBe(400);
      expect(refused.response.json().error.code).toBe('VALIDATION');
      expect(refused.response.json().error.message).toMatch(/Unrecognized key/);
    }
  });

  it('keeps researcher registration and reserves the participant_ prefix', async () => {
    const ok = await registerUser(app, { accountType: 'researcher', handle: 'Dr_Lab', displayName: 'Dr Lab' });
    expect(ok.response.statusCode).toBe(201);
    expect(ok.response.json().user).toMatchObject({ handle: 'dr_lab', displayName: 'Dr Lab' });

    const missing = await registerUser(app, { accountType: 'researcher', handle: undefined });
    expect(missing.response.statusCode).toBe(400);
    expect(missing.response.json().error.message).toBe('handle: Required');
    const reserved = await registerUser(app, { accountType: 'researcher', handle: 'participant_abc' });
    expect(reserved.response.statusCode).toBe(400);
    expect(reserved.response.json().error.message).toBe('handle: Handles starting with "participant_" are reserved');
    const taken = await registerUser(app, { accountType: 'researcher', handle: 'dr_lab' });
    expect(taken.response.statusCode).toBe(409);
  });

  it('has no channel for participant accounts', async () => {
    const participant = await registerUser(app, { accountType: 'participant' });
    const handle = participant.response.json().user.handle as string;
    const own = { headers: bearer(participant.response.json().accessToken) } as TestUser;
    for (const as of [undefined, viewer, own]) {
      expect((await get(`/api/v1/channels/${handle}`, as)).statusCode).toBe(404);
      expect((await get(`/api/v1/channels/${handle}/videos`, as)).statusCode).toBe(404);
    }
    const subscribe = await app.inject({
      method: 'PUT', url: `/api/v1/subscriptions/${handle}`, headers: viewer.headers, payload: { subscribed: true },
    });
    expect(subscribe.statusCode).toBe(404);
    expect(subscribe.json().error).toEqual({ code: 'NOT_FOUND', message: 'Channel not found' });
    // Researcher channels are unaffected.
    expect((await get(`/api/v1/channels/${researcher.handle}`)).statusCode).toBe(200);
    expect((await get(`/api/v1/channels/${researcher.handle}/videos`)).statusCode).toBe(200);
  });

  it('never matches participant names in search, while their public videos stay findable by content', async () => {
    const participant = await createTestUser({ accountType: 'participant' });
    const { id: videoId } = await createTestVideo({ ownerId: participant.id, title: 'Quokka lecture recording' });
    const search = async (q: string) =>
      ((await get(`/api/v1/videos/search?q=${encodeURIComponent(q)}`)).json().items as Array<{ id: string }>).map((v) => v.id);
    expect(await search(participant.handle)).toEqual([]);
    expect(await search(`Test ${participant.handle}`)).toEqual([]);
    expect(await search('Quokka lecture')).toEqual([videoId]);
    // Researcher channel names still match.
    expect((await search('lab_channel_qx')).length).toBe(1);
  });
});
