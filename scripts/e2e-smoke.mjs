#!/usr/bin/env node
// YourExperimenThub end-to-end smoke test — plain Node (>= 20), zero deps.
//
// Exercises the REAL stack over HTTP through the nginx ingress:
//   capabilities -> registration-options -> register -> login -> a 31 MiB
//   study save through the ingress (not 413) -> upload mp4
//   -> fetch video -> Range-stream (206) -> comment -> like -> subscribe
//   (from a 2nd user) -> view counting ({ counted }) -> search -> refresh
//   (HttpOnly cookie + CSRF header) -> logout -> personal-data export and
//   account deletion of the 2nd user (password re-check, counters follow).
//   Account links: a researcher with an unconfirmed address is refused a
//   research action (403 EMAIL_NOT_VERIFIED) until a one-time confirmation
//   link is opened; forgot-password answers the same for any address; a
//   password reset link (checked first without being used, as the reset page
//   does when it opens) ends every session of the 2nd user. The links come
//   from the operator command in the API image (scripts/e2e-account-links.mjs:
//   run from the stack's directory, or set E2E_ACCOUNT_LINKS_CMD).
//   Administration: the operator command makes user 1 an administrator
//   (E2E_ADMIN_CMD), who suspends user 2 (signed out, 403 ACCOUNT_SUSPENDED at
//   sign-in) and lifts it; a non-administrator gets the 404 of an unknown route.
//
// Video uploads are off unless the server sets VIDEO_UPLOADS_ENABLED=true.
// On such a server the script checks that an upload is refused (403
// UPLOADS_DISABLED) and skips the media steps; EXPECT_VIDEO_UPLOADS=true (or
// false) makes the run fail when the server's switch is not the expected one
// (CI sets true, so the media journey is never skipped silently).
//
// Usage:
//   docker compose up -d --build          # or any running deployment
//   node scripts/e2e-smoke.mjs            # default BASE_URL http://localhost:8080
//   BASE_URL=https://example.com node scripts/e2e-smoke.mjs
//   node scripts/e2e-smoke.mjs http://localhost:8080
//   RESEARCHER_SIGNUP_CODE=...            # required when the server runs in
//                                         # "code" sign-up mode (compose default
//                                         # in production is "closed" unless a
//                                         # code or open sign-up is configured)
//
// Prints PASS/FAIL per step and exits non-zero on any failure.
// Note: nginx rate-limits /api/v1/auth/ globally (10 req/min/IP, burst 5); this
// script makes 9 auth calls per run, so authApi() waits out a 429 and retries
// instead of failing a legitimate run.
//
// Session contract exercised here (API-CONTRACT.md "Auth"): the refresh token
// is an HttpOnly cookie `yeh_refresh` scoped to Path=/api/v1/auth and never
// appears in JSON; /auth/refresh and /auth/logout require `X-YEH-Session: 1`.

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountLink, adminCommand, linkToken } from './e2e-account-links.mjs';

const BASE_URL = (process.argv[2] ?? process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/+$/, '');
const RESEARCHER_SIGNUP_CODE = process.env.RESEARCHER_SIGNUP_CODE ?? '';
const EXPECT_VIDEO_UPLOADS = (process.env.EXPECT_VIDEO_UPLOADS ?? '').trim().toLowerCase();
const REFRESH_COOKIE = 'yeh_refresh';
const SESSION_HEADERS = { 'x-yeh-session': '1' };

// Fallback upload: a real 2.5 KB H.264 mp4 (64x64, 0.5 s, generated once with
// ffmpeg's testsrc) so the smoke test works even where ffmpeg is not installed
// locally. It passes the server's magic-byte sniffing ("ftyp" at offset 4) and
// is probe-able by the server-side ffmpeg.
const TINY_MP4_BASE64 =
  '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';

// ---------------------------------------------------------------------------

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

let failures = 0;
async function step(name, fn) {
  try {
    const result = await fn();
    console.log(`${green('PASS')}  ${name}`);
    return result;
  } catch (err) {
    failures++;
    console.log(`${red('FAIL')}  ${name}`);
    console.log(dim(`      ${err?.message ?? err}`));
    throw new StopError();
  }
}
class StopError extends Error {}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function api(method, path, { token, body, cookie, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders ?? {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body instanceof FormData) {
    payload = body; // fetch sets the multipart boundary itself
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, { method, headers, body: payload, redirect: 'manual' });
  let json = null;
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) json = await res.json().catch(() => null);
  else await res.arrayBuffer(); // drain
  // Node's fetch never stores cookies; the session cookie is handled by hand.
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return { res, json, setCookies };
}

