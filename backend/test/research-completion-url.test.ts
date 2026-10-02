import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  COMPLETION_URL_MAX_LENGTH,
  COMPLETION_URL_PLACEHOLDERS as FRONTEND_PLACEHOLDERS,
  completionRedirectUrl,
  completionUrlProblem as frontendProblem,
} from '../../frontend/src/lib/completionUrl.ts';
import {
  COMPLETION_URL_PLACEHOLDERS,
  MAX_COMPLETION_URL_LENGTH,
  completionRedirectUrl as backendRedirectUrl,
  completionUrlProblem,
} from '../src/modules/research/completion-url.js';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import {
  createExperiment,
  experimentDatabase,
  experimentDraft,
  interactionRow,
  participantRef,
  putExperiment,
  videoRow,
} from './helpers/research.js';

// The completion URL of a study (API-CONTRACT.md "Completion URL"): the
// rules (https only, no credentials, no whitespace or control characters,
// known placeholders outside the host, length), shared with the web app; the
// template reaches the owner only (it usually carries the recruitment
// platform's completion code — never the participant payload nor a shared
// dataset); a participant gets their own link, placeholders filled in, from
// the progress answers once the server counts their study as completed; and
// it stays editable once data collection started.

const PROLIFIC = 'https://app.prolific.com/submissions/complete?cc=C1A2B3C4';

const ACCEPTED = [
  '',
  PROLIFIC,
  'https://example.org',
  'HTTPS://Example.org/done',
  'https://survey.example.org/end?pid={externalId}&sid={participantId}#{externalId}',
  'https://example.org/complete/{participantId}/thanks',
  'https://example.org:8443/x?a=1&b=%7Bliteral%7D',
  `https://example.org/${'a'.repeat(MAX_COMPLETION_URL_LENGTH - 'https://example.org/'.length)}`,
];

const REFUSED = [
  'http://app.prolific.com/submissions/complete?cc=X',
  'javascript:alert(1)',
  'data:text/html,hello',
  'ftp://example.org/file',
  '//example.org/path',
  'app.prolific.com/submissions/complete',
  'https://',
  'https://user:secret@example.org/done',
  'https://user@example.org/done',
  'https://example.org/done ',
  ' https://example.org/done',
  'https://example.org/a b',
  'https://example.org/\u0000',
  'https://example.org/\u0007x',
  'https://example.org/\nx',
  'https://example.org/\u0085',
  'https://example.org/?id={PROLIFIC_PID}',
  'https://example.org/?id={externalid}',
  'https://example.org/?id={}',
  'https://example.org/?id={externalId',
  'https://example.org/?id=externalId}',
  'https://{externalId}.example.org/done',
  'https://example.org{participantId}/done',
  `https://example.org/${'a'.repeat(MAX_COMPLETION_URL_LENGTH)}`,
];

