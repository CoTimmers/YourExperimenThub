import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REDACTED, requestLogFields, scrubLogArguments, scrubLogString, scrubLogValue } from '../src/lib/logging.js';
import { createTestUser } from './helpers/integration.js';
import { createTestVideo } from './helpers/media.js';
import { buildTestAppWith, loginUser, registerUser, SESSION_HEADERS } from './helpers/session.js';

// The API's log policy (lib/logging.ts, OPERATIONS.md "Logs"): request lines
// carry method and path only, and no line — whatever a caller passes — holds
// a password, a token, an API key, a cookie, an Authorization header or an
// email address.
describe('log scrubbing', () => {
  it('masks email addresses, bearer tokens, JWTs, secret query parameters and invitation fragments in text', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhYmMifQ.c2lnbmF0dXJlLXZhbHVl';
    const text = [
      'delivery to Jane.Doe+lab@uni.example.org failed',
      `Authorization: Bearer ${jwt}`,
      `token ${jwt}`,
      'GET /media/videos/v1/stream?t=secret-media-token&x=1',
      'https://api.example/v3/videos?part=snippet&key=AIzaSyDsecret',
      'https://yeh.example/participant/invite?lang=fr#Zk3vYq9cJ1mN0pQr7sT2uV5wX8yA',
      'cookie: yeh_refresh=0123456789abcdef; Path=/api/v1/auth',
    ].join('\n');
    const scrubbed = scrubLogString(text);
    for (const secret of ['Jane.Doe', 'uni.example.org', jwt, 'secret-media-token', 'AIzaSyDsecret', 'Zk3vYq9cJ1mN0pQr7sT2uV5wX8yA', '0123456789abcdef']) {
      expect(scrubbed).not.toContain(secret);
    }
    expect(scrubbed).toContain('[email] failed');
    expect(scrubbed).toContain(`Bearer ${REDACTED}`);
    expect(scrubbed).toContain(`?t=${REDACTED}&x=1`);
    expect(scrubbed).toContain(`/participant/invite?lang=fr#${REDACTED}`);
    // Nothing else is touched.
    expect(scrubLogString('experiment exp-1 ranked 12 videos in 30 ms')).toBe('experiment exp-1 ranked 12 videos in 30 ms');
  });

  it('replaces secret keys at any depth, including inside errors, and keeps everything else', () => {
    const error = Object.assign(new Error('Resend rejected participant@example.test'), { code: 'E_MAIL', apiKey: 're_live_key' });
    const value = scrubLogValue({
      experimentId: 'exp-1',
      body: { password: 'hunter2', nested: { refreshToken: 'r1', Email: 'x@y.example', count: 3 } },
      headers: { authorization: 'Bearer abc', cookie: 'yeh_refresh=zzz', 'x-request-id': 'req-1' },
      list: [{ mediaToken: 'm1' }, 'mail me at a@b.example'],
      err: error,
    }) as Record<string, any>;
    expect(value.experimentId).toBe('exp-1');
    expect(value.body.password).toBe(REDACTED);
    expect(value.body.nested).toEqual({ refreshToken: REDACTED, Email: REDACTED, count: 3 });
    expect(value.headers).toEqual({ authorization: REDACTED, cookie: REDACTED, 'x-request-id': 'req-1' });
    expect(value.list).toEqual([{ mediaToken: REDACTED }, 'mail me at [email]']);
    expect(value.err).toMatchObject({ type: 'Error', message: 'Resend rejected [email]', code: 'E_MAIL', apiKey: REDACTED });
    expect(value.err.stack).not.toContain('participant@example.test');
    // The optional reCAPTCHA: neither the visitor's token nor the operator's secret.
    expect(scrubLogValue({ body: { captchaToken: 't1' }, RECAPTCHA_SECRET_KEY: 's1', secret: 's2' })).toEqual({
      body: { captchaToken: REDACTED },
      RECAPTCHA_SECRET_KEY: REDACTED,
      secret: REDACTED,
    });
    // A bare error becomes { err } with its scrubbed message.
    const [merged, message] = scrubLogArguments([new Error('no user a@b.example')]) as [Record<string, any>, string];
    expect(message).toBe('no user [email]');
    expect(merged.err.message).toBe('no user [email]');
  });

  it('logs requests by method and path only', () => {
    expect(requestLogFields({ method: 'GET', url: '/media/videos/abc/stream?t=secret-token' }))
      .toEqual({ method: 'GET', url: '/media/videos/abc/stream' });
    expect(Object.keys(requestLogFields({ method: 'POST', url: '/api/v1/auth/login' }))).toEqual(['method', 'url']);
  });
});

describe('API log lines', () => {
  let app: FastifyInstance;
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk, _encoding, done) {
      lines.push(...String(chunk).split('\n').filter(Boolean));
      done();
    },
  });

  beforeAll(async () => {
    app = await buildTestAppWith({ logStream: sink });
  });

  afterAll(async () => {
    await app.close();
  });

  it('carry no credential, cookie, token or email address from real requests and careless log calls', async () => {
    const password = 'correct-horse-battery-staple';
    const { body, response } = await registerUser(app, { password });
    expect(response.statusCode).toBe(201);
    const login = await loginUser(app, body.email, password);
    expect(login.response.statusCode).toBe(200);
    const accessToken = login.response.json().accessToken as string;
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { ...SESSION_HEADERS, cookie: `yeh_refresh=${login.refreshToken}` },
    });
    const owner = await createTestUser({ accountType: 'researcher' });
    const { id: videoId } = await createTestVideo({ ownerId: owner.id, visibility: 'private' });
    await app.inject({ method: 'GET', url: `/media/videos/${videoId}/stream?t=private-media-token-123`, headers: { authorization: `Bearer ${accessToken}` } });
    await app.inject({ method: 'GET', url: `/api/v1/videos/search?q=${encodeURIComponent(body.email)}` });
    // What a careless call site could pass.
    app.log.warn({ body: { email: body.email, password }, err: new Error(`invitation to ${body.email} failed`) }, `sending to ${body.email}`);

    const output = lines.join('\n');
    expect(output).toContain('"url":"/api/v1/auth/login"');
    expect(output).toContain(`"url":"/media/videos/${videoId}/stream"`);
    for (const secret of [password, body.email, accessToken, login.refreshToken!, 'private-media-token-123']) {
      expect(output, secret).not.toContain(secret);
    }
    // No client address either.
    expect(output).not.toMatch(/remoteAddress|"ip"|127\.0\.0\.1/);
    const careless = lines.map((line) => JSON.parse(line) as Record<string, any>).find((entry) => entry.msg === 'sending to [email]');
    expect(careless?.body).toEqual({ email: REDACTED, password: REDACTED });
    expect(careless?.err?.message).toBe('invitation to [email] failed');
  });
});
