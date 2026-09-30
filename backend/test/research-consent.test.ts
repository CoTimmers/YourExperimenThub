import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import {
  createExperiment,
  experimentDraft,
  participantUserRow,
  putExperiment,
  videoRow,
} from './helpers/research.js';

// Informed consent per study (API-CONTRACT.md "Informed consent"): the
// researcher's consent text is part of the draft; the first join must carry
// the participant's agreement (the payload's consentTextHash), which the
// participant row records (time and text hash); the text is locked once data
// collection started; owner tables and exports carry the consent time.
const CONSENT = 'This study is run by the Example Lab.\nYour answers are used for research only.\nContact: lab@example.test';
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

describe('informed consent', () => {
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

  const join = (user: TestUser, experimentId: string, payload: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: `/api/v1/research/experiments/${experimentId}/assignment`, headers: user.headers, payload });
  const participantPayload = async (code: string, user: TestUser) => {
    const response = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/code/${code}`, headers: user.headers });
    expect(response.statusCode, response.body).toBe(200);
    return response.json().experiment as { consentText: string; consentTextHash: string };
  };

  it('serves the text and its hash, and requires the agreement at the first join only', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published', consentText: CONSENT }, {
      videos: [videoRow('placeholder', 'video-1')],
    });
    const participant = await createTestUser();
    const payload = await participantPayload(draft.code, participant);
    expect(payload).toMatchObject({ consentText: CONSENT, consentTextHash: sha256(CONSENT) });

    // Without the agreement: 409 CONSENT_REQUIRED, and nothing is written.
    const missing = await join(participant, draft.id);
    expect(missing.statusCode).toBe(409);
    expect(missing.json().error.code).toBe('CONSENT_REQUIRED');
    // Agreeing to another text (the page showed an older version): 409 CONSENT_CHANGED.
    const stale = await join(participant, draft.id, { consentTextHash: sha256('an older text') });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('CONSENT_CHANGED');
    // Not a hash at all: 400.
    expect((await join(participant, draft.id, { consentTextHash: 'yes' })).statusCode).toBe(400);
    expect(await prisma.researchExperimentUser.count({ where: { experimentId: draft.id } })).toBe(0);
    expect((await prisma.researchExperiment.findUniqueOrThrow({ where: { id: draft.id } })).participantCount).toBe(0);

    const before = Date.now();
    const agreed = await join(participant, draft.id, { consentTextHash: payload.consentTextHash });
    expect(agreed.statusCode, agreed.body).toBe(200);
    const row = await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: draft.id } });
    expect(row.consentTextHash).toBe(sha256(CONSENT));
    expect(row.consentedAt!.getTime()).toBeGreaterThanOrEqual(before - 1_000);

    // Re-joining (another page, a reload) needs no new agreement and keeps the first one.
    const rejoin = await join(participant, draft.id);
    expect(rejoin.statusCode, rejoin.body).toBe(200);
    expect(rejoin.json().participantId).toBe(agreed.json().participantId);
    expect((await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: draft.id } })).consentedAt)
      .toEqual(row.consentedAt);

    // Owner rows and exports carry the consent time and text hash.
    const table = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/tables/users`, headers: owner.headers });
    expect(table.json().items[0]).toMatchObject({ consentedAt: row.consentedAt!.toISOString(), consentTextHash: sha256(CONSENT) });
    const csv = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/export?format=csv&table=users`, headers: owner.headers });
    const [header, line] = csv.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(header).toContain('consentedAt,consentTextHash');
    expect(line).toContain(row.consentedAt!.toISOString());
  });

  it('asks nothing of a study without consent text', async () => {
    const { draft } = await createExperiment(app, owner, { status: 'published' }, { videos: [videoRow('placeholder', 'video-1')] });
    const participant = await createTestUser();
    expect(await participantPayload(draft.code, participant)).toMatchObject({ consentText: '', consentTextHash: '' });
    const joined = await join(participant, draft.id);
    expect(joined.statusCode, joined.body).toBe(200);
    expect(await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: draft.id } }))
      .toMatchObject({ consentedAt: null, consentTextHash: '' });
  });

  it('records the consent of a manual-mode claim', async () => {
    const { draft } = await createExperiment(app, owner, {
      status: 'published',
      consentText: CONSENT,
      algorithms: ['popularity', 'recency'],
      algorithmAssignmentMode: 'manual',
    }, {
      videos: [videoRow('placeholder', 'video-1')],
      users: [participantUserRow('placeholder', 'PANEL-7K2Q9', { algorithmId: 'recency', assignmentSource: 'manual' })],
    });
    const participant = await createTestUser();
    const refused = await join(participant, draft.id, { externalId: 'PANEL-7K2Q9' });
    expect(refused.json().error.code).toBe('CONSENT_REQUIRED');
    expect(await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: draft.id } })).toMatchObject({ accountId: null });
    const claimed = await join(participant, draft.id, { externalId: 'PANEL-7K2Q9', consentTextHash: sha256(CONSENT) });
    expect(claimed.statusCode, claimed.body).toBe(200);
    expect(await prisma.researchExperimentUser.findFirstOrThrow({ where: { experimentId: draft.id } }))
      .toMatchObject({ accountId: participant.id, consentTextHash: sha256(CONSENT), source: 'imported' });
  });

  it('lets the text change until the first participant joined, then locks it', async () => {
    const { draft, syncVersion } = await createExperiment(app, owner, { status: 'published', consentText: CONSENT }, {
      videos: [videoRow('placeholder', 'video-1')],
    });
    const edited = { ...draft, consentText: `${CONSENT}\nVersion 2`, syncVersion };
    const beforeJoin = await putExperiment(app, owner, edited, {});
    expect(beforeJoin.statusCode, beforeJoin.body).toBe(200);
    const participant = await createTestUser();
    // The participant read version 1: its agreement no longer matches.
    expect((await join(participant, draft.id, { consentTextHash: sha256(CONSENT) })).json().error.code).toBe('CONSENT_CHANGED');
    expect((await join(participant, draft.id, { consentTextHash: sha256(edited.consentText) })).statusCode).toBe(200);

    const locked = await putExperiment(app, owner, { ...edited, consentText: 'Something else', syncVersion: syncVersion + 1 }, {});
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error).toMatchObject({ code: 'EXPERIMENT_LOCKED', message: expect.stringMatching(/informed consent text/) });
    // The same text still saves (other fields remain editable).
    const renamed = await putExperiment(app, owner, { ...edited, name: 'Renamed', syncVersion: syncVersion + 1 }, {});
    expect(renamed.statusCode, renamed.body).toBe(200);
  });

  it('bounds the text, refuses the read-only hash in a save and keeps the consent time out of shared datasets', async () => {
    const tooLong = await putExperiment(app, owner, { ...experimentDraft(), consentText: 'x'.repeat(20_001) });
    expect(tooLong.statusCode).toBe(400);
    const withHash = await putExperiment(app, owner, { ...experimentDraft(), consentTextHash: sha256('x') });
    expect(withHash.statusCode).toBe(400);
    expect(withHash.json().error.message).toMatch(/Unrecognized key.*consentTextHash/);

    const { draft } = await createExperiment(app, owner, { status: 'published', consentText: CONSENT, shareData: true }, {
      videos: [videoRow('placeholder', 'video-1')],
    });
    const participant = await createTestUser();
    expect((await join(participant, draft.id, { consentTextHash: sha256(CONSENT) })).statusCode).toBe(200);
    const viewer = await createTestUser({ accountType: 'researcher' });
    const shared = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/tables/users`, headers: viewer.headers });
    expect(shared.statusCode, shared.body).toBe(200);
    expect(shared.json().items[0]).toMatchObject({ consentedAt: '', consentTextHash: sha256(CONSENT), joinedAt: '' });
    const summary = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/database`, headers: viewer.headers });
    expect(summary.json().experiment).toMatchObject({ consentText: CONSENT, consentTextHash: sha256(CONSENT) });
  });

  it('keeps the owner draft and summaries in step', async () => {
    const { draft } = await createExperiment(app, owner, { consentText: CONSENT });
    const full = await app.inject({ method: 'GET', url: `/api/v1/research/experiments/${draft.id}/database`, headers: owner.headers });
    expect(full.json().experiment).toMatchObject({ consentText: CONSENT, consentTextHash: sha256(CONSENT) });
    const mine = await app.inject({ method: 'GET', url: '/api/v1/research/experiments/mine', headers: owner.headers });
    const listed = (mine.json().items as Array<{ id: string; consentText: string }>).find((item) => item.id === draft.id);
    expect(listed).toMatchObject({ consentText: CONSENT });
  });
});