describe('completion URL rules', () => {
  it('accepts https links with known placeholders and refuses everything else', () => {
    for (const value of ACCEPTED) expect(completionUrlProblem(value), JSON.stringify(value)).toBeNull();
    for (const value of REFUSED) expect(completionUrlProblem(value), JSON.stringify(value)).toEqual(expect.any(String));
  });

  it('are the web app\'s rules (frontend lib/completionUrl.ts)', () => {
    expect(COMPLETION_URL_MAX_LENGTH).toBe(MAX_COMPLETION_URL_LENGTH);
    expect([...FRONTEND_PLACEHOLDERS]).toEqual([...COMPLETION_URL_PLACEHOLDERS]);
    for (const value of [...ACCEPTED, ...REFUSED]) {
      expect(frontendProblem(value) === null, JSON.stringify(value)).toBe(completionUrlProblem(value) === null);
    }
  });

  it('fills in the placeholders URL-encoded, never changing the host', () => {
    const url = completionRedirectUrl('https://example.org/end/{participantId}?pid={externalId}&again={externalId}', {
      externalId: 'a b&c=d#e/f?g@evil.example$&',
      participantId: 'p-0123',
    });
    expect(url).toBe('https://example.org/end/p-0123?pid=a%20b%26c%3Dd%23e%2Ff%3Fg%40evil.example%24%26&again=a%20b%26c%3Dd%23e%2Ff%3Fg%40evil.example%24%26');
    expect(new URL(url!).host).toBe('example.org');
    expect(new URL(url!).searchParams.get('pid')).toBe('a b&c=d#e/f?g@evil.example$&');
    expect(completionRedirectUrl(PROLIFIC, { externalId: '', participantId: 'p' })).toBe(PROLIFIC);
    expect(completionRedirectUrl('https://example.org/?id={externalId}', { externalId: '', participantId: 'p' })).toBe('https://example.org/?id=');
    expect(completionRedirectUrl('', { externalId: 'x', participantId: 'p' })).toBeNull();
    expect(completionRedirectUrl('http://example.org/', { externalId: 'x', participantId: 'p' })).toBeNull();
  });

  it('are filled in by the server exactly as the web app\'s builder example does', () => {
    const values = { externalId: 'a b&c=d#e/f?g@evil.example$&é', participantId: 'p-0123' };
    for (const template of ACCEPTED) expect(backendRedirectUrl(template, values), template).toBe(completionRedirectUrl(template, values) ?? '');
    for (const template of REFUSED) expect(backendRedirectUrl(template, values), template).toBe('');
  });
});

