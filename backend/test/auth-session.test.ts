import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import {
  bearer,
  loginUser,
  logoutSession,
  REFRESH_COOKIE,
  refreshCookie,
  refreshSession,
  refreshSetCookieHeader,
  registerUser,
  SESSION_HEADERS,
} from './helpers/session.js';

describe('auth session (contract C1)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('reports open researcher signup outside production', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/registration-options' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ researcherSignup: 'open' });
  });

  it('registers a participant: 201, access token in the body, refresh token only in the cookie', async () => {
    const { response, body } = await registerUser(app);
    expect(response.statusCode).toBe(201);
    const json = response.json();
    // Participants send credentials only and get a generated handle and a neutral name.
    expect(json.user).toMatchObject({ email: body.email, displayName: 'Participant', accountType: 'participant' });
    expect(json.user.handle).toMatch(/^participant_[a-z2-7]{10}$/);
    expect(typeof json.accessToken).toBe('string');
    expect(json).not.toHaveProperty('refreshToken');

    const cookie = refreshCookie(response);
    expect(cookie).toBeDefined();
    expect(cookie!.value.length).toBeGreaterThan(20);
    const raw = refreshSetCookieHeader(response)!.toLowerCase();
    expect(raw).toContain('httponly');
    expect(raw).toContain('samesite=strict');
    expect(raw).toContain('path=/api/v1/auth');
    expect(raw).toContain(`max-age=${30 * 86_400}`);
    expect(raw).not.toContain('secure'); // COOKIE_SECURE defaults to false outside production
  });

  it('registers a researcher when signup is open', async () => {
    const { response } = await registerUser(app, { accountType: 'researcher' });
    expect(response.statusCode).toBe(201);
    expect(response.json().user.accountType).toBe('researcher');
  });

  it('rejects duplicate email or handle with a vague 409', async () => {
    const { response, body } = await registerUser(app);
    expect(response.statusCode).toBe(201);
    const again = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: body });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.message).toBe('Email or handle already taken');
    // A researcher handle that is already taken, with a fresh email.
    const researcher = await registerUser(app, { accountType: 'researcher' });
    expect(researcher.response.statusCode).toBe(201);
    const sameHandle = await registerUser(app, { accountType: 'researcher', handle: researcher.body.handle });
    expect(sameHandle.response.statusCode).toBe(409);
    expect(sameHandle.response.json().error.message).toBe('Email or handle already taken');
  });

  it('logs in with a cookie session and answers 401 uniformly on bad credentials', async () => {
    const { body } = await registerUser(app);
    const ok = await loginUser(app, body.email, body.password);
    expect(ok.response.statusCode).toBe(200);
    expect(ok.response.json()).toMatchObject({ user: { email: body.email } });
    expect(ok.response.json()).not.toHaveProperty('refreshToken');
    expect(ok.refreshToken).toBeTruthy();

    const wrong = await loginUser(app, body.email, 'not-the-password');
    expect(wrong.response.statusCode).toBe(401);
    expect(wrong.response.json().error.message).toBe('Invalid credentials');
    expect(refreshCookie(wrong.response)).toBeUndefined();

    const unknown = await loginUser(app, 'nobody@example.test', 'whatever123');
    expect(unknown.response.statusCode).toBe(401);
    expect(unknown.response.json().error.message).toBe('Invalid credentials');
  });

  it('refreshes from the cookie and rotates it', async () => {
    const { refreshToken, response: registered } = await registerUser(app);
    const first = await refreshSession(app, refreshToken);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ user: { id: registered.json().user.id } });
    expect(typeof first.json().accessToken).toBe('string');
    expect(first.json()).not.toHaveProperty('refreshToken');
    const rotated = refreshCookie(first)!.value;
    expect(rotated).not.toBe(refreshToken);

    // The rotated token works; the old one is now dead.
    const second = await refreshSession(app, rotated);
    expect(second.statusCode).toBe(200);
  });

  it('treats reuse of a rotated token as theft and revokes the whole family', async () => {
    const { refreshToken } = await registerUser(app);
    const first = await refreshSession(app, refreshToken);
    const rotated = refreshCookie(first)!.value;

    const reuse = await refreshSession(app, refreshToken);
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().error.code).toBe('UNAUTHORIZED');
    // The cookie is cleared on failure.
    expect(refreshSetCookieHeader(reuse)!.toLowerCase()).toMatch(/yeh_refresh=;|expires=/);

    const afterTheft = await refreshSession(app, rotated);
    expect(afterTheft.statusCode).toBe(401);
  });

  it('logs out by deleting the token without revoking other sessions', async () => {
    const { body, refreshToken: deviceA } = await registerUser(app);
    const deviceB = (await loginUser(app, body.email, body.password)).refreshToken;

    const logout = await logoutSession(app, deviceA);
    expect(logout.statusCode).toBe(204);
    const cleared = refreshSetCookieHeader(logout)!;
    expect(cleared.startsWith(`${REFRESH_COOKIE}=;`)).toBe(true);

    // A logged-out token is simply invalid — no theft signal.
    const replay = await refreshSession(app, deviceA);
    expect(replay.statusCode).toBe(401);
    const other = await refreshSession(app, deviceB);
    expect(other.statusCode).toBe(200);

    // Logout is idempotent, cookie or not.
    expect((await logoutSession(app, deviceA)).statusCode).toBe(204);
    expect((await logoutSession(app, null)).statusCode).toBe(204);
  });

  it('requires the X-YEH-Session header on refresh and logout', async () => {
    const { refreshToken } = await registerUser(app);
    const refresh = await refreshSession(app, refreshToken, {});
    expect(refresh.statusCode).toBe(403);
    expect(refresh.json().error.code).toBe('FORBIDDEN');
    const logout = await logoutSession(app, refreshToken, {});
    expect(logout.statusCode).toBe(403);
    // Nothing was consumed by the rejected calls.
    expect((await refreshSession(app, refreshToken)).statusCode).toBe(200);
  });

  it('answers 401 and clears the cookie when the refresh cookie is missing or malformed', async () => {
    const missing = await refreshSession(app, null);
    expect(missing.statusCode).toBe(401);
    expect(refreshSetCookieHeader(missing)?.startsWith(`${REFRESH_COOKIE}=;`)).toBe(true);
    const garbage = await refreshSession(app, 'x'.repeat(40));
    expect(garbage.statusCode).toBe(401);
  });

  it('starts a fresh session on password change and invalidates old access, refresh and media tokens', async () => {
    const { body, refreshToken: oldRefresh, response: registered } = await registerUser(app);
    const oldAccess = registered.json().accessToken as string;
    const userId = registered.json().user.id as string;
    const { id: videoId } = await createTestVideo({ ownerId: userId, visibility: 'private', withThumb: true });

    const before = await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}`, headers: bearer(oldAccess) });
    expect(before.statusCode).toBe(200);
    const oldStreamUrl = before.json().video.streamUrl as string;
    expect(oldStreamUrl).toContain('?t=');
    expect((await app.inject({ method: 'GET', url: oldStreamUrl })).statusCode).toBe(200);

    const wrong = await app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/password',
      headers: bearer(oldAccess),
      payload: { currentPassword: 'nope-nope-nope', newPassword: 'newpassword456' },
    });
    expect(wrong.statusCode).toBe(401);

    const changed = await app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/password',
      headers: bearer(oldAccess),
      payload: { currentPassword: body.password, newPassword: 'newpassword456' },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ user: { id: userId } });
    const newAccess = changed.json().accessToken as string;
    const newRefresh = refreshCookie(changed)!.value;
    expect(newRefresh).not.toBe(oldRefresh);

    // Old access token: rejected (authVersion bumped). New one works.
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(oldAccess) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(newAccess) })).statusCode).toBe(200);

    // Old media URL: dead; a re-minted one works.
    expect((await app.inject({ method: 'GET', url: oldStreamUrl })).statusCode).toBe(404);
    const after = await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}`, headers: bearer(newAccess) });
    expect((await app.inject({ method: 'GET', url: after.json().video.streamUrl })).statusCode).toBe(200);

    // Old refresh token: plain 401, and it must not revoke the fresh session.
    expect((await refreshSession(app, oldRefresh)).statusCode).toBe(401);
    expect((await refreshSession(app, newRefresh)).statusCode).toBe(200);

    // New password logs in; old does not.
    expect((await loginUser(app, body.email, 'newpassword456')).response.statusCode).toBe(200);
    expect((await loginUser(app, body.email, body.password)).response.statusCode).toBe(401);
  });

  it('keeps /auth/me working for directly created users and rejects missing bearer', async () => {
    const user = await createTestUser();
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: user.headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: SESSION_HEADERS })).statusCode).toBe(401);
  });
});
