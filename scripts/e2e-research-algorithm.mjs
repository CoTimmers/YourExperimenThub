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
//
// Usage:
//   node scripts/e2e-research-algorithm.mjs            # BASE_URL http://localhost:3001
//   BASE_URL=http://localhost:8080 node scripts/e2e-research-algorithm.mjs

const BASE_URL = (process.argv[2] ?? process.env.BASE_URL ?? 'http://localhost:3001').replace(/\/+$/, '');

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

async function registerUser(label, accountType) {
  const uniq = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const user = {
    email: `e2e-${label}-${uniq}@example.com`,
    password: 'e2e-password-123',
    handle: `e2e${label}${uniq}`.slice(0, 30),
    displayName: `E2E ${label}`,
    accountType,
  };
  const { res, json } = await api('POST', '/api/v1/auth/register', { body: user });
  expectStatus(res, json, 201, 'register');
  assert(json?.accessToken, 'register: missing accessToken');
  return { ...user, token: json.accessToken, id: json.user.id };
}

// ---------------------------------------------------------------------------
// The researcher-defined algorithm under test. Collaborative preference: sum
// the interaction weights of each candidate's own rows (numpy), minus a small
// popularity penalty — an ordering no built-in algorithm produces.
const ALGORITHM_NAME = 'numpy-cf-e2e';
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

function videoRow(v, index) {
  return {
    experimentId: EXPERIMENT_ID,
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
    experimentId: EXPERIMENT_ID,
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
    source: 'imported',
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
    datasetMode: 'imported',
    datasetName: 'e2e-dataset',
    videoFormat: 'long',
    participantMode: 'openCode',
    algorithms: [],
    customAlgorithmName: ALGORITHM_NAME,
    customAlgorithmCode: ALGORITHM_SOURCE,
    syncVersion: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function syncBody() {
  return {
    experiment: experimentDraft(),
    database: {
      experiment: {
        id: EXPERIMENT_ID,
        code: CODE,
        name: 'E2E researcher algorithm',
        status: 'published',
        datasetMode: 'imported',
        videoFormat: 'long',
        createdAt: now,
        updatedAt: now,
      },
      videos: VIDEOS.map(videoRow),
      users: [],
      interactions: VIDEOS.flatMap((v) => v.likes.map((rater, index) => likeRow(v, rater, index))),
      algorithms: [],
      feedbackQuestions: [],
    },
  };
}

async function main() {
  console.log(dim(`BASE_URL = ${BASE_URL}`));

  const researcher = await step('register researcher', () => registerUser('res', 'researcher'));

  await step('validate custom numpy source via backend validate endpoint', async () => {
    const { res, json } = await api('POST', '/api/v1/research/python-filters/validate', {
      token: researcher.token,
      body: { stage: 'algorithm', source: ALGORITHM_SOURCE },
    });
    expectStatus(res, json, 200, 'validate');
    assert(json?.valid === true, `validate: expected valid:true, got ${JSON.stringify(json)}`);
  });

  await step('save experiment with custom numpy algorithm (recommender round-trip)', async () => {
    const { res, json } = await api('PUT', `/api/v1/research/experiments/${EXPERIMENT_ID}/database`, {
      token: researcher.token,
      body: syncBody(),
    });
    expectStatus(res, json, 200, 'save experiment');
  });

  const participant = await step('register participant', () => registerUser('part', 'participant'));

  const assignment = await step('participant algorithm assignment', async () => {
    const { res, json } = await api('POST', `/api/v1/research/experiments/${EXPERIMENT_ID}/assignment`, {
      token: participant.token,
      body: { participantId: 'PROLIFIC-E2E-1' },
    });
    expectStatus(res, json, 200, 'assignment');
    const algorithmId = json?.assignment?.algorithmId ?? json?.algorithmId;
    assert(algorithmId === ALGORITHM_NAME, `assignment: expected arm ${ALGORITHM_NAME}, got ${algorithmId}`);
    return { algorithmId };
  });

  await step('ranked recommendations follow the numpy algorithm exactly', async () => {
    const { res, json } = await api('POST', `/api/v1/research/experiments/code/${CODE}/rank`, {
      token: participant.token,
      body: {
        participantId: 'PROLIFIC-E2E-1',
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

  console.log(green('\nAll researcher-algorithm E2E steps passed.'));
}

main().catch((err) => {
  if (!(err instanceof StopError)) {
    failures++;
    console.error(red(`Unexpected error: ${err?.stack ?? err}`));
  }
  process.exitCode = 1;
});
