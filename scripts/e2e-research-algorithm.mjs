#!/usr/bin/env node
// End-to-end proof that a researcher-defined Python algorithm actually runs.
//
// Drives the REAL backend + Python recommender over HTTP:
//   register researcher -> save experiment with a custom numpy algorithm
//   (save-time validation round-trips the source through the recommender)
//   -> register participant -> algorithm assignment -> ranked recommendations.
// The custom algorithm scores candidates from context["interactions"] with
// numpy, so the asserted order proves researcher code executed in the sandbox
// (no fallback, no fail-safe warnings) — not a built-in or dataset order.
// It then checks the participant contract around it: server-chosen candidates,
// the slateId that joins ranking events and impressions, the owner preview
// that records nothing, the completion rule (a video counts once its required
// rating is recorded, not when it was merely watched), server-side progress,
// the once-only questionnaire, the owner ranking summary against the raw
// ranking-event rows, and that a save never changes the study status (PATCH
// does).
//
// Usage:
//   node scripts/e2e-research-algorithm.mjs            # BASE_URL http://localhost:3001
//   BASE_URL=http://localhost:8080 node scripts/e2e-research-algorithm.mjs
//   RESEARCHER_SIGNUP_CODE=...   # sent with the researcher registration when
//                                # the server runs in "code" sign-up mode
//   E2E_ACCOUNT_LINKS_CMD=...    # how the researcher's email confirmation link
//                                # is issued (scripts/e2e-account-links.mjs;
//                                # default: docker compose exec … in this directory)
//
// Session contract: refresh tokens are HttpOnly cookies and never appear in
// JSON; this script only needs the Bearer access tokens it receives.

import { accountLink, linkToken } from './e2e-account-links.mjs';

const BASE_URL = (process.argv[2] ?? process.env.BASE_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
const RESEARCHER_SIGNUP_CODE = process.env.RESEARCHER_SIGNUP_CODE ?? '';

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

let failures = 0;
class StopError extends Error {}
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

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function api(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, { method, headers, body: payload });
  let json = null;
  if ((res.headers.get('content-type') ?? '').includes('application/json')) {
    json = await res.json().catch(() => null);
  } else {
    await res.arrayBuffer();
  }
  return { res, json };
}

function expectStatus(res, json, expected, what) {
  assert(
    res.status === expected,
    `${what}: expected HTTP ${expected}, got ${res.status}` +
      (json?.error ? ` (${json.error.code}: ${json.error.message})` : ''),
  );
}

