import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import {
  createExperiment,
  experimentDatabase,
  interactionRow,
  jsonResponse,
  participantRef,
  putExperiment,
  videoRow,
  type ExperimentDraft,
} from './helpers/research.js';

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

  it('carries the study language in the link (not the token) and returns it on acceptance', async () => {
    config.RESEND_API_KEY = 'resend-test-key';
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'email-1' }));
    vi.stubGlobal('fetch', fetchMock);
    const participant = await createTestUser({ accountType: 'participant', email: 'lingua@example.test' });
    const draft = await emailExperiment(['lingua@example.test'], { participantLanguage: 'fr' });
    const issued = (await send(draft.id)).json() as SendResult;
    const url = new URL(issued.invitations[0]!.inviteUrl!);
    expect(url.pathname).toBe('/participant/invite');
    expect(url.search).toBe('?lang=fr');
    expect(url.hash.length).toBeGreaterThan(20);
    // The emailed link is the same one (the email text itself stays English).
    await invitations.waitForInvitationDeliveries();
    const emailed = String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(emailed).toContain(`/participant/invite?lang=fr#${tokenFromUrl(url.toString())}`);

    const accepted = await app.inject({
      method: 'POST',
      url: '/api/v1/research/invitations/accept',
      headers: participant.headers,
      payload: { token: tokenFromUrl(url.toString()) },
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json()).toMatchObject({ code: draft.code, participantLanguage: 'fr' });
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

    // The token travels in the JSON body only: a URL path would leak it into logs.
    const tokenInPath = await app.inject({
      method: 'POST',
      url: `/api/v1/research/invitations/${token}/accept`,
      headers: participant.headers,
    });
    expect(tokenInPath.statusCode).toBe(404);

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
      participantLanguage: 'en',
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
        // No status (a save keeps it) and no imports (the stored ones are kept).
        experiment: { ...Object.fromEntries(Object.entries(draft).filter(([key]) => key !== 'status')), syncVersion: 1, participantEmails: ['invitee@example.test'] },
        database: {},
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

  it('revokes access as soon as an email is removed from the study (C16)', async () => {
    config.RESEND_API_KEY = '';
    const invitee = await createTestUser({ accountType: 'participant', email: 'removed@example.test' });
    const draft = await emailExperiment(['removed@example.test', 'stays@example.test']);
    const issued = (await send(draft.id)).json() as SendResult;
    const token = tokenFromUrl(issued.invitations.find((item) => item.email === 'removed@example.test')!.inviteUrl!);
    expect((await app.inject({ method: 'POST', url: '/api/v1/research/invitations/accept', headers: invitee.headers, payload: { token } })).statusCode).toBe(200);
    const joined = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: invitee.headers, payload: {} });
    expect(joined.statusCode).toBe(200);
    const participantId = joined.json().participantId as string;

    // A non-structural save (invitee list) is allowed after participants joined.
    const saved = await putExperiment(app, owner, { ...draft, syncVersion: 1, participantEmails: ['stays@example.test'] }, experimentDatabase(draft, {
      videos: [videoRow(draft.id, 'video-1')],
    }));
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await list(draft.id)).json().invitations.map((item: { email: string }) => item.email)).toEqual(['stays@example.test']);

    const study = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}`, headers: invitee.headers });
    expect(study.statusCode).toBe(404);
    const interaction = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: invitee.headers,
      payload: { user: participantRef(draft.id, participantId), interaction: interactionRow(draft.id, participantId, { videoId: 'video-1' }) },
    });
    expect(interaction.statusCode).toBe(404);
    const reaccept = await app.inject({ method: 'POST', url: '/api/v1/research/invitations/accept', headers: invitee.headers, payload: { token } });
    expect(reaccept.statusCode).toBe(404);
  });

  it('sends a fixed subject from the platform with only the escaped study name (C16)', async () => {
    config.RESEND_API_KEY = 'resend-test-key';
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'email-1' }));
    vi.stubGlobal('fetch', fetchMock);
    await prisma.user.update({ where: { id: owner.id }, data: { displayName: 'Your Bank <security@bank.test>' } });
    const draft = await emailExperiment(['target@example.test'], { name: 'Verify your account <a href="http://evil.test">now</a>' });
    expect((await send(draft.id)).statusCode).toBe(200);
    await invitations.waitForInvitationDeliveries();
    const email = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as Record<string, string>;
    expect(email.subject).toBe("You're invited to a research study");
    expect(email.from).toBe(config.EMAIL_FROM);
    expect(email.html).toContain('Verify your account &lt;a href=&quot;http://evil.test&quot;&gt;now&lt;/a&gt;');
    expect(email.html).not.toContain('<a href="http://evil.test">');
    expect(JSON.stringify(email)).not.toContain('Your Bank');
    expect(email.text).toContain('/participant/invite#');
  });

  // The subject is fixed per study language and never names the study; the
  // body speaks the study language and quotes the (escaped) study name.
  const LANGUAGE_EMAILS = {
    en: {
      subject: "You're invited to a research study",
      text: ['You have been invited to take part in a research study hosted on', 'Study: “Café & <b>tea</b> Second line”',
        'Open your personal link to sign in with this email address and start: http', 'If you were not expecting this invitation'],
      html: 'Study: “Café &amp; &lt;b&gt;tea&lt;/b&gt; Second line”',
    },
    fr: {
      subject: 'Invitation à participer à une étude de recherche',
      text: ['Vous êtes invité(e) à participer à une étude de recherche hébergée sur', 'Étude\u00a0: «\u00a0Café & <b>tea</b> Second line\u00a0»',
        'Ouvrez votre lien personnel pour vous connecter avec cette adresse e-mail et commencer\u00a0: http',
        'Si vous n’attendiez pas cette invitation, vous pouvez ignorer cet e-mail.'],
      html: 'Étude\u00a0: «\u00a0Café &amp; &lt;b&gt;tea&lt;/b&gt; Second line\u00a0»',
    },
    nl: {
      subject: 'Uitnodiging voor een wetenschappelijk onderzoek',
      text: ['U bent uitgenodigd om deel te nemen aan een wetenschappelijk onderzoek op', 'Onderzoek: “Café & <b>tea</b> Second line”',
        'Open uw persoonlijke link om u met dit e-mailadres aan te melden en te beginnen: http',
        'Als u deze uitnodiging niet verwachtte, kunt u deze e-mail negeren.'],
      html: 'Onderzoek: “Café &amp; &lt;b&gt;tea&lt;/b&gt; Second line”',
    },
    de: {
      subject: 'Einladung zur Teilnahme an einer wissenschaftlichen Studie',
      text: ['Sie wurden eingeladen, an einer wissenschaftlichen Studie auf', 'Studie: „Café & <b>tea</b> Second line“',
        'Öffnen Sie Ihren persönlichen Link, um sich mit dieser E-Mail-Adresse anzumelden und zu beginnen: http',
        'Falls Sie diese Einladung nicht erwartet haben, können Sie diese E-Mail ignorieren.'],
      html: 'Studie: „Café &amp; &lt;b&gt;tea&lt;/b&gt; Second line“',
    },
  } as const;

  for (const [language, expected] of Object.entries(LANGUAGE_EMAILS)) {
    it(`sends the invitation email in the study language (${language}) with a fixed subject (C16)`, async () => {
      config.RESEND_API_KEY = 'resend-test-key';
      const fetchMock = vi.fn(async () => jsonResponse({ id: 'email-1' }));
      vi.stubGlobal('fetch', fetchMock);
      const draft = await emailExperiment([`${language}-invitee@example.test`], {
        name: 'Café & <b>tea</b>\nSecond line',
        participantLanguage: language,
      });
      const sent = (await send(draft.id)).json() as SendResult;
      await invitations.waitForInvitationDeliveries();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const email = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as Record<string, string>;
      expect(email.subject).toBe(expected.subject);
      expect(email.subject).not.toContain('Café');
      for (const line of expected.text) expect(email.text).toContain(line);
      // The study name is one line (it cannot add lines to the email).
      expect(email.text.split('\n')).toHaveLength(7);
      // The link carries the language before the fragment (English: none).
      const link = sent.invitations[0]!.inviteUrl!;
      expect(link.includes(`?lang=${language}#`)).toBe(language !== 'en');
      expect(email.text).toContain(link);
      expect(email.html).toContain(`<div lang="${language}">`);
      expect(email.html).toContain(expected.html);
      expect(email.html).not.toContain('<b>tea</b>');
      expect(email.html).toContain(`href="${link.replaceAll('&', '&amp;')}"`);
      expect(email.html).toContain(`${language}-invitee@example.test`);
    });
  }

  it('renders every study language with the same parts and no untranslated English (C16)', async () => {
    const { INVITATION_EMAIL_STRINGS, invitationEmailContent } = await import('../src/modules/research/invitation-email.js');
    const english = invitationEmailContent({ language: 'en', host: 'studies.example', to: 'a@example.test', studyName: 'S', inviteUrl: 'https://studies.example/i#t' });
    for (const language of ['fr', 'nl', 'de'] as const) {
      const content = invitationEmailContent({ language, host: 'studies.example', to: 'a@example.test', studyName: 'S', inviteUrl: 'https://studies.example/i#t' });
      expect(content.subject).toBe(INVITATION_EMAIL_STRINGS[language].subject);
      expect(content.text.split('\n')).toHaveLength(english.text.split('\n').length);
      for (const englishLine of english.text.split('\n').filter(Boolean)) expect(content.text).not.toContain(englishLine);
      expect(content.text).toContain('studies.example');
      expect(content.text).toContain('https://studies.example/i#t');
      expect(content.html).toContain('a@example.test');
    }
  });

  it('keeps the study name on one line of at most 200 characters, never cutting a character in half', async () => {
    const { emailStudyName, invitationEmailContent } = await import('../src/modules/research/invitation-email.js');
    // Every line or paragraph break and control character becomes a space.
    expect(emailStudyName('A\r\nB\u2028C\u2029D\u0085E\u000bF\u000cG\u0000H\tI')).toBe('A B C D E F G H I');
    // Bidirectional overrides and isolates cannot disguise the name.
    expect(emailStudyName('Study \u202egnp.exe\u202c \u2066x\u2069')).toBe('Study gnp.exe x');
    // 200 code points: an emoji (two UTF-16 units) is kept whole or dropped whole.
    const name = `${'a'.repeat(199)}😀😀`;
    expect(Array.from(emailStudyName(name))).toHaveLength(200);
    expect(emailStudyName(name).endsWith('😀')).toBe(true);
    expect(emailStudyName(`${'a'.repeat(199)}😀`).length).toBe(201);
    const email = invitationEmailContent({
      language: 'en', host: 'studies.example', to: 'a@example.test', studyName: 'Line\u2028Injected: click here', inviteUrl: 'https://studies.example/i#t',
    });
    expect(email.text).toContain('Study: “Line Injected: click here”');
    expect(email.text.split('\n').some((line) => line.startsWith('Injected'))).toBe(false);
  });

  it('caps the invitation emails a researcher sends per day (C16)', async () => {
    const previousCap = config.RESEARCH_MAX_INVITATION_EMAILS_PER_DAY;
    config.RESEARCH_MAX_INVITATION_EMAILS_PER_DAY = 3;
    const sender = await createTestUser({ accountType: 'researcher' });
    try {
      config.RESEND_API_KEY = '';
      const unsent = (await createExperiment(app, sender, {
        status: 'published', participantMode: 'emailInvites', participantEmails: ['a1@example.test', 'a2@example.test', 'a3@example.test', 'a4@example.test'],
      })).draft;
      const sendAs = (id: string, body: Record<string, unknown> = {}) => app.inject({
        method: 'POST', url: `/api/v1/research/experiments/${id}/invitations/send`, headers: sender.headers, payload: body,
      });
      // Links returned without delivery do not count.
      expect((await sendAs(unsent.id)).statusCode).toBe(200);

      config.RESEND_API_KEY = 'resend-test-key';
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ id: 'email' })));
      const first = (await createExperiment(app, sender, {
        status: 'published', participantMode: 'emailInvites', participantEmails: ['b1@example.test', 'b2@example.test'],
      })).draft;
      expect((await sendAs(first.id)).statusCode).toBe(200);
      await invitations.waitForInvitationDeliveries();

      const second = (await createExperiment(app, sender, {
        status: 'published', participantMode: 'emailInvites', participantEmails: ['c1@example.test', 'c2@example.test'],
      })).draft;
      const refused = await sendAs(second.id);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('INVITATION_QUOTA_EXCEEDED');
      expect(refused.json().error.message).toMatch(/only 1 of your daily 3 remain/);
      // Nothing was issued by the refused send.
      expect((await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${second.id}/invitations`, headers: sender.headers })).json().invitations).toEqual([]);

      // Re-sending one pending invitation still fits.
      const resend = await sendAs(first.id, { resendPending: true });
      expect(resend.statusCode).toBe(409);
      await prisma.researchExperimentInvitation.updateMany({ where: { experimentId: first.id, email: 'b2@example.test' }, data: { acceptedAt: new Date() } });
      expect((await sendAs(first.id, { resendPending: true })).statusCode).toBe(200);
      await invitations.waitForInvitationDeliveries();
      const usage = await prisma.researchInvitationUsage.findMany({ where: { ownerId: sender.id } });
      expect(usage.map((row) => row.emailCount)).toEqual([3]);
    } finally {
      config.RESEARCH_MAX_INVITATION_EMAILS_PER_DAY = previousCap;
    }
  });
});