describe('completion URL of a study', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it('is refused at save when invalid, stored when valid, and carried by the owner payloads only', async () => {
    const owner = await createTestUser({ accountType: 'researcher' });
    for (const completionUrl of ['http://example.org/', 'https://example.org/?id={PROLIFIC_PID}', 'https://{externalId}.example.org/']) {
      const draft = experimentDraft({ completionUrl });
      const refused = await putExperiment(app, owner, draft, experimentDatabase(draft, { videos: [videoRow(draft.id, 'video-1')] }));
      expect(refused.statusCode, completionUrl).toBe(400);
      expect(refused.json().error.message).toContain('completionUrl');
    }

    const completionUrl = 'https://app.prolific.com/submissions/complete?cc=C1A2B3C4&pid={externalId}';
    const { draft } = await createExperiment(app, owner, { status: 'published', completionUrl, shareData: true }, { videos: [videoRow('placeholder', 'video-1')] });
    const ownerView = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
    expect(ownerView.json().experiment.completionUrl).toBe(completionUrl);
    const mine = await app.inject({ method: 'GET', url: '/api/v1/research/experiments/mine', headers: owner.headers });
    expect(mine.json().items.find((item: { id: string }) => item.id === draft.id).completionUrl).toBe(completionUrl);
    // Anyone with the study link reads the participant payload: it only says there is a URL (REVIEW-D 1).
    const participantView = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    expect(participantView.statusCode, participantView.body).toBe(200);
    expect(participantView.json().experiment).toMatchObject({ completionUrl: '', hasCompletionUrl: true });
    expect(participantView.body).not.toContain('C1A2B3C4');
    // Another researcher's view of the shared dataset never carries the study's completion code.
    const colleague = await createTestUser({ accountType: 'researcher' });
    const shared = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/database`, headers: colleague.headers });
    expect(shared.statusCode, shared.body).toBe(200);
    expect(shared.json().experiment.completionUrl).toBe('');
    expect(shared.body).not.toContain('C1A2B3C4');
  });

  it('reaches a participant only once the server counts their study as completed, with their values filled in', async () => {
    const owner = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser({ accountType: 'participant' });
    const template = 'https://app.prolific.com/submissions/complete?cc=C1A2B3C4&pid={externalId}&sid={participantId}';
    const { draft } = await createExperiment(app, owner, { status: 'published', completionUrl: template }, { videos: [videoRow('placeholder', 'video-1')] });
    const join = (user: TestUser, payload: Record<string, unknown> = {}) =>
      app.inject({ method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: user.headers, payload });
    const progress = (user: TestUser) =>
      app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/progress`, headers: user.headers });

    const joined = await join(participant, { externalId: 'PRO 42/x' });
    expect(joined.statusCode, joined.body).toBe(200);
    const participantId = joined.json().participantId as string;
    expect(joined.json()).toMatchObject({ completionUrl: '', progress: { completed: false } });
    const before = await progress(participant);
    expect(before.json()).toMatchObject({ completionUrl: '', progress: { completed: false } });
    // Signed in, the participant payload is no different.
    const payload = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}`, headers: participant.headers });
    for (const response of [joined, before, payload]) expect(response.body).not.toContain('C1A2B3C4');

    const recorded = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: participant.headers,
      payload: { user: participantRef(draft.id, participantId), interaction: interactionRow(draft.id, participantId, { videoId: 'video-1' }) },
    });
    expect(recorded.statusCode, recorded.body).toBe(200);
    expect(recorded.body).not.toContain('C1A2B3C4');

    const expected = `https://app.prolific.com/submissions/complete?cc=C1A2B3C4&pid=PRO%2042%2Fx&sid=${participantId}`;
    const after = await progress(participant);
    expect(after.json()).toMatchObject({ completionUrl: expected, progress: { completed: true }, preview: false });
    // Re-joining (another tab) resumes the same state.
    expect((await join(participant)).json()).toMatchObject({ completionUrl: expected, progress: { completed: true } });

    // The owner's preview has no binding: it never gets a link to leave for.
    expect((await progress(owner)).json()).toMatchObject({ preview: true, completionUrl: '' });

    // A study without a completion URL: nothing, completed or not.
    const plain = await createExperiment(app, owner, { status: 'published' }, { videos: [videoRow('placeholder', 'video-1')] });
    const plainPayload = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${plain.draft.code}` });
    expect(plainPayload.json().experiment).toMatchObject({ completionUrl: '', hasCompletionUrl: false });
    const other = await createTestUser({ accountType: 'participant' });
    const otherJoin = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${plain.draft.id}/assignment`, headers: other.headers, payload: {} });
    const otherId = otherJoin.json().participantId as string;
    await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${plain.draft.id}/interactions`,
      headers: other.headers,
      payload: { user: participantRef(plain.draft.id, otherId), interaction: interactionRow(plain.draft.id, otherId, { videoId: 'video-1' }) },
    });
    const plainProgress = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${plain.draft.id}/progress`, headers: other.headers });
    expect(plainProgress.json()).toMatchObject({ completionUrl: '', progress: { completed: true } });
  });

  it('can still be changed once data collection started (not part of the structural lock)', async () => {
    const owner = await createTestUser({ accountType: 'researcher' });
    const participant = await createTestUser({ accountType: 'participant' });
    const { draft, syncVersion } = await createExperiment(app, owner, { status: 'published', completionUrl: PROLIFIC }, {
      videos: [videoRow('placeholder', 'video-1')],
    });
    const joined = await app.inject({ method: 'POST', url: `/api/v1/research/experiments/${draft.id}/assignment`, headers: participant.headers, payload: {} });
    expect(joined.statusCode, joined.body).toBe(200);
    const fixed = 'https://app.prolific.com/submissions/complete?cc=FIXED123';
    // Tables left out keep their stored rows; only the definition changes.
    const saved = await putExperiment(app, owner, { ...draft, completionUrl: fixed, syncVersion }, {});
    expect(saved.statusCode, saved.body).toBe(200);
    const ownerView = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
    expect(ownerView.json().experiment.completionUrl).toBe(fixed);
    const participantView = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    expect(participantView.json().experiment).toMatchObject({ completionUrl: '', hasCompletionUrl: true });
  });
});
