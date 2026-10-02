import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestUser } from './helpers/integration.js';
import { buildTestAppWith } from './helpers/session.js';

// Every injected request comes from the same client address, so any budget
// that separates users here is keyed by user, not by IP.
describe('rate limiting', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestAppWith({ rateLimit: true });
  });

  afterAll(async () => {
    await app.close();
  });

  it('gives two users behind one IP separate mutation budgets (60/min/user)', async () => {
    const alice = await createTestUser();
    const bob = await createTestUser();
    const clear = (headers: Record<string, string>) =>
      app.inject({ method: 'DELETE', url: '/api/v1/history', headers });

    for (let i = 0; i < 60; i += 1) {
      expect((await clear(alice.headers)).statusCode, `request ${i + 1}`).toBe(204);
    }
    const limited = await clear(alice.headers);
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    expect(limited.headers['retry-after']).toBeDefined();

    const other = await clear(bob.headers);
    expect(other.statusCode).toBe(204);
    expect(other.headers['x-ratelimit-limit']).toBe('60');
    expect(other.headers['x-ratelimit-remaining']).toBe('59');
  });

  it('keys anonymous traffic by IP and keeps media out of the API budget', async () => {
    const api = await app.inject({ method: 'GET', url: '/api/v1/videos' });
    expect(api.statusCode).toBe(200);
    expect(api.headers['x-ratelimit-limit']).toBe('300');

    const media = await app.inject({ method: 'GET', url: '/media/videos/nope/thumb' });
    expect(media.statusCode).toBe(404);
    expect(media.headers['x-ratelimit-limit']).toBe('1200');

    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'a@b.co', password: 'x' } });
    expect(login.headers['x-ratelimit-limit']).toBe('10');
  });

  it('keys IPv6 clients by their /64 and takes X-Forwarded-For only from the trusted proxy', async () => {
    const { clientAddressKey } = await import('../src/lib/rate-limits.js');
    expect(clientAddressKey('203.0.113.7')).toBe('203.0.113.7');
    expect(clientAddressKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(clientAddressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(clientAddressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(clientAddressKey('2001:db8:0:42:abcd::1')).toBe('2001:db8:0:42::/64');
    expect(clientAddressKey('2001::1:2:3:4:5')).toBe('2001:0:0:1::/64');

    const remaining = async (remoteAddress: string, headers: Record<string, string> = {}) =>
      Number((await app.inject({ method: 'GET', url: '/api/v1/videos', remoteAddress, headers })).headers['x-ratelimit-remaining']);
    // Two addresses of one /64 share a budget; another /64 has its own.
    const first = await remaining('2001:db8:77:1::10');
    expect(await remaining('2001:db8:77:1:ffff::20')).toBe(first - 1);
    expect(await remaining('2001:db8:77:2::10')).toBe(299);
    // A client cannot pick its identity with X-Forwarded-For (not a trusted proxy)…
    expect(await remaining('2001:db8:77:1::30', { 'x-forwarded-for': '198.51.100.1' })).toBe(first - 2);
    // …the trusted proxy (TRUST_PROXY, loopback here) can.
    expect(await remaining('127.0.0.1', { 'x-forwarded-for': '198.51.100.9' })).toBe(299);
    expect(await remaining('127.0.0.1', { 'x-forwarded-for': '198.51.100.9' })).toBe(298);
  });

  it('does not let an authenticated user spend the anonymous IP budget', async () => {
    const before = Number((await app.inject({ method: 'GET', url: '/api/v1/videos' })).headers['x-ratelimit-remaining']);
    const user = await createTestUser();
    await app.inject({ method: 'GET', url: '/api/v1/videos', headers: user.headers });
    const after = Number((await app.inject({ method: 'GET', url: '/api/v1/videos' })).headers['x-ratelimit-remaining']);
    // Only the anonymous probe itself was charged to the IP.
    expect(after).toBe(before - 1);
  });
});