// /api/v1/auth/* is globally rate-limited at the nginx ingress (10r/m/IP +
// burst); a 429 is back-pressure, so wait it out (bounded) and retry.
async function authApi(method, path, options) {
  for (let attempt = 0; ; attempt++) {
    const result = await api(method, path, options);
    if (result.res.status !== 429 || attempt >= 12) return result;
    const retryAfter = Math.min(30, Number(result.res.headers.get('retry-after')) || 6);
    console.log(dim(`      429 on ${method} ${path}; waiting ${retryAfter}s for the auth rate limit`));
    await new Promise((r) => setTimeout(r, retryAfter * 1000));
  }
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

async function registerUser(label, accountType) {
  const uniq = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const user = {
    email: `e2e-${label}-${uniq}@example.com`,
    password: 'e2e-password-123',
    accountType,
    // Participants register with credentials only; the server names them.
    ...(accountType === 'researcher' ? { handle: `e2e${label}${uniq}`.slice(0, 30), displayName: `E2E ${label}` } : {}),
  };
  // The registration form's required boxes: the privacy notice, and the Terms of Use (the version in force).
  const body = { ...user, privacyNoticeAcknowledged: true, termsVersion: await currentTermsVersion() };
  if (accountType === 'researcher' && RESEARCHER_SIGNUP_CODE) body.researcherSignupCode = RESEARCHER_SIGNUP_CODE;
  const { res, json } = await authApi('POST', '/api/v1/auth/register', { body });
  if (res.status === 403 && accountType === 'researcher') {
    throw new Error(
      `register: ${json?.error?.message ?? 'forbidden'} — set RESEARCHER_SIGNUP_CODE (server + this script) or ALLOW_OPEN_RESEARCHER_SIGNUP=true`,
    );
  }
  expectStatus(res, json, 201, 'register');
  assert(json?.accessToken, 'register: missing accessToken');
  assert(!('refreshToken' in json), 'register: refreshToken must never appear in a JSON body');
  return { ...user, token: json.accessToken, id: json.user.id, emailVerified: json.user.emailVerified };
}

/**
 * A researcher confirms their email address before research actions (unless
 * the server does not require it): the one-time link comes from the operator
 * command in the API image (scripts/e2e-account-links.mjs).
 */
async function confirmResearcherEmail(user) {
  const capabilities = await api('GET', '/api/v1/capabilities');
  expectStatus(capabilities.res, capabilities.json, 200, 'capabilities');
  if (capabilities.json?.emailVerificationRequired === false) return 'not required';
  const url = await accountLink('verify-email', user.email);
  const { res, json } = await authApi('POST', '/api/v1/auth/email/verify', { body: { token: linkToken(url) } });
  expectStatus(res, json, 200, 'email confirmation');
  return 'confirmed';
}

// ---------------------------------------------------------------------------
// The researcher-defined algorithm under test. Collaborative preference: sum
// the interaction weights of each candidate's own rows (numpy), minus a small
// popularity penalty — an ordering no built-in algorithm produces.
const ALGORITHM_NAME = 'numpy-cf-e2e';
const CONSENT_TEXT = 'E2E study information: your ratings are used to test a recommender. Taking part is voluntary.';
const ALGORITHM_SOURCE = `import numpy as np

def score_candidate(candidate, context):
    rows = context["interactions"]
    weights = np.array([row["weight"] for row in rows] or [0.0])
    matches = np.array(
        [1.0 if row["video_id"] == candidate["video_id"] else 0.0 for row in rows] or [0.0]
    )
    collaborative = float(np.dot(weights, matches))
    penalty = float(np.log1p(candidate["view_count"]))
    return 10.0 * collaborative - penalty
`;

// Mirror of research_pipeline._interaction_weight for liked-only rows.
const LIKE_WEIGHT = 4.0;

const now = new Date().toISOString();
const EXPERIMENT_ID = `e2e-exp-${Date.now().toString(36)}`;
const CODE = `E2E${Date.now().toString(36)}`.toUpperCase();

const VIDEOS = [
  { videoId: 'video-a', views: 50_000, likes: [] },
  { videoId: 'video-b', views: 900, likes: ['rater-1', 'rater-2'] }, // 2 likes -> collaborative winner
  { videoId: 'video-c', views: 20_000, likes: ['rater-3'] }, // 1 like
];

function expectedOrder() {
  const scored = VIDEOS.map((v) => ({
    videoId: v.videoId,
    score: 10.0 * v.likes.length * LIKE_WEIGHT - Math.log1p(v.views),
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

// Save row shapes (API-CONTRACT.md "Saving a study"): no experimentId, and no source on imported interactions.
function videoRow(v, index) {
  return {
    videoId: v.videoId,
    source: 'imported',
    sourceId: v.videoId,
    title: `Video ${v.videoId}`,
    url: `https://example.com/${v.videoId}`,
    thumbnailUrl: '',
    datasetName: 'e2e-dataset',
    position: index,
    playable: true,
    viewCount: String(v.views),
    likeCount: '0',
    commentCount: '0',
    tags: 'e2e',
    publishedAt: now,
  };
}

function likeRow(v, rater, index) {
  return {
    interactionId: `imported-${v.videoId}-${index}`,
    userId: rater,
    videoId: v.videoId,
    eventType: 'feedback',
    rating: '',
    liked: 'true',
    watchTimeMs: '',
    algorithmId: '',
    rank: '',
    recommendationSetId: '',
    recommendedVideoIds: '',
    recommendationLatencyMs: '',
    textFeedback: '',
    createdAt: now,
    metadata: '',
  };
}

function experimentDraft() {
  return {
    id: EXPERIMENT_ID,
    code: CODE,
    name: 'E2E researcher algorithm',
    status: 'published',
    experimentPurpose: 'recommender',
    datasetMode: 'interactions',
    datasetName: 'e2e-dataset',
    videoFormat: 'long',
    participantMode: 'openCode',
    algorithms: [],
    customAlgorithmName: ALGORITHM_NAME,
    customAlgorithmCode: ALGORITHM_SOURCE,
    interactionDepth: VIDEOS.length,
    // Every video requires a rating (API-CONTRACT.md "Completion").
    feedbackTypes: ['rating'],
    endFormEnabled: true,
    questions: [{ id: 'q1', text: 'The recommendations matched my interests.', type: 'agreement' }],
    // Informed consent: participants agree to this text before they join.
    consentText: CONSENT_TEXT,
    syncVersion: 0,
  };
}

function syncBody() {
  return {
    experiment: experimentDraft(),
    // The researcher imports only: arm and questionnaire rows are derived by the server.
    database: {
      videos: VIDEOS.map(videoRow),
      users: [],
      interactions: VIDEOS.flatMap((v) => v.likes.map((rater, index) => likeRow(v, rater, index))),
    },
  };
}

async function main() {
  console.log(dim(`BASE_URL = ${BASE_URL}`));

  const researcher = await step('register researcher', () => registerUser('res', 'researcher'));
  await step('the researcher confirms their email address (one-time link)', () => confirmResearcherEmail(researcher));

  await step('validate custom numpy source via backend validate endpoint', async () => {
    const { res, json } = await api('POST', '/api/v1/research/python-filters/validate', {
      token: researcher.token,
      body: { stage: 'algorithm', source: ALGORITHM_SOURCE },
    });
    expectStatus(res, json, 200, 'validate');
    assert(json?.valid === true, `validate: expected valid:true, got ${JSON.stringify(json)}`);
  });

  let syncVersion = await step('save experiment with custom numpy algorithm (recommender round-trip)', async () => {
    const { res, json } = await api('PUT', `/api/v1/research/experiments/${EXPERIMENT_ID}/database`, {
      token: researcher.token,
      body: syncBody(),
    });
    expectStatus(res, json, 200, 'save experiment');
    // Contract C2: the server answers with the new optimistic-lock version and
    // the stored status (a new study starts with the status it was created with).
    assert(Number.isInteger(json?.syncVersion) && json.syncVersion >= 1,
      `save experiment: expected { syncVersion >= 1 }, got ${JSON.stringify(json)}`);
    assert(json?.status === 'published', `save experiment: expected status published, got ${JSON.stringify(json)}`);
    return json.syncVersion;
  });

  // Participants never need a confirmed address to take part (this one never confirms it).
  const participant = await step('register participant (email address not confirmed)', async () => {
    const registered = await registerUser('part', 'participant');
    assert(registered.emailVerified === false, 'register: a new participant account should not be confirmed');
    return registered;
  });

  const consentTextHash = await step('the study payload carries the consent text; a join without the agreement is 409 CONSENT_REQUIRED', async () => {
    const payload = await api('GET', `/api/v1/research/experiments/code/${CODE}`, { token: participant.token });
    expectStatus(payload.res, payload.json, 200, 'participant payload');
    const experiment = payload.json?.experiment;
    assert(experiment?.consentText === CONSENT_TEXT, 'payload: consent text missing');
    assert(/^[0-9a-f]{64}$/.test(experiment?.consentTextHash ?? ''), `payload: bad consentTextHash ${experiment?.consentTextHash}`);
    const refused = await api('POST', `/api/v1/research/experiments/${EXPERIMENT_ID}/assignment`, {
      token: participant.token,
      body: { externalId: 'PROLIFIC-E2E-1' },
    });
    expectStatus(refused.res, refused.json, 409, 'assignment without consent');
    assert(refused.json?.error?.code === 'CONSENT_REQUIRED', `expected CONSENT_REQUIRED, got ${refused.json?.error?.code}`);
    return experiment.consentTextHash;
  });

  const assignment = await step('participant algorithm assignment (with the consent agreement)', async () => {
    const { res, json } = await api('POST', `/api/v1/research/experiments/${EXPERIMENT_ID}/assignment`, {
      token: participant.token,
      // The participant id is assigned by the server; the recruitment id is metadata.
      body: { externalId: 'PROLIFIC-E2E-1', consentTextHash },
    });
    expectStatus(res, json, 200, 'assignment');
    const algorithmId = json?.algorithmId;
    assert(algorithmId === ALGORITHM_NAME, `assignment: expected arm ${ALGORITHM_NAME}, got ${algorithmId}`);
    assert(typeof json?.participantId === 'string' && json.participantId.length > 0, 'assignment: no participantId');
    return { algorithmId, participantId: json.participantId };
  });

  await step('ranked recommendations follow the numpy algorithm exactly', async () => {
    const { res, json } = await api('POST', `/api/v1/research/experiments/code/${CODE}/rank`, {
      token: participant.token,
      body: {
        participantId: assignment.participantId,
        algorithmId: assignment.algorithmId,
        candidateIds: VIDEOS.map((v) => v.videoId),
        limit: VIDEOS.length,
      },
    });
    expectStatus(res, json, 200, 'rank');
    assert(json?.fallback !== true, `rank: fell back to dataset order (${JSON.stringify(json?.warnings)})`);
    assert(!json?.warnings?.length, `rank: fail-safe warnings present: ${JSON.stringify(json?.warnings)}`);

    const got = (json?.items ?? []).map((item) => item.videoId);
    const expected = expectedOrder();
    assert(
      JSON.stringify(got) === JSON.stringify(expected.map((e) => e.videoId)),
      `rank: expected ${expected.map((e) => e.videoId).join(', ')} — got ${got.join(', ')}`,
    );
    for (const [index, item] of (json?.items ?? []).entries()) {
      const want = expected[index].score;
      assert(
        Math.abs(item.score - want) < 1e-6,
        `rank: score mismatch for ${item.videoId}: expected ${want}, got ${item.score}`,
      );
    }
  });

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const slate = await step('server-chosen candidates: rank without candidateIds returns a slateId (C13)', async () => {
    const { res, json } = await api('POST', `/api/v1/research/experiments/code/${CODE}/rank`, {
      token: participant.token,
      body: { participantId: assignment.participantId, limit: VIDEOS.length },
    });
    expectStatus(res, json, 200, 'rank (server candidates)');
    assert(UUID_RE.test(json?.slateId ?? ''), `rank: expected a UUID slateId, got ${JSON.stringify(json?.slateId)}`);
    assert(json?.algorithmId === ALGORITHM_NAME, `rank: expected algorithmId ${ALGORITHM_NAME}, got ${json?.algorithmId}`);
    const ids = (json?.items ?? []).map((item) => item.videoId).sort();
    assert(JSON.stringify(ids) === JSON.stringify(VIDEOS.map((v) => v.videoId).sort()), `rank: unexpected candidates ${ids.join(', ')}`);
    return json;
  });

  await step('owner preview ranks any configured arm and records nothing (C13)', async () => {
    const { res, json } = await api('POST', `/api/v1/research/experiments/code/${CODE}/rank`, {
      token: researcher.token,
      body: { preview: true, algorithmId: ALGORITHM_NAME, limit: VIDEOS.length },
    });
    expectStatus(res, json, 200, 'preview rank');
    assert((json?.items ?? []).length === VIDEOS.length, 'preview rank: expected every video');
    const refused = await api('POST', `/api/v1/research/experiments/code/${CODE}/rank`, {
      token: participant.token,
      body: { preview: true, algorithmId: ALGORITHM_NAME, limit: 1 },
    });
    expectStatus(refused.res, refused.json, 403, 'preview rank by a participant');
  });

  const recordEvent = (fields) => api('POST', `/api/v1/research/experiments/${EXPERIMENT_ID}/interactions`, {
    token: participant.token,
    body: {
      // The participant reference only: row fields belong to the assignment (C12).
      user: { experimentId: EXPERIMENT_ID, userId: assignment.participantId },
      interaction: {
        experimentId: EXPERIMENT_ID, interactionId: `e2e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        userId: assignment.participantId, videoId: slate.items[0].videoId, eventType: 'rating', rating: '', liked: '',
        watchTimeMs: '', algorithmId: '', rank: '1', recommendationSetId: '', recommendedVideoIds: '',
        // No createdAt: the server stamps the time (the row is strict); the client clock goes in the metadata.
        recommendationLatencyMs: '', textFeedback: '', source: 'runtime', metadata: JSON.stringify({ clientCreatedAt: new Date().toISOString() }),
        ...fields,
      },
    },
  });

  await step('a participant event carrying a client createdAt is refused (strict row)', async () => {
    const { res, json } = await recordEvent({ eventType: 'rating', rating: '4', createdAt: new Date().toISOString() });
    expectStatus(res, json, 400, 'event with createdAt');
  });

  await step('watching a video without its required rating does not complete it (Completion rule)', async () => {
    const { res, json } = await recordEvent({ eventType: 'watch_time', watchTimeMs: '60000', metadata: JSON.stringify({ feedbackType: 'implicit' }) });
    expectStatus(res, json, 200, 'watch_time');
    assert(json?.completedVideoCount === 0, `watch_time: expected completedVideoCount 0, got ${json?.completedVideoCount}`);
    const progress = await api('GET', `/api/v1/research/experiments/${EXPERIMENT_ID}/progress`, { token: participant.token });
    expectStatus(progress.res, progress.json, 200, 'progress');
    assert(progress.json?.progress?.completedVideoCount === 0, `progress: ${JSON.stringify(progress.json?.progress)}`);
  });

  await step('the rating completes the video; the impression joins its ranking event through the slateId (C13, C15 tables)', async () => {
    const { res, json } = await recordEvent({ eventType: 'rating', rating: '5' });
    expectStatus(res, json, 200, 'interaction');
    assert(json?.completedVideoCount === 1, `interaction: expected completedVideoCount 1, got ${json?.completedVideoCount}`);
    const events = await api('GET', `/api/v1/research/experiments/${EXPERIMENT_ID}/tables/rankingEvents?limit=10`, { token: researcher.token });
    expectStatus(events.res, events.json, 200, 'ranking events table');
    // Two participant rankings, none for the preview.
    assert(events.json?.total === 2, `ranking events: expected 2 (preview records nothing), got ${events.json?.total}`);
    assert(events.json.items.some((event) => event.slateId === slate.slateId), 'ranking events: the participant slateId is not stored');
  });

  await step('server progress drives resume; the next ranking skips the completed video (C12)', async () => {
    const { res, json } = await api('GET', `/api/v1/research/experiments/${EXPERIMENT_ID}/progress`, { token: participant.token });
    expectStatus(res, json, 200, 'progress');
    assert(json?.participantId === assignment.participantId, 'progress: wrong participant');
    assert(json?.progress?.completedVideoIds?.[0] === slate.items[0].videoId, `progress: ${JSON.stringify(json?.progress)}`);
    const rejoin = await api('POST', `/api/v1/research/experiments/${EXPERIMENT_ID}/assignment`, { token: participant.token, body: {} });
    expectStatus(rejoin.res, rejoin.json, 200, 'rejoin');
    assert(rejoin.json?.participantId === assignment.participantId && rejoin.json?.progress?.completedVideoCount === 1, 'rejoin: binding or progress changed');
    const next = await api('POST', `/api/v1/research/experiments/code/${CODE}/rank`, {
      token: participant.token,
      body: { participantId: assignment.participantId, limit: VIDEOS.length },
    });
    expectStatus(next.res, next.json, 200, 'rank after completion');
    assert(!(next.json?.items ?? []).some((item) => item.videoId === slate.items[0].videoId), 'rank: a completed video was offered again');
  });

  await step('the questionnaire is stored once: same submissionId is idempotent, another one is 409 (C12)', async () => {
    const body = (submissionId) => ({
      user: { experimentId: EXPERIMENT_ID, userId: assignment.participantId },
      submissionId,
      responses: [{ questionId: 'q1', answerText: '', answerValue: 4 }],
    });
    const first = await api('POST', `/api/v1/research/experiments/${EXPERIMENT_ID}/questionnaire-responses`, { token: participant.token, body: body('e2e-sub-1') });
    expectStatus(first.res, first.json, 200, 'questionnaire');
    const retry = await api('POST', `/api/v1/research/experiments/${EXPERIMENT_ID}/questionnaire-responses`, { token: participant.token, body: body('e2e-sub-1') });
    expectStatus(retry.res, retry.json, 200, 'questionnaire retry');
    const second = await api('POST', `/api/v1/research/experiments/${EXPERIMENT_ID}/questionnaire-responses`, { token: participant.token, body: body('e2e-sub-2') });
    expectStatus(second.res, second.json, 409, 'second questionnaire');
    assert(second.json?.error?.code === 'QUESTIONNAIRE_ALREADY_SUBMITTED', `second questionnaire: ${second.json?.error?.code}`);
  });

  await step('the owner table records the participant\'s consent (time and text hash)', async () => {
    const users = await api('GET', `/api/v1/research/experiments/${EXPERIMENT_ID}/tables/users`, { token: researcher.token });
    expectStatus(users.res, users.json, 200, 'users table');
    const row = users.json?.items?.find((item) => item.userId === assignment.participantId);
    assert(row && /^\d{4}-\d{2}-\d{2}T/.test(row.consentedAt) && row.consentTextHash === consentTextHash,
      `users table: consent not recorded (${JSON.stringify(row)})`);
  });

  await step('the whole-study JSON export starts with its provenance (meta, docs/CODEBOOK.md)', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/research/experiments/${EXPERIMENT_ID}/export?format=json`, {
      headers: { authorization: `Bearer ${researcher.token}` },
    });
    assert(res.status === 200, `export: ${res.status}`);
    assert(/filename="[A-Za-z0-9_-]+-\d{8}T\d{6}Z\.json"/.test(res.headers.get('content-disposition') ?? ''),
      `export: unexpected file name ${res.headers.get('content-disposition')}`);
    const body = await res.json();
    assert(JSON.stringify(Object.keys(body)) === JSON.stringify(['meta', 'experiment', 'tables']), `export: keys ${Object.keys(body)}`);
    const { meta } = body;
    assert(meta.format === 'yourexperimenthub-study-export' && meta.exportFormatVersion === 1 && meta.scope === 'owner'
      && meta.studyId === EXPERIMENT_ID && meta.syncVersion === body.experiment.syncVersion && /\/guide\/codebook$/.test(meta.codebook),
      `export: unexpected meta ${JSON.stringify(meta)}`);
    assert(body.tables.users.some((row) => row.userId === assignment.participantId), 'export: the participant row is missing');
  });

  await step('the owner ranking summary aggregates exactly the raw ranking-event rows', async () => {
    const summary = await api('GET', `/api/v1/research/experiments/${EXPERIMENT_ID}/ranking-summary`, { token: researcher.token });
    expectStatus(summary.res, summary.json, 200, 'ranking summary');
    const rows = [];
    let cursor = null;
    let total = 0;
    do {
      const page = await api('GET', `/api/v1/research/experiments/${EXPERIMENT_ID}/tables/rankingEvents?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token: researcher.token });
      expectStatus(page.res, page.json, 200, 'ranking events page');
      rows.push(...page.json.items);
      total = page.json.total;
      cursor = page.json.nextCursor;
    } while (cursor);
    const body = summary.json;
    assert(body.total === total && rows.length === total, `ranking summary: total ${body.total}, table total ${total}, rows read ${rows.length}`);
    const key = (row) => [row.algorithmId, row.source, row.outcome, row.reason].join('|');
    const expected = new Map();
    for (const row of rows) expected.set(key(row), (expected.get(key(row)) ?? 0) + 1);
    const got = new Map(body.groups.map((group) => [key(group), group.count]));
    assert(JSON.stringify([...got].sort()) === JSON.stringify([...expected].sort()),
      `ranking summary groups ${JSON.stringify([...got])} differ from the rows ${JSON.stringify([...expected])}`);
    for (const outcome of ['python', 'fallback']) {
      const summed = body.groups.filter((group) => group.outcome === outcome).reduce((sum, group) => sum + group.count, 0);
      assert(summed === rows.filter((row) => row.outcome === outcome).length, `ranking summary: ${outcome} count mismatch`);
    }
    const times = rows.map((row) => row.createdAt).sort();
    assert(body.firstAt === times[0] && body.lastAt === times.at(-1), `ranking summary: time range ${body.firstAt}..${body.lastAt} vs ${times[0]}..${times.at(-1)}`);
  });

  await step('a save keeps the published status (status is refused on an existing study); only PATCH unpublishes and republishes', async () => {
    // Non-structural edit after data collection started, without any import (the stored tables are kept).
    const { status: _status, ...draft } = experimentDraft();
    const withStatus = await api('PUT', `/api/v1/research/experiments/${EXPERIMENT_ID}/database`, {
      token: researcher.token,
      body: { experiment: { ...draft, status: 'draft', syncVersion }, database: {} },
    });
    expectStatus(withStatus.res, withStatus.json, 400, 'save of an existing study with a status');
    const body = { experiment: { ...draft, name: 'E2E researcher algorithm (renamed)', syncVersion }, database: {} };
    const saved = await api('PUT', `/api/v1/research/experiments/${EXPERIMENT_ID}/database`, { token: researcher.token, body });
    expectStatus(saved.res, saved.json, 200, 'save while published');
    assert(saved.json?.status === 'published', `save while published: expected status published, got ${JSON.stringify(saved.json)}`);
    syncVersion = saved.json.syncVersion;
    const open = await api('GET', `/api/v1/research/experiments/code/${CODE}`, { token: participant.token });
    expectStatus(open.res, open.json, 200, 'study still open after the save');
    const unpublished = await api('PATCH', `/api/v1/research/experiments/${EXPERIMENT_ID}`, { token: researcher.token, body: { status: 'draft' } });
    expectStatus(unpublished.res, unpublished.json, 200, 'unpublish');
    const closed = await api('GET', `/api/v1/research/experiments/code/${CODE}`, { token: participant.token });
    expectStatus(closed.res, closed.json, 404, 'study closed after unpublishing');
    const republished = await api('PATCH', `/api/v1/research/experiments/${EXPERIMENT_ID}`, { token: researcher.token, body: { status: 'published' } });
    expectStatus(republished.res, republished.json, 200, 'republish');
    assert(republished.json?.experiment?.status === 'published', 'republish: status not published');
  });

  console.log(green('\nAll researcher-algorithm E2E steps passed.'));
}

main().catch((err) => {
  if (!(err instanceof StopError)) {
    failures++;
    console.error(red(`Unexpected error: ${err?.stack ?? err}`));
  }
  process.exitCode = 1;
});
