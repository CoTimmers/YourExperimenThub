import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ACCOUNT_ERROR_CODES as FRONTEND_ACCOUNT_ERROR_CODES,
  ACCOUNT_LIMITS,
  DELETION_CHOICES as FRONTEND_DELETION_CHOICES,
  PERSONAL_DATA_EXPORT_FORMAT as FRONTEND_EXPORT_FORMAT,
  PERSONAL_DATA_EXPORT_VERSION as FRONTEND_EXPORT_VERSION,
} from '../../frontend/src/lib/accountContract.ts';
import { AUTH_LIMITS } from '../../frontend/src/lib/authLimits.ts';
import { DeletionChoice } from '@prisma/client';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import { createExperiment, interactionRow, participantRef, videoRow } from './helpers/research.js';
import { loginUser } from './helpers/session.js';

// Personal-data export (API-CONTRACT.md "Account"): one JSON attachment with
// everything the platform holds about the signed-in account — never secrets,
// never another person's data — and the account contract the web app mirrors.
const CONSENT = 'Consent text of the export study.';
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

describe('personal data export', () => {
  let app: FastifyInstance;
  let prisma: typeof import('../src/lib/prisma.js')['prisma'];

  beforeAll(async () => {
    app = await buildTestApp();
    ({ prisma } = await import('../src/lib/prisma.js'));
  });

  afterAll(async () => {
    await app.close();
  });

  const exportOf = (user: TestUser) => app.inject({ method: 'GET', url: '/api/v1/account/export', headers: user.headers });

  it('exports a participant\'s account, consents, sessions, activity and study participation', async () => {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser();
    const other = await createTestUser();
    await prisma.user.update({ where: { id: participant.id }, data: { contactAgain: true, contactAgainUpdatedAt: new Date() } });
    await loginUser(app, participant.email, 'password123'); // one sign-in session

    const { draft } = await createExperiment(app, researcher, {
      status: 'published',
      consentText: CONSENT,
      endFormEnabled: true,
      questions: [{ id: 'q1', text: 'Your opinion?', type: 'text' }],
    }, { videos: [videoRow('placeholder', 'video-1')] });
    const joined = await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers,
      payload: { externalId: 'PROLIFIC-EXPORT', consentTextHash: sha256(CONSENT) },
    });
    const participantId = joined.json().participantId as string;
    await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/interactions`, headers: participant.headers,
      payload: { user: participantRef(draft.id, participantId), interaction: interactionRow(draft.id, participantId, { videoId: 'video-1', textFeedback: 'Loved it' }) },
    });
    await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/questionnaire-responses`, headers: participant.headers,
      payload: { user: participantRef(draft.id, participantId), responses: [{ questionId: 'q1', answerText: 'Fine.' }] },
    });
    const otherJoin = await app.inject({
      method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: other.headers, payload: { consentTextHash: sha256(CONSENT) },
    });
    const otherId = otherJoin.json().participantId as string;

    const { id: videoId } = await createTestVideo({ ownerId: researcher.id });
    await app.inject({ method: 'PUT', url: `/api/v1/videos/${videoId}/reaction`, headers: participant.headers, payload: { type: 'dislike' } });
    await app.inject({ method: 'POST', url: `/api/v1/videos/${videoId}/comments`, headers: participant.headers, payload: { text: 'My words' } });
    await app.inject({ method: 'POST', url: `/api/v1/videos/${videoId}/comments`, headers: other.headers, payload: { text: 'Their words' } });
    await app.inject({ method: 'PUT', url: `/api/v1/subscriptions/${researcher.handle}`, headers: participant.headers, payload: { subscribed: true } });
    await app.inject({ method: 'POST', url: `/api/v1/videos/${videoId}/view`, headers: participant.headers });

    const response = await exportOf(participant);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['content-disposition']).toMatch(/^attachment; filename="personal-data-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(response.headers['cache-control']).toBe('no-store');
    const data = response.json();
    expect(data).toMatchObject({
      format: FRONTEND_EXPORT_FORMAT,
      version: FRONTEND_EXPORT_VERSION,
      account: { id: participant.id, email: participant.email, accountType: 'participant' },
      consents: { contactAgain: true },
    });
    expect(data.consents.contactAgainUpdatedAt).toEqual(expect.any(String));
    expect(data.sessions.length).toBeGreaterThanOrEqual(1);
    for (const session of data.sessions) expect(Object.keys(session).sort()).toEqual(['createdAt', 'expiresAt', 'replacedAt']);
    expect(data.comments.map((comment: { text: string }) => comment.text)).toEqual(['My words']);
    expect(data.videoReactions).toEqual([expect.objectContaining({ videoId, type: 'dislike' })]);
    expect(data.subscriptions).toEqual([expect.objectContaining({ channelId: researcher.id, channelHandle: researcher.handle })]);
    expect(data.watchHistory).toEqual([expect.objectContaining({ videoId })]);
    // The view de-duplication key naming the account (kept at most 24 h).
    expect(data.viewDeduplication).toEqual([{ videoId, viewedAt: expect.any(String) }]);
    // The last member marks a complete file (a stream cut short lacks it).
    expect(Object.keys(data).at(-1)).toBe('complete');
    expect(data.complete).toBe(true);
    expect(response.body.endsWith('"complete":true}')).toBe(true);
    expect(data.videos).toEqual([]);

    expect(data.research.participations).toHaveLength(1);
    const [participation] = data.research.participations;
    expect(participation).toMatchObject({
      experimentId: draft.id,
      studyName: draft.name,
      participantId,
      externalId: 'PROLIFIC-EXPORT',
      consentTextHash: sha256(CONSENT),
      contactAgain: true,
    });
    expect(participation.consentedAt).toEqual(expect.any(String));
    expect(participation.interactions).toEqual([expect.objectContaining({ videoId: 'video-1', textFeedback: 'Loved it' })]);
    expect(participation.questionnaireResponses).toEqual([expect.objectContaining({ questionId: 'q1', answerText: 'Fine.' })]);
    expect(participation.recommendationSlates).toEqual([]);
    expect(data.research).toMatchObject({ invitations: [], ownedStudies: [], environments: [], publishedAlgorithms: [] });

    // No secret and nobody else's data.
    const text = response.body;
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: participant.id } });
    const tokenHashes = (await prisma.refreshToken.findMany({ where: { userId: participant.id } })).map((token) => token.tokenHash);
    for (const secret of [stored.passwordHash, ...tokenHashes, other.email, otherId, 'Their words', researcher.email]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('lists a researcher\'s own research with the study export that holds its data', async () => {
    const researcher = await createTestUser({ accountType: 'researcher' });
    const { draft } = await createExperiment(app, researcher, { status: 'published' }, { videos: [videoRow('placeholder', 'video-1')] });
    await createTestVideo({ ownerId: researcher.id, title: 'My upload' });
    const response = await exportOf(researcher);
    expect(response.statusCode, response.body).toBe(200);
    const data = response.json();
    expect(data.videos).toEqual([expect.objectContaining({ title: 'My upload' })]);
    expect(data.research.ownedStudies).toEqual([expect.objectContaining({
      id: draft.id,
      code: draft.code,
      dataExport: `/api/v1/research/experiments/${draft.id}/export?format=json`,
    })]);
    // The link works for the owner.
    const study = await app.inject({ method: 'GET', url: data.research.ownedStudies[0].dataExport, headers: researcher.headers });
    expect(study.statusCode).toBe(200);
  });

  it('needs a signed-in account', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/account/export' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/account/deletion-preview' })).statusCode).toBe(401);
  });
});

