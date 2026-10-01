import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser } from './helpers/integration.js';

// API answers are never kept by a browser or shared cache (app.ts onSend
// hook). Routes with their own policy keep it: the participant study payload
// (`private, no-cache` + ETag, research-participant.test.ts), the personal
// data export (account-export.test.ts) and /media.
describe('Cache-Control of API responses', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('is no-store on JSON answers, errors and unknown API routes', async () => {
    const user = await createTestUser({ accountType: 'researcher' });
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: user.headers });
    expect(me.statusCode).toBe(200);
    expect(me.headers['cache-control']).toBe('no-store');

    const anonymous = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.headers['cache-control']).toBe('no-store');

    const unknown = await app.inject({ method: 'GET', url: '/api/v1/no-such-route' });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.headers['cache-control']).toBe('no-store');

    const capabilities = await app.inject({ method: 'GET', url: '/api/v1/capabilities' });
    expect(capabilities.statusCode).toBe(200);
    expect(capabilities.headers['cache-control']).toBe('no-store');
  });

  it('leaves media responses to their own policy', async () => {
    const missing = await app.inject({ method: 'GET', url: '/media/videos/does-not-exist/stream' });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['cache-control']).not.toBe('no-store');
  });
});
