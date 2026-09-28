import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';
import {
  createExperiment,
  interactionRow,
  participantUserRow,
  publishExperiment,
  videoRow,
  type ExperimentDraft,
} from './helpers/research.js';

const PYTHON_SOURCE = 'def score_candidate(candidate, context):\n    return 1.0';
const PROJECT_SOURCE = 'class Recommender:\n    SECRET_PROJECT_TOKEN = "project-secret-0xdeadbeef"\n    def rank(self, request):\n        return {}';
const PROJECT_ENVIRONMENT_ID = 'env-secret-environment-id';

describe('research participant routes', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let participant: TestUser;
  let draft: ExperimentDraft;

  beforeAll(async () => {
    app = await buildTestApp();
    owner = await createTestUser({ accountType: 'researcher' });
    participant = await createTestUser({ accountType: 'participant' });
    const created = await createExperiment(app, owner, { status: 'published', shareData: true }, {
      videos: [videoRow('placeholder', 'video-1'), videoRow('placeholder', 'video-2', { position: 1 })],
    });
    draft = created.draft;
    // Researcher Python lives only in the owner's row; write it directly so the
    // save-time Python validation (which needs the recommender) is not involved.
    const { prisma } = await import('../src/lib/prisma.js');
    await prisma.researchExperiment.update({
      where: { id: draft.id },
      data: {
        customAlgorithmName: 'secret-scorer',
        customAlgorithmCode: PYTHON_SOURCE,
        customPreFilterName: 'secret-pre',
        customPreFilterCode: PYTHON_SOURCE,
        // Sandbox project files and the environment id are owner-only (contract P5).
        customAlgorithmMode: 'project',
        customProjectFiles: JSON.stringify({ 'recommender.py': PROJECT_SOURCE, 'helpers/util.py': 'X = 1' }),
        customProjectEnvironmentId: PROJECT_ENVIRONMENT_ID,
        publishedAlgorithms: JSON.stringify([{
          publicationId: 'publication-1',
          name: 'Community baseline',
          version: 1,
          authorDisplayName: 'Someone',
          description: 'Frozen.',
          source: PYTHON_SOURCE,
          contractVersion: 'candidate-context-v1',
          checksum: 'a'.repeat(64),
        }]),
      },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves the participant payload without researcherId, researcher data or Python source', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${draft.code}`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { experiment: Record<string, unknown>; database: Record<string, unknown> };
    expect(body.experiment).not.toHaveProperty('researcherId');
    expect((body.database.experiment as Record<string, unknown>)).not.toHaveProperty('researcherId');
    expect(body.experiment).toMatchObject({
      id: draft.id,
      participantEmails: [],
      customAlgorithmName: 'secret-scorer',
      customAlgorithmCode: '',
      customPreFilterCode: '',
      customPostFilterCode: '',
      customAlgorithmMode: 'project',
      customProjectFiles: {},
      customProjectEnvironmentId: '',
      publishedAlgorithms: [expect.objectContaining({ publicationId: 'publication-1', source: '' })],
      syntheticPersonas: [],
      interactions: '',
      userIds: '',
    });
    expect(JSON.stringify(body)).not.toContain(PYTHON_SOURCE);
    expect(JSON.stringify(body)).not.toContain('SECRET_PROJECT_TOKEN');
    expect(JSON.stringify(body)).not.toContain('helpers/util.py');
    expect(JSON.stringify(body)).not.toContain(PROJECT_ENVIRONMENT_ID);
    expect(body.database).toMatchObject({ users: [], interactions: [], questionnaireResponses: [], syntheticLlmCalls: [] });
    expect((body.database.videos as unknown[]).length).toBe(2);
  });

  it('omits researcherId from the public shared dataset as well', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/research/shared-datasets' });
    expect(list.statusCode).toBe(200);
    const listed = (list.json() as { items: Array<{ id: string }> }).items.find((item) => item.id === draft.id);
    expect(listed).toBeDefined();

    const dataset = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/database` });
    expect(dataset.statusCode).toBe(200);
    const body = dataset.json() as { experiment: Record<string, unknown>; database: { experiment: Record<string, unknown> } };
    expect(body.experiment).not.toHaveProperty('researcherId');
    expect(body.database.experiment).not.toHaveProperty('researcherId');
    expect(JSON.stringify(body)).not.toContain(PYTHON_SOURCE);
    expect(body.experiment).toMatchObject({ customProjectFiles: {}, customProjectEnvironmentId: '' });
    expect(JSON.stringify(body)).not.toContain('SECRET_PROJECT_TOKEN');
    expect(JSON.stringify(body)).not.toContain(PROJECT_ENVIRONMENT_ID);

    // Sharing the algorithm publishes the filters' source, never the project —
    // nor, in project mode, the leftover quick-function code the arm ignores.
    const { prisma } = await import('../src/lib/prisma.js');
    await prisma.researchExperiment.update({ where: { id: draft.id }, data: { shareAlgorithm: true } });
    const sharedAlgorithm = await app.inject({ method: 'GET', url: `/api/v1/research/shared-datasets/${draft.id}/database` });
    expect(sharedAlgorithm.statusCode).toBe(200);
    expect(sharedAlgorithm.json().experiment).toMatchObject({
      shareAlgorithm: true,
      customAlgorithmCode: '',
      customPreFilterCode: PYTHON_SOURCE,
      customProjectFiles: {},
      customProjectEnvironmentId: '',
    });
    expect(sharedAlgorithm.body).not.toContain('SECRET_PROJECT_TOKEN');
    expect(sharedAlgorithm.body).not.toContain(PROJECT_ENVIRONMENT_ID);
    await prisma.researchExperiment.update({ where: { id: draft.id }, data: { shareAlgorithm: false } });
  });

  it('binds a participant, enforces video membership, and stamps interactions with server time', async () => {
    const participantId = 'p-001';
    const unbound = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: participant.headers,
      payload: {
        user: participantUserRow(draft.id, participantId),
        interaction: interactionRow(draft.id, participantId, { videoId: 'video-1' }),
      },
    });
    expect(unbound.statusCode).toBe(403);

    const assignment = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/assignment`,
      headers: participant.headers,
      payload: { participantId },
    });
    expect(assignment.statusCode).toBe(200);
    expect(assignment.json()).toMatchObject({ participantId, algorithmId: expect.any(String) });

    const foreignVideo = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: participant.headers,
      payload: {
        user: participantUserRow(draft.id, participantId),
        interaction: interactionRow(draft.id, participantId, { videoId: 'not-a-member' }),
      },
    });
    expect(foreignVideo.statusCode).toBe(400);

    const before = Date.now();
    const saved = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/interactions`,
      headers: participant.headers,
      payload: {
        user: participantUserRow(draft.id, participantId),
        interaction: interactionRow(draft.id, participantId, {
          interactionId: 'int-fixed',
          videoId: 'video-1',
          createdAt: '2000-01-01T00:00:00.000Z',
        }),
      },
    });
    expect(saved.statusCode).toBe(200);
    const ack = saved.json() as { createdAt: string; completedVideoCount: number; videoPhaseComplete: boolean };
    expect(new Date(ack.createdAt).getTime()).toBeGreaterThanOrEqual(before - 1_000);
    expect(ack.createdAt).not.toBe('2000-01-01T00:00:00.000Z');
    expect(ack).toMatchObject({ completedVideoCount: 1, videoPhaseComplete: true });

    const { prisma } = await import('../src/lib/prisma.js');
    const stored = await prisma.researchExperimentInteraction.findUnique({
      where: { experimentId_interactionId: { experimentId: draft.id, interactionId: 'int-fixed' } },
    });
    expect(stored?.createdAt).toBe(ack.createdAt);
    expect(stored?.source).toBe('runtime');

    const ownerView = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/${draft.id}/database`,
      headers: owner.headers,
    });
    const database = ownerView.json().database as { interactions: Array<{ interactionId: string; userId: string }> };
    expect(database.interactions.map((row) => row.interactionId)).toEqual(['int-fixed']);
  });

  it('keeps a participant from writing under another participant identifier', async () => {
    const intruder = await createTestUser({ accountType: 'participant' });
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/research/experiments/${draft.id}/assignment`,
      headers: intruder.headers,
      payload: { participantId: 'p-001' },
    });
    expect(response.statusCode).toBe(409);
  });

  it('rejects participant access to unpublished studies', async () => {
    const hidden = await createExperiment(app, owner);
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${hidden.draft.code}`,
      headers: participant.headers,
    });
    expect(response.statusCode).toBe(404);
    await publishExperiment(app, owner, hidden.draft.id);
    const visible = await app.inject({
      method: 'GET',
      url: `/api/v1/research/experiments/code/${hidden.draft.code}`,
      headers: participant.headers,
    });
    expect(visible.statusCode).toBe(200);
  });
});