// /api/v1/auth/* is globally rate-limited at the ingress (10r/m/IP + burst).
// A 429 there is back-pressure, not a defect: wait it out (bounded) and retry.
async function authApi(method, path, options) {
  for (let attempt = 0; ; attempt++) {
    const result = await api(method, path, options);
    if (result.res.status !== 429 || attempt >= 12) return result;
    const retryAfter = Math.min(30, Number(result.res.headers.get('retry-after')) || 6);
    console.log(dim(`      429 on ${method} ${path}; waiting ${retryAfter}s for the auth rate limit`));
    await new Promise((r) => setTimeout(r, retryAfter * 1000));
  }
}

function expectStatus(res, json, expected, what) {
  assert(
    res.status === expected,
    `${what}: expected HTTP ${expected}, got ${res.status}` +
      (json?.error ? ` (${json.error.code}: ${json.error.message})` : ''),
  );
}

// Parse the refresh cookie out of Set-Cookie and check the contract attributes.
function sessionCookieFrom(setCookies, what) {
  const raw = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  assert(raw, `${what}: missing Set-Cookie ${REFRESH_COOKIE}`);
  const [pair, ...attrs] = raw.split(';').map((s) => s.trim());
  const value = pair.slice(REFRESH_COOKIE.length + 1);
  const lower = attrs.map((a) => a.toLowerCase());
  assert(value.length > 0, `${what}: refresh cookie has an empty value`);
  assert(lower.includes('httponly'), `${what}: refresh cookie must be HttpOnly (${attrs.join('; ')})`);
  assert(lower.includes('path=/api/v1/auth'), `${what}: refresh cookie must be scoped to Path=/api/v1/auth (${attrs.join('; ')})`);
  assert(lower.includes('samesite=strict'), `${what}: refresh cookie must be SameSite=Strict (${attrs.join('; ')})`);
  return { value, header: `${REFRESH_COOKIE}=${value}`, secure: lower.includes('secure') };
}

function assertNoRefreshTokenInBody(json, what) {
  assert(!(json && 'refreshToken' in json), `${what}: refreshToken must never appear in a JSON body`);
}

let termsVersionInForce = null;
/** The Terms of Use version in force (GET /capabilities → terms.version): registration accepts exactly it. */
async function currentTermsVersion() {
  if (termsVersionInForce) return termsVersionInForce;
  const { res, json } = await api('GET', '/api/v1/capabilities');
  const version = json?.terms?.version;
  if (res.status !== 200 || typeof version !== 'string' || !version) {
    throw new Error(`GET /capabilities: no Terms of Use version (${res.status} ${JSON.stringify(json)})`);
  }
  termsVersionInForce = version;
  return version;
}

async function registerUser(label, accountType = 'researcher') {
  const rand = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const user = {
    email: `smoke_${label}_${rand}@example.com`,
    password: 'password123!',
    handle: `smoke${label}${rand}`.toLowerCase(),
    displayName: `Smoke ${label} ${rand}`,
    accountType,
  };
  // The registration form's required boxes: the privacy notice, and the Terms of Use (the version in force).
  const body = { ...user, privacyNoticeAcknowledged: true, termsVersion: await currentTermsVersion() };
  if (accountType === 'researcher' && RESEARCHER_SIGNUP_CODE) body.researcherSignupCode = RESEARCHER_SIGNUP_CODE;
  const { res, json, setCookies } = await authApi('POST', '/api/v1/auth/register', { body });
  expectStatus(res, json, 201, 'register');
  assert(json?.accessToken && json?.user?.id, 'register: missing accessToken/user in response');
  assertNoRefreshTokenInBody(json, 'register');
  const cookie = sessionCookieFrom(setCookies, 'register');
  return { ...user, id: json.user.id, token: json.accessToken, cookie, emailVerified: json.user.emailVerified };
}