describe('account contract (web app mirror)', () => {
  it('agrees on the deletion choices, export format, error codes and field limits', async () => {
    const schemas = await import('../src/modules/account/schemas.js');
    expect([...FRONTEND_DELETION_CHOICES]).toEqual([...schemas.DELETION_CHOICES]);
    expect([...FRONTEND_DELETION_CHOICES]).toEqual(Object.values(DeletionChoice));
    expect(FRONTEND_EXPORT_FORMAT).toBe(schemas.PERSONAL_DATA_EXPORT_FORMAT);
    expect(FRONTEND_EXPORT_VERSION).toBe(schemas.PERSONAL_DATA_EXPORT_VERSION);
    expect(FRONTEND_ACCOUNT_ERROR_CODES).toEqual(schemas.ACCOUNT_ERROR_CODES);
    const password = schemas.DeleteAccountSchema.shape.password;
    expect(password.safeParse('x'.repeat(ACCOUNT_LIMITS.passwordMaxLength)).success).toBe(true);
    expect(password.safeParse('x'.repeat(ACCOUNT_LIMITS.passwordMaxLength + 1)).success).toBe(false);
    expect(ACCOUNT_LIMITS.passwordMaxLength).toBe(AUTH_LIMITS.passwordMaxLength);
  });
});
