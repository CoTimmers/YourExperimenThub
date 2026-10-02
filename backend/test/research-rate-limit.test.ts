import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestUser, type TestUser } from './helpers/integration.js';
import { buildTestAppWith } from './helpers/session.js';

// Research route limits are plain `config.rateLimit` blocks, so they apply as
// soon as the plugin is registered (always outside tests; opted in here).
describe('research route rate limits', () => {
  let app: FastifyInstance;
  let researcher: TestUser;

  beforeAll(async () => {
    app = await buildTestAppWith({ rateLimit: true });
    researcher = await createTestUser({ accountType: 'researcher' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('caps synthetic run starts at 3 per hour per user and counts refused attempts', async () => {
    const start = () => app.inject({
      method: 'POST',
      url: '/api/v1/research/experiments/missing/synthetic-runs',
      headers: researcher.headers,
      payload: { openRouterApiKey: 'sk-test' },
    });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const response = await start();
      expect(response.statusCode, `attempt ${attempt}`).toBe(404);
      expect(response.headers['x-ratelimit-limit']).toBe('3');
    }
    const limited = await start();
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');

    const other = await createTestUser({ accountType: 'researcher' });
    const separate = await app.inject({
      method: 'POST',
      url: '/api/v1/research/experiments/missing/synthetic-runs',
      headers: other.headers,
      payload: { openRouterApiKey: 'sk-test' },
    });
    expect(separate.statusCode).toBe(404);
  });

  it('applies the per-route budgets while reads keep the global one', async () => {
    const mine = await app.inject({ method: 'GET', url: '/api/v1/research/experiments/mine', headers: researcher.headers });
    expect(mine.statusCode).toBe(200);
    expect(mine.headers['x-ratelimit-limit']).toBe('300');

    const enrich = await app.inject({
      method: 'POST',
      url: '/api/v1/research/experiments/missing/videos/enrich',
      headers: researcher.headers,
      payload: {},
    });
    expect(enrich.statusCode).toBe(404);
    expect(enrich.headers['x-ratelimit-limit']).toBe('30');

    const send = await app.inject({
      method: 'POST',
      url: '/api/v1/research/experiments/missing/invitations/send',
      headers: researcher.headers,
      payload: {},
    });
    expect(send.headers['x-ratelimit-limit']).toBe('5');
  });
});
