import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser } from './helpers/integration.js';

describe('integration test harness', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves liveness without dependencies', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/healthz' });
    expect(response.statusCode).toBe(200);
  });

  it('authenticates a directly created user against the per-file database', async () => {
    const user = await createTestUser({ accountType: 'researcher' });
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: user.headers });
    expect(response.statusCode).toBe(200);
    expect(response.json().user.handle).toBe(user.handle);
  });
});
