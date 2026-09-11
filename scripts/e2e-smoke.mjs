#!/usr/bin/env node
// YourExperimenThub end-to-end smoke test — plain Node (>= 20), zero deps.
//
// Exercises the REAL stack over HTTP through the nginx ingress:
//   register -> login -> upload mp4 -> fetch video -> Range-stream (206)
//   -> comment -> like -> subscribe (from a 2nd user) -> search.
//
// Usage:
//   docker compose up -d --build          # or any running deployment
//   node scripts/e2e-smoke.mjs            # default BASE_URL http://localhost:8080
//   BASE_URL=https://example.com node scripts/e2e-smoke.mjs
//   node scripts/e2e-smoke.mjs http://localhost:8080
//
// Prints PASS/FAIL per step and exits non-zero on any failure.
// Note: nginx rate-limits /api/v1/auth/ globally (10 req/min/IP); this script
// makes 3 auth calls per run, so back-to-back runs within a minute can 429.

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE_URL = (process.argv[2] ?? process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/+$/, '');

// Fallback upload: a real 2.5 KB H.264 mp4 (64x64, 0.5 s, generated once with
// ffmpeg's testsrc) so the smoke test works even where ffmpeg is not installed
// locally. It passes the server's magic-byte sniffing ("ftyp" at offset 4) and
// is probe-able by the server-side ffmpeg.
const TINY_MP4_BASE64 =
  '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';

// ---------------------------------------------------------------------------

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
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

async function api(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (body instanceof FormData) {
    payload = body; // fetch sets the multipart boundary itself
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, { method, headers, body: payload });
  let json = null;
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) json = await res.json().catch(() => null);
  else await res.arrayBuffer(); // drain
  return { res, json };
}

function expectStatus(res, json, expected, what) {
  assert(
    res.status === expected,
    `${what}: expected HTTP ${expected}, got ${res.status}` +
      (json?.error ? ` (${json.error.code}: ${json.error.message})` : ''),
  );
}

async function registerUser(label) {
  const rand = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const user = {
    email: `smoke_${label}_${rand}@example.com`,
    password: 'password123!',
    handle: `smoke${label}${rand}`.toLowerCase(),
    displayName: `Smoke ${label} ${rand}`,
    accountType: 'researcher',
  };
  const { res, json } = await api('POST', '/api/v1/auth/register', { body: user });
  expectStatus(res, json, 201, 'register');
  assert(json?.accessToken && json?.user?.id, 'register: missing accessToken/user in response');
  return { ...user, id: json.user.id, token: json.accessToken };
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

  const alice = await step('register user 1 (uploader)', () => registerUser('a'));

  await step('login user 1', async () => {
    const { res, json } = await api('POST', '/api/v1/auth/login', {
      body: { email: alice.email, password: alice.password },
    });
    expectStatus(res, json, 200, 'login');
    assert(json?.accessToken, 'login: missing accessToken');
    alice.token = json.accessToken; // use the freshest token from here on
  });

  const mp4 = await makeTinyMp4();
  let video;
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

  await step('search finds the uploaded title', async () => {
    const { res, json } = await api('GET', `/api/v1/videos/search?q=${encodeURIComponent(uniq)}`);
    expectStatus(res, json, 200, 'search');
    assert(Array.isArray(json?.items), 'search: missing items array');
    assert(json.items.some((v) => v.id === video.id),
      `search: uploaded video ${video.id} not in ${json.items.length} result(s)`);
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
