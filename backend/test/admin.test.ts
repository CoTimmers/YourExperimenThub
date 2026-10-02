import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import { createExperiment, videoRow } from './helpers/research.js';
import { bearer, buildTestAppWith, cookieHeader, loginUser, refreshSession } from './helpers/session.js';

// Minimal administration (API-CONTRACT.md "Administration"): the routes do
// not exist for anyone but a signed-in administrator, every action writes an
// audit line naming ids only, an administrator never acts on their own
// account, a suspended account cannot sign in, refresh or use a token, and
// the operator's command is the only way to grant the role.

const backendRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsxLoader = join(backendRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
const PASSWORD = 'password123'; // createTestUser's password

let app: FastifyInstance;
let prisma: typeof import('../src/lib/prisma.js')['prisma'];
let storage: typeof import('../src/lib/storage.js')['storage'];
let emails: typeof import('../src/modules/auth/account-emails.js');
let payloads: typeof import('../src/modules/research/study-payload.js');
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
  ({ storage } = await import('../src/lib/storage.js'));
  emails = await import('../src/modules/auth/account-emails.js');
  payloads = await import('../src/modules/research/study-payload.js');
});

afterAll(async () => {
  await app.close();
});

async function createAdmin(accountType: 'researcher' | 'participant' = 'researcher'): Promise<TestUser> {
  const user = await createTestUser({ accountType });
  await prisma.user.update({ where: { id: user.id }, data: { isAdmin: true } });
  return user;
}

const call = (admin: Pick<TestUser, 'accessToken'> | null, method: 'GET' | 'POST' | 'DELETE', url: string) =>
  app.inject({ method, url: `/api/v1${url}`, headers: admin ? bearer(admin.accessToken) : {} });

const auditLines = () => logLines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.event === 'admin_action');

describe('who can reach the administration', () => {
  it('answers like an unknown route to anyone but a signed-in administrator, before reading the body', async () => {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser({ accountType: 'participant' });
    const unknown = await app.inject({ method: 'GET', url: '/api/v1/admin/nothing-here' });
    expect(unknown.statusCode).toBe(404);
    const requests = [
      ['GET', '/admin/users'], ['GET', '/admin/videos?q=x'], ['GET', '/admin/studies'],
      ['POST', `/admin/users/${participant.id}/suspend`], ['DELETE', `/admin/users/${participant.id}`],
      ['DELETE', '/admin/videos/some-id'], ['POST', '/admin/studies/some-id/archive'],
    ] as const;
    for (const caller of [null, researcher, participant, { accessToken: 'not-a-token' }]) {
      for (const [method, url] of requests) {
        const response = await call(caller, method, url);
        expect(response.statusCode, `${method} ${url}`).toBe(404);
        expect(response.json()).toEqual(unknown.json());
      }
    }
    // A malformed body is never parsed for them either.
    const malformed = await app.inject({
      method: 'POST', url: `/api/v1/admin/users/${participant.id}/suspend`, headers: { ...researcher.headers, 'content-type': 'application/json' }, payload: '{',
    });
    expect(malformed.statusCode).toBe(404);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: participant.id } })).suspendedAt).toBeNull();

    // The role is re-read on every request: revoked, the same token gets the 404.
    const admin = await createAdmin();
    expect((await call(admin, 'GET', '/admin/users')).statusCode).toBe(200);
    await prisma.user.update({ where: { id: admin.id }, data: { isAdmin: false } });
    expect((await call(admin, 'GET', '/admin/users')).statusCode).toBe(404);
  });

  it('shows the role in the own account shape', async () => {
    const admin = await createAdmin('participant');
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: admin.headers });
    expect(me.json().user).toMatchObject({ isAdmin: true, accountType: 'participant' });
    const other = await createTestUser();
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: other.headers })).json().user.isAdmin).toBe(false);
  });
});

