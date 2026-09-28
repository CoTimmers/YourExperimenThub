import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp } from './helpers/integration.js';
import { registerUser } from './helpers/session.js';

// Production without RESEARCHER_SIGNUP_CODE / ALLOW_OPEN_RESEARCHER_SIGNUP.
vi.mock('../src/config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config.js')>();
  return { ...actual, isProd: true };
});

describe('researcher signup in `closed` mode', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('advertises the mode', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/registration-options' });
    expect(response.json()).toEqual({ researcherSignup: 'closed' });
  });

  it('refuses researchers and still registers participants', async () => {
    const researcher = await registerUser(app, { accountType: 'researcher', researcherSignupCode: 'any-code-at-all' });
    expect(researcher.response.statusCode).toBe(403);
    expect(researcher.response.json().error).toEqual({
      code: 'FORBIDDEN',
      message: 'Researcher registration is disabled on this server',
    });
    const participant = await registerUser(app);
    expect(participant.response.statusCode).toBe(201);
  });
});
