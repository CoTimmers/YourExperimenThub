import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, createTestUser } from './helpers/integration.js';
import { registerUser } from './helpers/session.js';

// Generated participant handles draw 10 random bytes; the first draws of this
// file are forced to all-zero bytes (handle "participant_aaaaaaaaaa") so a
// collision with an existing account can be provoked deterministically.
const forcedCollisions = vi.hoisted(() => ({ remaining: 0 }));
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const randomBytes = ((size: number, ...rest: unknown[]) => {
    if (size === 10 && rest.length === 0 && forcedCollisions.remaining > 0) {
      forcedCollisions.remaining -= 1;
      return Buffer.alloc(10, 0);
    }
    return (actual.randomBytes as (...args: unknown[]) => Buffer)(size, ...rest);
  }) as typeof actual.randomBytes;
  return { ...actual, default: { ...actual, randomBytes }, randomBytes };
});

describe('participant handle collisions', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
    await createTestUser({ accountType: 'participant', handle: 'participant_aaaaaaaaaa' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('draws another handle when the generated one is taken', async () => {
    forcedCollisions.remaining = 2;
    const { response } = await registerUser(app, { accountType: 'participant' });
    expect(response.statusCode).toBe(201);
    expect(forcedCollisions.remaining).toBe(0);
    expect(response.json().user.handle).toMatch(/^participant_[a-z2-7]{10}$/);
    expect(response.json().user.handle).not.toBe('participant_aaaaaaaaaa');
  });

  it('gives up with the usual 409 after repeated collisions', async () => {
    forcedCollisions.remaining = 10;
    const { response } = await registerUser(app, { accountType: 'participant' });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toEqual({ code: 'CONFLICT', message: 'Email or handle already taken' });
    expect(forcedCollisions.remaining).toBe(5);
    forcedCollisions.remaining = 0;
  });

  it('reports a taken email as a conflict without retrying', async () => {
    const first = await registerUser(app, { accountType: 'participant' });
    expect(first.response.statusCode).toBe(201);
    const again = await registerUser(app, { accountType: 'participant', email: first.body.email });
    expect(again.response.statusCode).toBe(409);
  });
});