describe('accounts', () => {
  it('lists accounts newest first with their counts, searches by email or handle, and pages', async () => {
    const admin = await createAdmin();
    const tag = `srch${Date.now().toString(36)}`;
    const owner = await createTestUser({ accountType: 'researcher', handle: `${tag}_owner` });
    await createExperiment(app, owner, {}, { videos: [videoRow('placeholder', 'video-1')] });
    await createTestVideo({ ownerId: owner.id });
    const participant = await createTestUser({ accountType: 'participant', email: `${tag}.Person@example.test`.toLowerCase() });

    const byHandle = await call(admin, 'GET', `/admin/users?q=${tag.toUpperCase()}_OWN`);
    expect(byHandle.statusCode, byHandle.body).toBe(200);
    expect(byHandle.json().items).toEqual([expect.objectContaining({
      id: owner.id, email: owner.email, handle: owner.handle, accountType: 'researcher', isAdmin: false,
      emailVerified: true, suspendedAt: null, studies: 1, videos: 1,
    })]);
    expect(Object.keys(byHandle.json().items[0]).sort()).toEqual([
      'accountType', 'createdAt', 'displayName', 'email', 'emailVerified', 'handle', 'id', 'isAdmin', 'studies', 'suspendedAt', 'videos',
    ]);
    const byEmail = await call(admin, 'GET', `/admin/users?q=${encodeURIComponent(`${tag}.person@`)}`);
    expect(byEmail.json().items.map((item: { id: string }) => item.id)).toEqual([participant.id]);

    const first = await call(admin, 'GET', '/admin/users?limit=2');
    const page1 = first.json();
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toEqual(expect.any(String));
    const page2 = (await call(admin, 'GET', `/admin/users?limit=2&cursor=${page1.nextCursor}`)).json();
    const seen = [...page1.items, ...page2.items].map((item: { id: string }) => item.id);
    expect(new Set(seen).size).toBe(seen.length);
    expect((await call(admin, 'GET', '/admin/users?cursor=garbage')).statusCode).toBe(400);
  });

  it('suspends an account: no sign-in, no refresh, no token; unsuspended, it signs in again', async () => {
    const admin = await createAdmin();
    const target = await createTestUser({ accountType: 'researcher' });
    const session = await loginUser(app, target.email, PASSWORD);
    expect(session.response.statusCode).toBe(200);
    const sessionToken = session.response.json().accessToken as string;

    const suspended = await call(admin, 'POST', `/admin/users/${target.id}/suspend`);
    expect(suspended.statusCode, suspended.body).toBe(200);
    expect(suspended.json().user).toMatchObject({ id: target.id, suspendedAt: expect.any(String) });

    for (const token of [target.accessToken, sessionToken]) {
      expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(token) })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/api/v1/research/experiments/mine', headers: bearer(token) })).statusCode).toBe(401);
    }
    expect((await refreshSession(app, session.refreshToken)).statusCode).toBe(401);
    const login = await loginUser(app, target.email, PASSWORD);
    expect(login.response.statusCode).toBe(403);
    expect(login.response.json().error.code).toBe('ACCOUNT_SUSPENDED');
    expect(login.refreshToken).toBeNull();
    // Only the right password learns about the suspension.
    expect((await loginUser(app, target.email, 'wrong-password')).response.statusCode).toBe(401);
    // A refresh token issued in between (a sign-in racing the suspension) is refused too.
    await prisma.refreshToken.create({
      data: { id: 'raced-token', tokenHash: (await import('node:crypto')).createHash('sha256').update('raced-refresh-token-value').digest('hex'), userId: target.id, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    expect((await app.inject({
      method: 'POST', url: '/api/v1/auth/refresh', headers: { 'x-yeh-session': '1', ...cookieHeader('raced-refresh-token-value') },
    })).statusCode).toBe(401);

    // Suspending again changes nothing.
    expect((await call(admin, 'POST', `/admin/users/${target.id}/suspend`)).statusCode).toBe(200);
    const lifted = await call(admin, 'POST', `/admin/users/${target.id}/unsuspend`);
    expect(lifted.json().user.suspendedAt).toBeNull();
    expect((await loginUser(app, target.email, PASSWORD)).response.statusCode).toBe(200);
  });

  it('never acts on the administrator\'s own account, and never leaves the platform without an administrator', async () => {
    const admin = await createAdmin();
    for (const [method, url] of [['POST', `/admin/users/${admin.id}/suspend`], ['DELETE', `/admin/users/${admin.id}`]] as const) {
      const refused = await call(admin, method, url);
      expect(refused.statusCode, url).toBe(409);
    }
    expect(await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).toMatchObject({ suspendedAt: null, deletionRequestedAt: null });

    // Two administrators suspending each other at once: one of them wins.
    const other = await createAdmin('participant');
    const { suspendAccount } = await import('../src/modules/admin/accounts.js');
    const outcomes = await Promise.allSettled([suspendAccount(admin.id, other.id), suspendAccount(other.id, admin.id)]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const active = await prisma.user.count({ where: { id: { in: [admin.id, other.id] }, suspendedAt: null } });
    expect(active).toBe(1);

    // An unknown account is a 404.
    const third = await createAdmin();
    expect((await call(third, 'POST', '/admin/users/nobody/suspend')).statusCode).toBe(404);
    expect((await call(third, 'DELETE', '/admin/users/nobody')).statusCode).toBe(404);
  });

  it('confirms an address and sends a password reset link', async () => {
    const admin = await createAdmin();
    const target = await createTestUser({ accountType: 'researcher', emailVerified: false });
    const confirmed = await call(admin, 'POST', `/admin/users/${target.id}/verify-email`);
    expect(confirmed.json().user.emailVerified).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).emailVerifiedAt).not.toBeNull();

    const sent = await call(admin, 'POST', `/admin/users/${target.id}/password-reset`);
    expect(sent.statusCode, sent.body).toBe(202);
    await emails.waitForAccountEmails();
    const link = [...emails.devEmailLinks.recent].reverse().find((entry) => entry.to === target.email);
    expect(link).toMatchObject({ purpose: 'password_reset' });
    const reset = await app.inject({
      method: 'POST', url: '/api/v1/auth/password/reset', payload: { token: new URL(link!.url).hash.slice(1), password: 'chosen-by-person-1' },
    });
    expect(reset.statusCode).toBe(204);
    // The account's hourly cap applies (3 links of a kind an hour).
    for (let index = 0; index < 2; index += 1) expect((await call(admin, 'POST', `/admin/users/${target.id}/password-reset`)).statusCode).toBe(202);
    const capped = await call(admin, 'POST', `/admin/users/${target.id}/password-reset`);
    expect(capped.statusCode).toBe(429);
    expect(capped.headers['retry-after']).toEqual(expect.any(String));
  });

  it('deletes an account with the self-service purge (a participant\'s study data is withdrawn)', async () => {
    const admin = await createAdmin();
    const researcher = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser({ accountType: 'participant' });
    const { draft } = await createExperiment(app, researcher, { status: 'published' }, { videos: [videoRow('placeholder', 'video-1')] });
    const joined = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: {} });
    expect(joined.statusCode, joined.body).toBe(200);
    const { id: videoId, fileKey } = await createTestVideo({ ownerId: researcher.id });

    const removedParticipant = await call(admin, 'DELETE', `/admin/users/${participant.id}`);
    expect(removedParticipant.statusCode, removedParticipant.body).toBe(204);
    expect(await prisma.user.findUnique({ where: { id: participant.id } })).toBeNull();
    expect(await prisma.researchExperimentUser.count({ where: { experimentId: draft.id } })).toBe(0);
    expect(await prisma.accountDeletionJournal.findUnique({ where: { accountId: participant.id } })).toMatchObject({ choice: 'withdraw' });
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).participantCount).toBe(0);

    const removedResearcher = await call(admin, 'DELETE', `/admin/users/${researcher.id}`);
    expect(removedResearcher.statusCode, removedResearcher.body).toBe(204);
    expect(await prisma.user.findUnique({ where: { id: researcher.id } })).toBeNull();
    expect(await prisma.researchExperiment.findUnique({ where: { id: draft.id } })).toBeNull();
    expect(await prisma.video.findUnique({ where: { id: videoId } })).toBeNull();
    await expect(storage.size(fileKey)).rejects.toThrow();
    expect((await call(admin, 'DELETE', `/admin/users/${researcher.id}`)).statusCode).toBe(404);
  });
});

