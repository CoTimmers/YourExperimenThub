import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createExperiment, jsonResponse, videoRow, type ExperimentDraft } from './helpers/research.js';

type Delivery = { email: string; status: string; inviteUrl?: string; error?: string };
type SendResult = { deliveryConfigured: boolean; invitations: Delivery[] };

function tokenFromUrl(url: string): string {
  const hash = new URL(url).hash;
  return hash.startsWith('#') ? hash.slice(1) : hash;
}

describe('research invitations', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let config: typeof import('../src/config.js')['config'];
  let invitations: typeof import('../src/modules/research/invitations.js');
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];
  let originalResendKey: string;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    ({ config } = await import('../src/config.js'));
    invitations = await import('../src/modules/research/invitations.js');
    ({ prisma } = await import('../src/lib/prisma.js'));
    originalResendKey = config.RESEND_API_KEY;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    config.RESEND_API_KEY = originalResendKey;
  });

  afterAll(async () => {
    await app.close();
  });

  async function emailExperiment(emails: string[], overrides: Record<string, unknown> = {}): Promise<ExperimentDraft> {
    const { draft } = await createExperiment(app, owner, {
      status: 'published',
      participantMode: 'emailInvites',
      participantEmails: emails,
      ...overrides,
    }, { videos: [videoRow('placeholder', 'video-1')] });
    return draft;
  }

  function send(id: string, body: Record<string, unknown> = {}) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${id}/invitations/send`,
      headers: owner.headers,
      payload: body,
    });
  }

  function list(id: string) {
    return app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${id}/invitations`,
      headers: owner.headers,
    });
  }

  it('returns manual links with the token in the URL fragment when delivery is not configured', async () => {
    config.RESEND_API_KEY = '';
    const draft = await emailExperiment(['alice@example.test', 'bob@example.test']);
    const response = await send(draft.id);
    expect(response.statusCode).toBe(200);
    const body = response.json() as SendResult;
    expect(body.deliveryConfigured).toBe(false);
    expect(body.invitations).toHaveLength(2);
    for (const invitation of body.invitations) {
      expect(invitation.status).toBe('not_configured');
      const url = new URL(invitation.inviteUrl!);
      expect(url.pathname).toBe('/participant/invite');
      expect(url.search).toBe('');
      expect(url.hash.length).toBeGreaterThan(20);
    }

    const listed = await list(draft.id);
    expect(listed.statusCode).toBe(200);
    const summary = listed.json() as { deliveryConfigured: boolean; invitations: Array<Record<string, unknown>> };
    expect(summary.invitations).toHaveLength(2);
    expect(summary.invitations[0]).toEqual({
      email: 'alice@example.test',
      status: 'not_configured',
      error: '',
      sentAt: null,
      acceptedAt: null,
      expiresAt: expect.any(String),
    });
    expect(JSON.stringify(summary)).not.toContain('inviteUrl');
    const expiresAt = new Date(summary.invitations[0]!.expiresAt as string).getTime();
    expect(expiresAt - Date.now()).toBeGreaterThan((config.INVITATION_TTL_DAYS - 1) * 86_400_000);
  });

  it('answers immediately, delivers in the background, and applies the re-issue rules', async () => {
    config.RESEND_API_KEY = 'resend-test-key';
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as { to: string[] };
      if (payload.to[0] === 'broken@example.test') return jsonResponse({ message: 'mailbox rejected' }, 422);
      return jsonResponse({ id: 'email-1' });
    });
    vi.stubGlobal('fetch', fetchMock);

    const draft = await emailExperiment(['ok@example.test', 'broken@example.test']);
    const first = await send(draft.id);
    expect(first.statusCode).toBe(200);
    const queued = first.json() as SendResult;
    expect(queued.deliveryConfigured).toBe(true);
    expect(queued.invitations.map((item) => item.status)).toEqual(['queued', 'queued']);
    expect(queued.invitations.every((item) => item.inviteUrl)).toBe(true);
    const firstTokens = Object.fromEntries(queued.invitations.map((item) => [item.email, tokenFromUrl(item.inviteUrl!)]));

    await invitations.waitForInvitationDeliveries();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const emailBody = String(fetchMock.mock.calls[0]![1]?.body);
    expect(emailBody).toContain('/participant/invite#');

    const afterDelivery = (await list(draft.id)).json() as { invitations: Array<{ email: string; status: string; error: string; sentAt: string | null }> };
    const byEmail = Object.fromEntries(afterDelivery.invitations.map((item) => [item.email, item]));
    expect(byEmail['ok@example.test']).toMatchObject({ status: 'sent', error: '' });
    expect(byEmail['ok@example.test']!.sentAt).toEqual(expect.any(String));
    expect(byEmail['broken@example.test']).toMatchObject({ status: 'failed', error: expect.stringContaining('422') });

    // Without resendPending, only the failed delivery is re-issued.
    const second = await send(draft.id);
    const secondBody = second.json() as SendResult;
    const secondByEmail = Object.fromEntries(secondBody.invitations.map((item) => [item.email, item]));
    expect(secondByEmail['ok@example.test']).toEqual({ email: 'ok@example.test', status: 'sent' });
    expect(secondByEmail['broken@example.test']).toMatchObject({ status: 'queued', inviteUrl: expect.any(String) });
    expect(tokenFromUrl(secondByEmail['broken@example.test']!.inviteUrl!)).not.toBe(firstTokens['broken@example.test']);
    await invitations.waitForInvitationDeliveries();

    // resendPending rotates every unaccepted invitation.
    const third = await send(draft.id, { resendPending: true });
    const thirdBody = third.json() as SendResult;
    expect(thirdBody.invitations.every((item) => item.status === 'queued' && item.inviteUrl)).toBe(true);
    expect(thirdBody.invitations.map((item) => tokenFromUrl(item.inviteUrl!))).not.toContain(firstTokens['ok@example.test']);
    await invitations.waitForInvitationDeliveries();
  });

  it('accepts via body token, never touches accepted invitations, and keeps access after re-sends', async () => {
    config.RESEND_API_KEY = '';
    const participant = await createTestUser({ accountType: 'participant', email: 'invitee@example.test' });
    const draft = await emailExperiment(['invitee@example.test', 'later@example.test']);
    const issued = (await send(draft.id)).json() as SendResult;
    const inviteeUrl = issued.invitations.find((item) => item.email === 'invitee@example.test')!.inviteUrl!;
    const token = tokenFromUrl(inviteeUrl);

    const legacyPath = await app.inject({
      method: 'POST',
      url: `/api/v1/research/invitations/${token}/accept`,
      headers: participant.headers,
    });
    expect(legacyPath.statusCode).toBe(404);

    const wrongAccount = await app.inject({
      method: 'POST',
      url: '/api/v1/research/invitations/accept',
      headers: (await createTestUser({ accountType: 'participant' })).headers,
      payload: { token },
    });
    expect(wrongAccount.statusCode).toBe(403);

    const accepted = await app.inject({
      method: 'POST',
      url: '/api/v1/research/invitations/accept',
      headers: participant.headers,
      payload: { token },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual({
      experimentId: draft.id,
      participantId: expect.stringMatching(/^invite-/),
      code: draft.code,
      studyName: draft.name,
    });

    const study = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${draft.code}`,
      headers: participant.headers,
    });
    expect(study.statusCode).toBe(200);

    // Re-sending (even with resendPending) leaves the accepted invitation alone.
    const resent = (await send(draft.id, { resendPending: true })).json() as SendResult;
    const byEmail = Object.fromEntries(resent.invitations.map((item) => [item.email, item]));
    expect(byEmail['invitee@example.test']).toEqual({ email: 'invitee@example.test', status: 'accepted' });
    expect(byEmail['later@example.test']).toMatchObject({ status: 'not_configured', inviteUrl: expect.any(String) });

    const stillAllowed = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${draft.code}`,
      headers: participant.headers,
    });
    expect(stillAllowed.statusCode).toBe(200);

    const reaccept = await app.inject({
      method: 'POST',
      url: '/api/v1/research/invitations/accept',
      headers: participant.headers,
      payload: { token },
    });
    expect(reaccept.statusCode).toBe(200);

    const listed = (await list(draft.id)).json() as { invitations: Array<{ email: string; status: string; acceptedAt: string | null }> };
    expect(listed.invitations.find((item) => item.email === 'invitee@example.test')).toMatchObject({
      status: 'accepted',
      acceptedAt: expect.any(String),
    });

    // Removing the email from the experiment removes the invitation.
    const trimmed = await app.inject({
      method: 'PUT',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: owner.headers,
      payload: {
        experiment: { ...draft, syncVersion: 1, participantEmails: ['invitee@example.test'] },
        database: {
          experiment: {
            id: draft.id, code: draft.code, name: draft.name, status: draft.status,
            datasetMode: draft.datasetMode, videoFormat: draft.videoFormat,
            createdAt: draft.createdAt, updatedAt: draft.updatedAt,
          },
          videos: [], users: [], interactions: [], algorithms: [], feedbackQuestions: [],
        },
      },
    });
    expect(trimmed.statusCode).toBe(200);
    await send(draft.id);
    const remaining = (await list(draft.id)).json() as { invitations: Array<{ email: string }> };
    expect(remaining.invitations.map((item) => item.email)).toEqual(['invitee@example.test']);
  });

  it('treats expired links as unknown and re-issues them on the next send', async () => {
    config.RESEND_API_KEY = '';
    const participant = await createTestUser({ accountType: 'participant', email: 'expired@example.test' });
    const draft = await emailExperiment(['expired@example.test']);
    const issued = (await send(draft.id)).json() as SendResult;
    const token = tokenFromUrl(issued.invitations[0]!.inviteUrl!);

    await prisma.researchExperimentInvitation.updateMany({
      where: { experimentId: draft.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    const listed = (await list(draft.id)).json() as { invitations: Array<{ status: string }> };
    expect(listed.invitations[0]!.status).toBe('expired');

    const rejected = await app.inject({
      method: 'POST',
      url: '/api/v1/research/invitations/accept',
      headers: participant.headers,
      payload: { token },
    });
    expect(rejected.statusCode).toBe(404);

    const reissued = (await send(draft.id)).json() as SendResult;
    expect(reissued.invitations[0]).toMatchObject({ status: 'not_configured', inviteUrl: expect.any(String) });
    expect(tokenFromUrl(reissued.invitations[0]!.inviteUrl!)).not.toBe(token);

    const stillRejected = await app.inject({
      method: 'POST',
      url: '/api/v1/research/invitations/accept',
      headers: participant.headers,
      payload: { token },
    });
    expect(stillRejected.statusCode).toBe(404);
  });

  it('refuses invitation routes for non-owners and non-email experiments', async () => {
    const stranger = await createTestUser({ accountType: 'researcher' });
    const draft = await emailExperiment(['someone@example.test']);
    const foreignSend = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/invitations/send`,
      headers: stranger.headers,
      payload: {},
    });
    expect(foreignSend.statusCode).toBe(404);
    const foreignList = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/invitations`,
      headers: stranger.headers,
    });
    expect(foreignList.statusCode).toBe(404);

    const open = await createExperiment(app, owner, { status: 'published' });
    const wrongMode = await send(open.draft.id);
    expect(wrongMode.statusCode).toBe(400);
  });
});
