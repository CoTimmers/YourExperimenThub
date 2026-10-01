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
  completionUrlProblem,
} from '../src/modules/research/completion-url.js';
import { buildTestApp, createTestUser } from './helpers/integration.js';
import { createExperiment, experimentDatabase, experimentDraft, putExperiment, videoRow } from './helpers/research.js';

// The completion URL of a study (API-CONTRACT.md "Completion URL"): the
// rules (https only, no credentials, no whitespace or control characters,
// known placeholders outside the host, length), shared with the web app; the
// payloads that carry it (owner, participant — never a shared dataset); and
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
});

describe('completion URL of a study', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it('is refused at save when invalid, stored when valid, and carried by the owner and participant payloads only', async () => {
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
    const participantView = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    expect(participantView.json().experiment.completionUrl).toBe(completionUrl);
    // Another researcher's view of the shared dataset never carries the study's completion code.
    const colleague = await createTestUser({ accountType: 'researcher' });
    const shared = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/database`, headers: colleague.headers });
    expect(shared.statusCode, shared.body).toBe(200);
    expect(shared.json().experiment.completionUrl).toBe('');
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
    const participantView = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${draft.code}` });
    expect(participantView.json().experiment.completionUrl).toBe(fixed);
  });
});