describe('videos and studies', () => {
  const platformRow = (videoId: string) => videoRow('placeholder', videoId, {
    source: 'platform', sourceId: videoId, url: `/watch/${videoId}`, enrichmentStatus: 'pending', enrichedAt: '', position: 1,
  });

  it('lists and searches videos (private ones too) and removes one like its owner would', async () => {
    const admin = await createAdmin();
    const channel = await createTestUser({ accountType: 'researcher' });
    const studyOwner = await createTestUser({ accountType: 'researcher' });
    const tag = `clip${Date.now().toString(36)}`;
    const { id, fileKey } = await createTestVideo({ ownerId: channel.id, title: `Offending ${tag}`, withThumb: true });
    const hidden = await createTestVideo({ ownerId: channel.id, title: `Hidden ${tag}`, visibility: 'private' });
    const { draft } = await createExperiment(app, studyOwner, { status: 'published', datasetMode: 'platform', videoIds: id }, { videos: [platformRow(id)] });

    const listed = await call(admin, 'GET', `/admin/videos?q=${tag}`);
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().items.map((item: { id: string }) => item.id).sort()).toEqual([id, hidden.id].sort());
    expect(listed.json().items[0]).toMatchObject({ owner: { id: channel.id, handle: channel.handle } });
    expect((await call(admin, 'GET', `/admin/videos?q=${channel.handle}`)).json().items).toHaveLength(2);

    const before = (await prisma.user.findUniqueOrThrow({ where: { id: channel.id } })).storageUsedBytes;
    const removed = await call(admin, 'DELETE', `/admin/videos/${id}`);
    expect(removed.statusCode, removed.body).toBe(204);
    expect(await prisma.video.findUnique({ where: { id } })).toBeNull();
    await expect(storage.size(fileKey)).rejects.toThrow();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: channel.id } })).storageUsedBytes).toBeLessThan(before);
    // The study keeps its row, unplayable and without details.
    payloads.expireStudyPayloadProbes();
    const study = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    expect(study.json().database.videos.find((row: { videoId: string }) => row.videoId === id)).toMatchObject({ title: '', playable: false });
    expect((await call(admin, 'DELETE', `/admin/videos/${id}`)).statusCode).toBe(404);
  });

  it('lists and searches studies and archives one (no more participants, no more shared dataset)', async () => {
    const admin = await createAdmin();
    const owner = await createTestUser({ accountType: 'researcher' });
    const tag = `STUDY${Date.now().toString(36).toUpperCase()}`;
    const { draft } = await createExperiment(app, owner, { status: 'published', name: `Admin ${tag}`, shareData: true }, { videos: [videoRow('placeholder', 'video-1')] });

    const listed = await call(admin, 'GET', `/admin/studies?q=${tag.toLowerCase()}`);
    expect(listed.json().items).toEqual([expect.objectContaining({
      id: draft.id, code: draft.code, name: `Admin ${tag}`, status: 'published', shareData: true, participantCount: 0,
      participantMode: 'openCode', owner: { id: owner.id, handle: owner.handle },
    })]);
    expect((await call(admin, 'GET', `/admin/studies?q=${draft.code}`)).json().items).toHaveLength(1);
    expect((await call(admin, 'GET', `/admin/studies?q=${owner.handle}`)).json().items).toHaveLength(1);

    const archived = await call(admin, 'POST', `/admin/studies/${draft.id}/archive`);
    expect(archived.statusCode, archived.body).toBe(200);
    expect(archived.json().study).toMatchObject({ status: 'archived', shareData: false });
    const stored = await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } });
    expect(stored).toMatchObject({ status: 'archived', shareData: false });
    expect((await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` })).statusCode).toBe(404);
    // The owner keeps the study and its data.
    expect((await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers })).statusCode).toBe(200);
    expect((await call(admin, 'POST', '/admin/studies/unknown-study/archive')).statusCode).toBe(404);
  });
});

describe('audit', () => {
  it('logs every action with the administrator\'s and the target\'s ids, nothing personal', async () => {
    const admin = await createAdmin();
    const target = await createTestUser({ accountType: 'researcher' });
    const { id: videoId } = await createTestVideo({ ownerId: target.id, title: 'Secret holiday title' });
    const { draft } = await createExperiment(app, target, { status: 'published', name: 'Secret study name' }, { videos: [videoRow('placeholder', 'video-1')] });
    await prisma.user.update({ where: { id: target.id }, data: { emailVerifiedAt: null } });
    const before = auditLines().length;
    for (const [method, url] of [
      ['POST', `/admin/users/${target.id}/suspend`],
      ['POST', `/admin/users/${target.id}/unsuspend`],
      ['POST', `/admin/users/${target.id}/verify-email`],
      ['POST', `/admin/users/${target.id}/password-reset`],
      ['DELETE', `/admin/videos/${videoId}`],
      ['POST', `/admin/studies/${draft.id}/archive`],
      ['DELETE', `/admin/users/${target.id}`],
    ] as const) {
      const response = await call(admin, method, url);
      expect(response.statusCode, `${method} ${url} ${response.body}`).toBeLessThan(300);
    }
    await emails.waitForAccountEmails();
    const lines = auditLines().slice(before);
    expect(lines.map((line) => line.action)).toEqual([
      'user.suspend', 'user.unsuspend', 'user.verify_email', 'user.password_reset', 'video.remove', 'study.archive', 'user.delete',
    ]);
    for (const line of lines) {
      expect(line.adminId).toBe(admin.id);
      expect([target.id, videoId, draft.id]).toContain(line.targetId);
    }
    const everything = logLines.join('\n');
    for (const secret of [target.email, admin.email, 'Secret holiday title', 'Secret study name']) expect(everything).not.toContain(secret);
  });
});

describe('operator command', () => {
  it('grants, lists and revokes the role by email address', async () => {
    const person = await createTestUser({ accountType: 'participant' });
    const run = (args: string[]) => spawnSync(
      process.execPath,
      ['--import', tsxLoader, join(backendRoot, 'src', 'cli', 'admin.ts'), ...args],
      { cwd: backendRoot, env: { ...process.env, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 60_000 },
    );
    const granted = run(['grant', person.email.toUpperCase()]);
    expect(granted.status, granted.stderr).toBe(0);
    expect(granted.stdout).toContain('granted');
    expect(await prisma.user.findUniqueOrThrow({ where: { id: person.id } })).toMatchObject({ isAdmin: true, accountType: 'participant' });
    expect((await call(person, 'GET', '/admin/users')).statusCode).toBe(200);
    expect(run(['grant', person.email]).stdout).toContain('nothing to change');

    const listed = run(['list']);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain(`${person.id}\t${person.email}\t@${person.handle}\tparticipant\tactive`);

    expect(run(['revoke', person.email]).status).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: person.id } })).isAdmin).toBe(false);
    expect((await call(person, 'GET', '/admin/users')).statusCode).toBe(404);

    expect(run(['grant', 'nobody@example.test']).status).toBe(3);
    expect(run(['promote', person.email]).status).toBe(2);
    expect(run(['grant']).status).toBe(2);
    expect(run(['list', 'extra']).status).toBe(2);
  }, 180_000);
});