/** Opens the account's one-time email confirmation link (issued by the operator command). */
async function confirmEmail(user) {
  const url = await accountLink('verify-email', user.email);
  assert(url.pathname === '/verify-email' && /^[A-Za-z0-9_-]{43}$/.test(linkToken(url)), `unexpected confirmation link ${url.pathname}`);
  const { res, json } = await authApi('POST', '/api/v1/auth/email/verify', { body: { token: linkToken(url) } });
  expectStatus(res, json, 200, 'email confirmation');
  const reused = await authApi('POST', '/api/v1/auth/email/verify', { body: { token: linkToken(url) } });
  expectStatus(reused.res, reused.json, 400, 'the same confirmation link a second time');
  assert(reused.json?.error?.code === 'INVALID_TOKEN', `a used link: expected INVALID_TOKEN, got ${reused.json?.error?.code}`);
  const me = await api('GET', '/api/v1/auth/me', { token: user.token });
  expectStatus(me.res, me.json, 200, 'me after the confirmation');
  assert(me.json?.user?.emailVerified === true, 'me: emailVerified should be true after the confirmation');
}

// Prefer a locally ffmpeg-generated mp4; fall back to the embedded one.
async function makeTinyMp4() {
  const dir = await mkdtemp(join(tmpdir(), 'yeh-smoke-'));
  const out = join(dir, 'smoke.mp4');
  try {
    await new Promise((resolve, reject) => {
      execFile(
        'ffmpeg',
        ['-hide_banner', '-loglevel', 'error', '-nostdin',
         '-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x64:rate=10',
         '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', '-y', out],
        { timeout: 15000 },
        (err) => (err ? reject(err) : resolve()),
      );
    });
    const bytes = await readFile(out);
    return { bytes, source: 'ffmpeg', cleanup: () => rm(dir, { recursive: true, force: true }) };
  } catch {
    const bytes = Buffer.from(TINY_MP4_BASE64, 'base64');
    await writeFile(out, bytes).catch(() => {});
    return { bytes, source: 'embedded base64', cleanup: () => rm(dir, { recursive: true, force: true }) };
  }
}

// ---------------------------------------------------------------------------

