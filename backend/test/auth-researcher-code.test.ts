import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp } from './helpers/integration.js';
import { registerUser } from './helpers/session.js';

// The code is read once at config load, which happens when the app is built.
const SIGNUP_CODE = 'correct-horse-battery-staple';
process.env.RESEARCHER_SIGNUP_CODE = SIGNUP_CODE;

describe('researcher signup in `code` mode', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('advertises the mode', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/registration-options' });
    expect(response.json()).toEqual({ researcherSignup: 'code' });
  });

  it('rejects researchers without or with a wrong code', async () => {
    const missing = await registerUser(app, { accountType: 'researcher' });
    expect(missing.response.statusCode).toBe(403);
    expect(missing.response.json().error).toEqual({
      code: 'FORBIDDEN',
      message: 'A valid researcher access code is required',
    });
    const wrong = await registerUser(app, { accountType: 'researcher', researcherSignupCode: 'correct-horse-battery-stapl' });
    expect(wrong.response.statusCode).toBe(403);
    const tooLong = await registerUser(app, { accountType: 'researcher', researcherSignupCode: 'x'.repeat(201) });
    expect(tooLong.response.statusCode).toBe(400);
  });

  it('accepts researchers with the code and participants without one', async () => {
    const researcher = await registerUser(app, { accountType: 'researcher', researcherSignupCode: SIGNUP_CODE });
    expect(researcher.response.statusCode).toBe(201);
    expect(researcher.response.json().user.accountType).toBe('researcher');
    const participant = await registerUser(app, { accountType: 'participant' });
    expect(participant.response.statusCode).toBe(201);
    expect(participant.response.json().user.accountType).toBe('participant');
  });
});