async function main() {
  console.log(`Smoke test against ${BASE_URL}\n`);
  const uniq = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const title = `Smoke test video ${uniq}`;

  const capabilities = await step('GET /capabilities says whether this server accepts video uploads and sends account emails', async () => {
    const { res, json } = await api('GET', '/api/v1/capabilities');
    expectStatus(res, json, 200, 'capabilities');
    assert(typeof json?.videoUploads === 'boolean', `capabilities: videoUploads must be a boolean, got ${JSON.stringify(json)}`);
    for (const key of ['accountEmails', 'emailVerificationRequired']) {
      assert(typeof json?.[key] === 'boolean', `capabilities: ${key} must be a boolean, got ${JSON.stringify(json)}`);
    }
    const privacy = json?.privacy;
    assert(
      privacy && ['operatorName', 'contactEmail', 'policyUrl'].every((key) => typeof privacy[key] === 'string'),
      `capabilities: privacy must name the operator fields (strings), got ${JSON.stringify(privacy)}`,
    );
    const terms = json?.terms;
    assert(
      terms && typeof terms.version === 'string' && terms.version && ['governingLaw', 'jurisdiction'].every((key) => typeof terms[key] === 'string'),
      `capabilities: terms must give the version in force and the law and courts (strings), got ${JSON.stringify(terms)}`,
    );
    if (EXPECT_VIDEO_UPLOADS === 'true' || EXPECT_VIDEO_UPLOADS === 'false') {
      assert(
        String(json.videoUploads) === EXPECT_VIDEO_UPLOADS,
        `EXPECT_VIDEO_UPLOADS=${EXPECT_VIDEO_UPLOADS} but the server reports videoUploads=${json.videoUploads} (VIDEO_UPLOADS_ENABLED on the api service)`,
      );
    }
    return json;
  });
  const uploadsEnabled = capabilities.videoUploads;

  await step('GET /auth/registration-options reports the researcher sign-up mode', async () => {
    const { res, json } = await api('GET', '/api/v1/auth/registration-options');
    expectStatus(res, json, 200, 'registration-options');
    const mode = json?.researcherSignup;
    assert(['open', 'code', 'closed'].includes(mode), `unexpected researcherSignup mode ${JSON.stringify(mode)}`);
    if (RESEARCHER_SIGNUP_CODE) assert(mode === 'code', `RESEARCHER_SIGNUP_CODE is set but the server reports mode "${mode}"`);
    assert(
      mode !== 'closed',
      'researcher sign-up is closed on this server: set RESEARCHER_SIGNUP_CODE (server + this script) or ALLOW_OPEN_RESEARCHER_SIGNUP=true',
    );
    assert(
      mode !== 'code' || RESEARCHER_SIGNUP_CODE,
      'server requires a researcher access code: export RESEARCHER_SIGNUP_CODE for this script',
    );
  });

  const alice = await step('register user 1 (uploader) — session cookie set, no refreshToken in JSON', () => registerUser('a'));

  await step('login user 1', async () => {
    const { res, json, setCookies } = await authApi('POST', '/api/v1/auth/login', {
      body: { email: alice.email, password: alice.password },
    });
    expectStatus(res, json, 200, 'login');
    assert(json?.accessToken, 'login: missing accessToken');
    assertNoRefreshTokenInBody(json, 'login');
    alice.token = json.accessToken; // use the freshest token from here on
    alice.cookie = sessionCookieFrom(setCookies, 'login');
  });

  // Researchers confirm their address before research actions (unless the
  // operator set EMAIL_VERIFICATION_REQUIRED=false).
  if (capabilities.emailVerificationRequired) {
    await step('an unconfirmed researcher is refused a research action (403 EMAIL_NOT_VERIFIED)', async () => {
      assert(alice.emailVerified === false, 'register: a new account should not be confirmed yet');
      const { res, json } = await api('POST', '/api/v1/research/environments', { token: alice.token, body: {} });
      expectStatus(res, json, 403, 'environment build before the confirmation');
      assert(json?.error?.code === 'EMAIL_NOT_VERIFIED', `expected EMAIL_NOT_VERIFIED, got ${json?.error?.code}`);
    });
    await step('user 1 opens a one-time email confirmation link (single use)', () => confirmEmail(alice));
  } else {
    console.log(`${yellow('SKIP')}  email confirmation: this server does not require it (EMAIL_VERIFICATION_REQUIRED=false)`);
  }

  // The ingress must let a study save through up to the API's own 32 MiB
  // limit (a 25 000-row import is ~11-24 MB), far above nginx's 8 MB default
  // for other routes. A 31 MiB body that is not a valid save: the API itself
  // must answer (400 VALIDATION), never the proxy with 413.
  await step('a 31 MiB study save passes the ingress and reaches the API (400 VALIDATION, not 413)', async () => {
    const id = `smoke-size-${uniq}`;
    const padding = 'x'.repeat(31 * 1024 * 1024);
    const res = await fetch(`${BASE_URL}/api/v1/research/experiments/${id}/database`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'application/json' },
      body: `{"experiment":{"id":"${id}"},"padding":"${padding}"}`,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* an HTML error page of a proxy */ }
    assert(res.status !== 413, `the ingress refused a 31 MiB study save with 413 (client_max_body_size): ${text.slice(0, 120)}`);
    expectStatus(res, json, 400, 'oversized-but-allowed study save');
    assert(json?.error?.code === 'VALIDATION', `expected the API's VALIDATION error, got ${text.slice(0, 200)}`);
  });

  let video = null;
  if (!uploadsEnabled) {
    await step('an upload is refused with 403 UPLOADS_DISABLED before the body is read', async () => {
      const form = new FormData();
      form.append('title', title);
      form.append('file', new Blob([Buffer.from(TINY_MP4_BASE64, 'base64')], { type: 'video/mp4' }), 'smoke.mp4');
      const { res, json } = await api('POST', '/api/v1/videos', { token: alice.token, body: form });
      expectStatus(res, json, 403, 'upload on a server without uploads');
      assert(json?.error?.code === 'UPLOADS_DISABLED', `expected UPLOADS_DISABLED, got ${json?.error?.code}`);
    });
    console.log(`${yellow('SKIP')}  upload, stream, comment, like, view and search steps: this server has video uploads disabled (VIDEO_UPLOADS_ENABLED)`);
  } else {
    const mp4 = await makeTinyMp4();
    try {
      video = await step(`upload tiny mp4 (${mp4.source}, ${mp4.bytes.length} bytes)`, async () => {
        const form = new FormData();
        form.append('title', title);
        form.append('description', 'Uploaded by scripts/e2e-smoke.mjs');
        form.append('tags', 'smoke,e2e');
        form.append('visibility', 'public');
        form.append('file', new Blob([mp4.bytes], { type: 'video/mp4' }), 'smoke.mp4');
        const { res, json } = await api('POST', '/api/v1/videos', { token: alice.token, body: form });
        expectStatus(res, json, 201, 'upload');
        assert(json?.video?.id, 'upload: missing video.id');
        return json.video;
      });
    } finally {
      await mp4.cleanup().catch(() => {});
    }

    video = await step('poll GET /videos/:id until available', async () => {
      let lastStatus = 0;
      for (let attempt = 0; attempt < 15; attempt++) {
        const { res, json } = await api('GET', `/api/v1/videos/${video.id}`, { token: alice.token });
        lastStatus = res.status;
        if (res.status === 200 && json?.video?.streamUrl) return json.video;
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error(`video never became available (last status ${lastStatus})`);
    });

    await step('byte-range request on the stream returns 206', async () => {
      const streamUrl = video.streamUrl.startsWith('http') ? video.streamUrl : `${BASE_URL}${video.streamUrl}`;
      const res = await fetch(streamUrl, { headers: { range: 'bytes=0-99' } });
      await res.arrayBuffer();
      assert(res.status === 206, `expected 206 Partial Content, got ${res.status}`);
      assert(res.headers.get('content-range')?.startsWith('bytes 0-99/'),
        `bad Content-Range: ${res.headers.get('content-range')}`);
    });

    await step('post a comment', async () => {
      const { res, json } = await api('POST', `/api/v1/videos/${video.id}/comments`, {
        token: alice.token,
        body: { text: `Smoke comment ${uniq}` },
      });
      expectStatus(res, json, 201, 'comment');
      assert(json?.comment?.id, 'comment: missing comment.id');
    });

    await step('like the video', async () => {
      const { res, json } = await api('PUT', `/api/v1/videos/${video.id}/reaction`, {
        token: alice.token,
        body: { type: 'like' },
      });
      expectStatus(res, json, 200, 'reaction');
      assert(json?.myReaction === 'like', `expected myReaction "like", got ${json?.myReaction}`);
      assert(json?.likeCount >= 1, `expected likeCount >= 1, got ${json?.likeCount}`);
    });
  }

  await step('registration without the privacy notice box is refused (400)', async () => {
    const { res, json } = await authApi('POST', '/api/v1/auth/register', {
      body: { accountType: 'participant', email: `smoke_noprivacy_${uniq}@example.com`, password: 'password123!', termsVersion: await currentTermsVersion() },
    });
    expectStatus(res, json, 400, 'register without privacyNoticeAcknowledged');
    assert(/privacy/i.test(json?.error?.message ?? ''), `expected a privacy-notice message, got ${json?.error?.message}`);
  });

  await step('registration needs the Terms of Use in force (400 without, 409 TERMS_CHANGED for another version)', async () => {
    const body = { accountType: 'participant', email: `smoke_noterms_${uniq}@example.com`, password: 'password123!', privacyNoticeAcknowledged: true };
    const missing = await authApi('POST', '/api/v1/auth/register', { body });
    expectStatus(missing.res, missing.json, 400, 'register without termsVersion');
    assert(/Terms of Use/.test(missing.json?.error?.message ?? ''), `expected a Terms of Use message, got ${missing.json?.error?.message}`);
    const stale = await authApi('POST', '/api/v1/auth/register', { body: { ...body, termsVersion: '2000-01-01' } });
    expectStatus(stale.res, stale.json, 409, 'register with another termsVersion');
    assert(stale.json?.error?.code === 'TERMS_CHANGED', `expected TERMS_CHANGED, got ${stale.json?.error?.code}`);
  });

  await step('the account records the accepted Terms of Use; accepting them again is idempotent', async () => {
    const version = await currentTermsVersion();
    const me = await api('GET', '/api/v1/auth/me', { token: alice.token });
    expectStatus(me.res, me.json, 200, 'me');
    assert(me.json?.user?.termsVersion === version && me.json.user.termsAcceptedAt, `user: expected termsVersion ${version}, got ${JSON.stringify(me.json?.user)}`);
    const again = await api('POST', '/api/v1/account/terms', { token: alice.token, body: { version } });
    expectStatus(again.res, again.json, 200, 'accept terms');
    assert(again.json?.user?.termsAcceptedAt === me.json.user.termsAcceptedAt, 'accepting again must keep the first acceptance time');
  });

  const bob = await step('register user 2 (subscriber)', () => registerUser('b'));

  await step("subscribe user 2 to user 1's channel", async () => {
    const { res, json } = await api('PUT', `/api/v1/subscriptions/${alice.handle}`, {
      token: bob.token,
      body: { subscribed: true },
    });
    expectStatus(res, json, 200, 'subscribe');
    assert(json?.subscribed === true, 'expected subscribed: true');
    assert(json?.subscriberCount >= 1, `expected subscriberCount >= 1, got ${json?.subscriberCount}`);
  });

  if (video) await step('view counting answers { counted } (true once per viewer and 6 h window)', async () => {
    const first = await api('POST', `/api/v1/videos/${video.id}/view`, { token: bob.token });
    expectStatus(first.res, first.json, 200, 'first view');
    assert(first.json?.counted === true, `first view: expected counted true, got ${JSON.stringify(first.json)}`);
    const repeat = await api('POST', `/api/v1/videos/${video.id}/view`, { token: bob.token });
    expectStatus(repeat.res, repeat.json, 200, 'repeated view');
    assert(repeat.json?.counted === false, `repeated view: expected counted false, got ${JSON.stringify(repeat.json)}`);
  });

  if (video) await step('search finds the uploaded title', async () => {
    const { res, json } = await api('GET', `/api/v1/videos/search?q=${encodeURIComponent(uniq)}`);
    expectStatus(res, json, 200, 'search');
    assert(Array.isArray(json?.items), 'search: missing items array');
    assert(json.items.some((v) => v.id === video.id),
      `search: uploaded video ${video.id} not in ${json.items.length} result(s)`);
  });

  await step('search refuses terms without a word of 3 letters or digits (400 SEARCH_TERMS_TOO_SHORT)', async () => {
    for (const terms of ['ab', 'a b', 'a-b']) {
      const { res, json } = await api('GET', `/api/v1/videos/search?q=${encodeURIComponent(terms)}`);
      expectStatus(res, json, 400, `search "${terms}"`);
      assert(json?.error?.code === 'SEARCH_TERMS_TOO_SHORT', `search "${terms}": expected SEARCH_TERMS_TOO_SHORT, got ${json?.error?.code}`);
    }
  });

  // --- Session lifecycle (contract C1) -------------------------------------
  await step('refresh without X-YEH-Session header is refused (403, CSRF guard)', async () => {
    const { res, json } = await authApi('POST', '/api/v1/auth/refresh', { cookie: alice.cookie.header });
    expectStatus(res, json, 403, 'refresh without CSRF header');
    assert(json?.error?.code === 'FORBIDDEN', `expected FORBIDDEN, got ${json?.error?.code}`);
  });

  await step('refresh rotates the HttpOnly cookie and returns a fresh access token', async () => {
    const { res, json, setCookies } = await authApi('POST', '/api/v1/auth/refresh', {
      cookie: alice.cookie.header,
      headers: SESSION_HEADERS,
    });
    expectStatus(res, json, 200, 'refresh');
    assert(json?.accessToken, 'refresh: missing accessToken');
    assert(json?.user?.id === alice.id, 'refresh: user in response is not the session owner');
    assertNoRefreshTokenInBody(json, 'refresh');
    const rotated = sessionCookieFrom(setCookies, 'refresh');
    assert(rotated.value !== alice.cookie.value, 'refresh must rotate the cookie value');
    alice.cookie = rotated;
    alice.token = json.accessToken;
    const me = await api('GET', '/api/v1/auth/me', { token: alice.token });
    expectStatus(me.res, me.json, 200, 'me with refreshed access token');
  });

  await step('logout clears the cookie (204) and the logged-out session cannot refresh (401)', async () => {
    const { res, json, setCookies } = await authApi('POST', '/api/v1/auth/logout', {
      cookie: alice.cookie.header,
      headers: SESSION_HEADERS,
    });
    expectStatus(res, json, 204, 'logout');
    const cleared = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
    assert(cleared && /max-age=0|expires=/i.test(cleared), `logout must clear the refresh cookie (got ${cleared ?? 'no Set-Cookie'})`);
    const again = await authApi('POST', '/api/v1/auth/refresh', {
      cookie: alice.cookie.header,
      headers: SESSION_HEADERS,
    });
    expectStatus(again.res, again.json, 401, 'refresh after logout');
  });

  // --- Account links (API-CONTRACT.md "Auth") --------------------------------
  await step('forgot-password answers the same for an unknown and an existing address', async () => {
    const unknown = await authApi('POST', '/api/v1/auth/password/forgot', { body: { email: `smoke_nobody_${uniq}@example.com` } });
    const known = await authApi('POST', '/api/v1/auth/password/forgot', { body: { email: bob.email } });
    const expected = capabilities.accountEmails ? 202 : 503;
    expectStatus(unknown.res, unknown.json, expected, 'forgot-password for an unknown address');
    expectStatus(known.res, known.json, expected, 'forgot-password for an existing address');
    assert(JSON.stringify(unknown.json) === JSON.stringify(known.json),
      `forgot-password: different answers (${JSON.stringify(unknown.json)} / ${JSON.stringify(known.json)})`);
    if (!capabilities.accountEmails) {
      assert(known.json?.error?.code === 'EMAIL_DELIVERY_UNAVAILABLE', `expected EMAIL_DELIVERY_UNAVAILABLE, got ${known.json?.error?.code}`);
    }
  });

  await step('a password reset link sets a new password and ends every session of user 2', async () => {
    const url = await accountLink('reset-password', bob.email);
    assert(url.pathname === '/reset-password', `unexpected reset link ${url.pathname}`);
    const newPassword = 'reset-password-456!';
    const check = () => authApi('POST', '/api/v1/auth/account-links/check', { body: { token: linkToken(url), purpose: 'password_reset' } });
    const usable = await check();
    expectStatus(usable.res, usable.json, 200, 'checking an unused reset link');
    assert(usable.json?.valid === true && !Number.isNaN(Date.parse(usable.json?.expiresAt)),
      `the link check should answer { valid: true, expiresAt }, got ${JSON.stringify(usable.json)}`);
    const weak = await authApi('POST', '/api/v1/auth/password/reset', { body: { token: linkToken(url), password: 'short' } });
    expectStatus(weak.res, weak.json, 400, 'a reset with a too-short password');
    const done = await authApi('POST', '/api/v1/auth/password/reset', { body: { token: linkToken(url), password: newPassword } });
    expectStatus(done.res, done.json, 204, 'password reset');
    const again = await authApi('POST', '/api/v1/auth/password/reset', { body: { token: linkToken(url), password: newPassword } });
    expectStatus(again.res, again.json, 400, 'the same reset link a second time');
    const used = await check();
    expectStatus(used.res, used.json, 400, 'checking a used reset link');
    assert(used.json?.error?.code === 'INVALID_TOKEN', `expected INVALID_TOKEN, got ${used.json?.error?.code}`);
    const me = await api('GET', '/api/v1/auth/me', { token: bob.token });
    expectStatus(me.res, me.json, 401, 'the access token from before the reset');
    const refresh = await authApi('POST', '/api/v1/auth/refresh', { cookie: bob.cookie.header, headers: SESSION_HEADERS });
    expectStatus(refresh.res, refresh.json, 401, 'the session cookie from before the reset');
    const old = await authApi('POST', '/api/v1/auth/login', { body: { email: bob.email, password: bob.password } });
    expectStatus(old.res, old.json, 401, 'login with the old password');
    const login = await authApi('POST', '/api/v1/auth/login', { body: { email: bob.email, password: newPassword } });
    expectStatus(login.res, login.json, 200, 'login with the new password');
    assert(login.json?.user?.emailVerified === true, 'a reset link proves the address: emailVerified should be true');
    bob.password = newPassword;
    bob.token = login.json.accessToken;
    bob.cookie = sessionCookieFrom(login.setCookies, 'login after the reset');
  });

  // --- Administration (API-CONTRACT.md "Administration") ------------------
  await step('administration: only an administrator (granted by the operator command) reaches it; a suspension signs user 2 out', async () => {
    const hidden = await api('GET', `/api/v1/admin/users?q=${encodeURIComponent(bob.handle)}`, { token: alice.token });
    expectStatus(hidden.res, hidden.json, 404, 'administration for a non-administrator');
    await adminCommand('grant', alice.email);
    try {
      const listed = await api('GET', `/api/v1/admin/users?q=${encodeURIComponent(bob.email)}`, { token: alice.token });
      expectStatus(listed.res, listed.json, 200, 'administration: list accounts');
      const target = listed.json?.items?.find((item) => item.email === bob.email);
      assert(target, 'administration: user 2 is not listed');
      const forBob = await api('GET', '/api/v1/admin/users', { token: bob.token });
      expectStatus(forBob.res, forBob.json, 404, 'administration for user 2');
      const suspended = await api('POST', `/api/v1/admin/users/${target.id}/suspend`, { token: alice.token });
      expectStatus(suspended.res, suspended.json, 200, 'suspend user 2');
      const me = await api('GET', '/api/v1/auth/me', { token: bob.token });
      expectStatus(me.res, me.json, 401, 'the suspended account\'s access token');
      const refused = await authApi('POST', '/api/v1/auth/login', { body: { email: bob.email, password: bob.password } });
      expectStatus(refused.res, refused.json, 403, 'login of a suspended account');
      assert(refused.json?.error?.code === 'ACCOUNT_SUSPENDED', `expected ACCOUNT_SUSPENDED, got ${refused.json?.error?.code}`);
      const lifted = await api('POST', `/api/v1/admin/users/${target.id}/unsuspend`, { token: alice.token });
      expectStatus(lifted.res, lifted.json, 200, 'unsuspend user 2');
      const login = await authApi('POST', '/api/v1/auth/login', { body: { email: bob.email, password: bob.password } });
      expectStatus(login.res, login.json, 200, 'login after the suspension was lifted');
      bob.token = login.json.accessToken;
      bob.cookie = sessionCookieFrom(login.setCookies, 'login after the suspension');
    } finally {
      await adminCommand('revoke', alice.email);
    }
  });

  // --- Personal data (API-CONTRACT.md "Account") ---------------------------
  await step('user 2 downloads their personal data (JSON attachment, no secrets)', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/account/export`, { headers: { authorization: `Bearer ${bob.token}` } });
    const text = await res.text();
    assert(res.status === 200, `export: expected 200, got ${res.status} ${text.slice(0, 200)}`);
    assert(/^attachment; filename="personal-data-\d{4}-\d{2}-\d{2}\.json"$/.test(res.headers.get('content-disposition') ?? ''),
      `export: unexpected content-disposition ${res.headers.get('content-disposition')}`);
    const data = JSON.parse(text);
    assert(data.format === 'yourexperimenthub-personal-data' && data.account?.email === bob.email, 'export: wrong document or account');
    assert(data.subscriptions?.some((item) => item.channelHandle === alice.handle), 'export: the subscription to user 1 is missing');
    assert(!/passwordHash|tokenHash|\$2[aby]\$/.test(text), 'export: a password or token hash leaked');
  });

  await step('user 2 deletes their account: wrong password 403, then 204; the subscriber count follows', async () => {
    const wrong = await api('DELETE', '/api/v1/account', { token: bob.token, body: { password: 'not-my-password' } });
    expectStatus(wrong.res, wrong.json, 403, 'delete with a wrong password');
    assert(wrong.json?.error?.code === 'INVALID_PASSWORD', `expected INVALID_PASSWORD, got ${wrong.json?.error?.code}`);
    const before = await api('GET', `/api/v1/channels/${alice.handle}`);
    const deleted = await api('DELETE', '/api/v1/account', { token: bob.token, body: { password: bob.password } });
    expectStatus(deleted.res, deleted.json, 204, 'delete account');
    const after = await api('GET', `/api/v1/channels/${alice.handle}`);
    assert(after.json?.channel?.subscriberCount === before.json?.channel?.subscriberCount - 1,
      `subscriberCount: expected ${before.json?.channel?.subscriberCount - 1}, got ${after.json?.channel?.subscriberCount}`);
    const me = await api('GET', '/api/v1/auth/me', { token: bob.token });
    expectStatus(me.res, me.json, 401, 'the deleted account\'s access token');
    const login = await authApi('POST', '/api/v1/auth/login', { body: { email: bob.email, password: bob.password } });
    expectStatus(login.res, login.json, 401, 'login of the deleted account');
  });
}

try {
  await main();
} catch (err) {
  if (!(err instanceof StopError)) {
    failures++;
    console.log(`${red('FAIL')}  unexpected error`);
    console.log(dim(`      ${err?.stack ?? err}`));
  }
}

console.log(failures === 0 ? `\n${green('ALL STEPS PASSED')}` : `\n${red(`${failures} STEP(S) FAILED`)}`);
process.exit(failures === 0 ? 0 : 1);
