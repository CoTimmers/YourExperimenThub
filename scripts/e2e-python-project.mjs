#!/usr/bin/env node
// End-to-end proof that a researcher's Python *project* runs in the sandbox
// executor with the researcher's own environment.
//
// Drives the REAL stack over HTTP (API + executor + sandbox containers):
//   register researcher -> capabilities -> build an environment (pinned
//   package, through the PyPI egress proxy) -> validate a multi-file project
//   (pandas + scikit-learn + the environment's package + a sibling module +
//   the yeh SDK) -> validation failure carries stage/traceback/location ->
//   publish an experiment whose arm is the project -> participant assignment
//   -> ranked recommendations follow the project exactly -> owner ranking
//   event says "python" -> the environment cannot be deleted while in use.
//
// Usage:
//   node scripts/e2e-python-project.mjs [BASE_URL]     # default http://localhost:8080
//   RESEARCHER_SIGNUP_CODE=...                          # when sign-up is gated
//   E2E_ENVIRONMENT_TIMEOUT_S=600                        # environment build wait
//   E2E_ACCOUNT_LINKS_CMD=...                           # how the researcher's email confirmation
//                                                       # link is issued (scripts/e2e-account-links.mjs)
//
// Requires the executor overlay (docker-compose.executor.yml) to be running.
// Without gVisor (runc only, development): SANDBOX_RUNTIME=runc
// EXECUTOR_ALLOW_INSECURE_RUNTIME=true for the executor and
// ALLOW_INSECURE_EXECUTOR=true for the API, which otherwise reports
// pythonProjects=false for an executor with insecureRuntime.

import { accountLink, linkToken } from './e2e-account-links.mjs';

const BASE_URL = (process.argv[2] ?? process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/+$/, '');
const RESEARCHER_SIGNUP_CODE = process.env.RESEARCHER_SIGNUP_CODE ?? '';
const ENVIRONMENT_TIMEOUT_MS = Number(process.env.E2E_ENVIRONMENT_TIMEOUT_S ?? 600) * 1000;

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

class StopError extends Error {}
async function step(name, fn) {
  try {
    const result = await fn();
    console.log(`${green('PASS')}  ${name}`);
    return result;
  } catch (err) {
    console.log(`${red('FAIL')}  ${name}`);
    console.log(dim(`      ${err?.message ?? err}`));
    throw new StopError();
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

// /auth and expensive research routes are rate-limited at the ingress; a 429
// is back-pressure, so wait it out (bounded) and retry.
async function patientApi(method, path, options) {
  for (let attempt = 0; ; attempt++) {
    const result = await api(method, path, options);
    if (result.res.status !== 429 || attempt >= 12) return result;
    const retryAfter = Math.min(30, Number(result.res.headers.get('retry-after')) || 6);
    console.log(dim(`      429 on ${method} ${path}; waiting ${retryAfter}s`));
    await sleep(retryAfter * 1000);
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
  const body = {
    email: `e2e-${label}-${uniq}@example.com`,
    password: 'e2e-password-123',
    accountType,
    // The registration form's required boxes: the privacy notice, and the Terms of Use (the version in force).
    privacyNoticeAcknowledged: true,
    termsVersion: await currentTermsVersion(),
    // Participants register with credentials only; the server names them.
    ...(accountType === 'researcher' ? { handle: `e2e${label}${uniq}`.slice(0, 30), displayName: `E2E ${label}` } : {}),
  };
  if (accountType === 'researcher' && RESEARCHER_SIGNUP_CODE) body.researcherSignupCode = RESEARCHER_SIGNUP_CODE;
  const { res, json } = await patientApi('POST', '/api/v1/auth/register', { body });
  if (res.status === 403 && accountType === 'researcher') {
    throw new Error(`register: ${json?.error?.message ?? 'forbidden'} — set RESEARCHER_SIGNUP_CODE`);
  }
  expectStatus(res, json, 201, 'register');
  return { token: json.accessToken, id: json.user.id, email: body.email };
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
  const { res, json } = await patientApi('POST', '/api/v1/auth/email/verify', { body: { token: linkToken(url) } });
  expectStatus(res, json, 200, 'email confirmation');
  return 'confirmed';
}

// ---------------------------------------------------------------------------
// The project under test. `fit` counts likes per video with pandas; `rank`
// scores 10 × likes − log1p(views) (a helper in a sibling module) and proves
// the environment layer is importable (tabulate is not in the base image).

const ENVIRONMENT_REQUIREMENTS = 'tabulate==0.9.0';

const PROJECT_FILES = {
  'recommender.py': `import math

import numpy as np
import pandas as pd
from sklearn.preprocessing import MinMaxScaler  # proves scikit-learn is importable
from tabulate import tabulate  # from the researcher's environment layer

import yeh
from features import popularity_penalty


class Recommender:
    def __init__(self):
        self.likes = {}

    def fit(self, dataset):
        rows = pd.DataFrame(dataset["interactions"])
        if not rows.empty:
            liked = rows[rows["liked"] == "true"]
            self.likes = liked.groupby("videoId").size().to_dict()
        print(tabulate([[video, count] for video, count in self.likes.items()], headers=["video", "likes"]))

    def rank(self, request):
        scores = {}
        for candidate in request["candidates"]:
            likes = self.likes.get(candidate["videoId"], 0)
            scores[candidate["videoId"]] = 10.0 * likes - popularity_penalty(candidate)
        assert np.isfinite(list(scores.values())).all()
        assert callable(yeh.candidate_features)
        return scores
`,
  'features.py': `import math


def popularity_penalty(candidate):
    return math.log1p(float(candidate.get("viewCount") or 0))
`,
};

const BROKEN_FILES = {
  ...PROJECT_FILES,
  'recommender.py': `class Recommender:
    def rank(self, request):
        return {candidate["videoId"]: 1 / 0 for candidate in request["candidates"]}
`,
};

const now = new Date().toISOString();
const EXPERIMENT_ID = `e2e-proj-${Date.now().toString(36)}`;
const CODE = `PRJ${Date.now().toString(36)}`.toUpperCase();
const ARM = 'python-project-e2e';

const VIDEOS = [
  { videoId: 'video-a', views: 50_000, likes: [] },
  { videoId: 'video-b', views: 900, likes: ['rater-1', 'rater-2'] },
  { videoId: 'video-c', views: 20_000, likes: ['rater-3'] },
];

function expectedOrder() {
  return VIDEOS
    .map((v) => ({ videoId: v.videoId, score: 10 * v.likes.length - Math.log1p(v.views) }))
    .sort((a, b) => b.score - a.score);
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

function syncBody(environmentId) {
  return {
    experiment: {
      id: EXPERIMENT_ID,
      code: CODE,
      name: 'E2E Python project',
      status: 'published',
      experimentPurpose: 'recommender',
      datasetMode: 'interactions',
      datasetName: 'e2e-dataset',
      videoFormat: 'long',
      participantMode: 'openCode',
      algorithms: [],
      customAlgorithmName: ARM,
      customAlgorithmMode: 'project',
      customProjectFiles: PROJECT_FILES,
      customProjectEnvironmentId: environmentId,
      syncVersion: 0,
    },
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
  const researcher = await step('register researcher', () => registerUser('proj', 'researcher'));
  await step('the researcher confirms their email address (one-time link)', () => confirmResearcherEmail(researcher));

  await step('capabilities report Python projects', async () => {
    const { res, json } = await api('GET', '/api/v1/research/capabilities', { token: researcher.token });
    expectStatus(res, json, 200, 'capabilities');
    assert(json?.pythonProjects === true,
      `capabilities: pythonProjects is ${json?.pythonProjects}; start the executor overlay (docker-compose.executor.yml; with runc also ALLOW_INSECURE_EXECUTOR=true)`);
  });

  await step('the base environment lists the scientific stack', async () => {
    const { res, json } = await api('GET', '/api/v1/research/environment-bases', { token: researcher.token });
    expectStatus(res, json, 200, 'environment-bases');
    const base = json.items.find((item) => item.id === 'scientific-cpu-1');
    assert(base, `bases: scientific-cpu-1 missing (${JSON.stringify(json.items.map((item) => item.id))})`);
    const names = new Set(base.packages.map((pkg) => pkg.name.toLowerCase()));
    for (const name of ['numpy', 'scipy', 'pandas', 'scikit-learn']) assert(names.has(name), `bases: ${name} missing`);
  });

  await step('GPU packages are refused', async () => {
    const { res, json } = await patientApi('POST', '/api/v1/research/environments', {
      token: researcher.token,
      body: { name: 'gpu', baseId: 'scientific-cpu-1', requirements: 'cupy-cuda12x==13.3.0' },
    });
    expectStatus(res, json, 400, 'gpu environment');
    assert(/GPU/.test(json.error.message), `gpu environment: unexpected message ${json.error.message}`);
  });

  const environment = await step(`build an environment (${ENVIRONMENT_REQUIREMENTS}) through the PyPI proxy`, async () => {
    const { res, json } = await patientApi('POST', '/api/v1/research/environments', {
      token: researcher.token,
      body: { name: 'E2E env', baseId: 'scientific-cpu-1', requirements: ENVIRONMENT_REQUIREMENTS },
    });
    expectStatus(res, json, 202, 'create environment');
    const id = json.environment.id;
    const deadline = Date.now() + ENVIRONMENT_TIMEOUT_MS;
    for (;;) {
      const current = await api('GET', `/api/v1/research/environments/${id}`, { token: researcher.token });
      expectStatus(current.res, current.json, 200, 'environment status');
      const { status, error, sizeBytes } = current.json.environment;
      if (status === 'ready') {
        assert(sizeBytes > 0 && sizeBytes < 50 * 1024 * 1024, `environment: unexpected layer size ${sizeBytes}`);
        return current.json.environment;
      }
      if (status === 'failed') throw new Error(`environment build failed: ${error}\n${current.json.log.slice(-2000)}`);
      if (Date.now() > deadline) throw new Error('environment build did not finish in time');
      await sleep(3000);
    }
  });

  await step('validate the multi-file project in its environment', async () => {
    const { res, json } = await patientApi('POST', '/api/v1/research/projects/validate', {
      token: researcher.token,
      body: { files: PROJECT_FILES, environmentId: environment.id },
    });
    expectStatus(res, json, 200, 'validate');
    assert(json.valid === true, `validate: expected valid, got ${JSON.stringify(json).slice(0, 800)}`);
    assert(Array.isArray(json.ranking) && json.ranking.length > 0, 'validate: empty ranking');
    assert(json.output.includes('likes'), `validate: fit output missing (${json.output})`);
  });

  await step('a failing project reports stage, traceback and location', async () => {
    const { res, json } = await patientApi('POST', '/api/v1/research/projects/validate', {
      token: researcher.token,
      body: { files: BROKEN_FILES, environmentId: environment.id },
    });
    expectStatus(res, json, 200, 'validate broken');
    assert(json.valid === false && json.stage === 'rank', `validate broken: ${JSON.stringify(json).slice(0, 800)}`);
    assert(/ZeroDivisionError/.test(json.error), `validate broken: error ${json.error}`);
    assert(/recommender\.py/.test(json.traceback ?? '') && /recommender\.py:\d+/.test(json.location ?? ''),
      `validate broken: traceback/location missing (${json.traceback} / ${json.location})`);
  });

  await step('publish an experiment whose arm is the project', async () => {
    const { res, json } = await api('PUT', `/api/v1/research/experiments/${EXPERIMENT_ID}/database`, {
      token: researcher.token,
      body: syncBody(environment.id),
    });
    expectStatus(res, json, 200, 'save experiment');
  });

  const participant = await step('register participant', () => registerUser('projpart', 'participant'));

  const participantId = await step('participant is assigned to the project arm', async () => {
    const { res, json } = await api('POST', `/api/v1/research/experiments/${EXPERIMENT_ID}/assignment`, {
      token: participant.token,
      // The participant id is assigned by the server; the recruitment id is metadata.
      body: { externalId: 'PROLIFIC-PROJ-1' },
    });
    expectStatus(res, json, 200, 'assignment');
    assert(json.algorithmId === ARM, `assignment: expected ${ARM}, got ${json.algorithmId}`);
    return json.participantId;
  });

  const rank = () => api('POST', `/api/v1/research/experiments/code/${CODE}/rank`, {
    token: participant.token,
    body: { participantId, algorithmId: ARM, candidateIds: VIDEOS.map((v) => v.videoId), limit: VIDEOS.length },
  });

  await step('ranked recommendations follow the project exactly (cold start, then warm)', async () => {
    const expected = expectedOrder().map((item) => item.videoId);
    for (const label of ['cold', 'warm']) {
      let { res, json } = await rank();
      // A cold start may still be warming when the API gives up waiting; the
      // executor keeps going and the next request finds the sandbox ready.
      for (let attempt = 0; json?.fallback && attempt < 10; attempt++) {
        await sleep(3000);
        ({ res, json } = await rank());
      }
      expectStatus(res, json, 200, `rank (${label})`);
      assert(json.fallback === false, `rank (${label}): fallback used (${JSON.stringify(json.warnings)})`);
      const order = json.items.map((item) => item.videoId);
      assert(JSON.stringify(order) === JSON.stringify(expected), `rank (${label}): expected ${expected}, got ${order}`);
    }
  });

  await step('the owner sees a "python" ranking event', async () => {
    const { res, json } = await api('GET', `/api/v1/research/experiments/${EXPERIMENT_ID}/tables/rankingEvents?limit=100`, { token: researcher.token });
    expectStatus(res, json, 200, 'owner ranking events');
    const event = json.items.find((row) => row.outcome === 'python' && row.algorithmId === ARM);
    assert(event, `ranking events: no python event (${JSON.stringify(json.items.slice(0, 3))})`);
  });

  await step('participants never receive the project files', async () => {
    const { res, json } = await api('GET', `/api/v1/research/experiments/code/${CODE}`, { token: participant.token });
    expectStatus(res, json, 200, 'participant study');
    const body = JSON.stringify(json);
    assert(!body.includes('popularity_penalty') && !body.includes(environment.id), 'participant payload leaks project data');
  });

  await step('an environment in use cannot be deleted', async () => {
    const { res, json } = await api('DELETE', `/api/v1/research/environments/${environment.id}`, { token: researcher.token });
    expectStatus(res, json, 409, 'delete environment');
    assert(json.error.code === 'ENVIRONMENT_IN_USE', `delete environment: ${json.error.code}`);
  });

  console.log(`\n${green('All Python-project E2E steps passed.')}`);
}

main().catch((error) => {
  if (!(error instanceof StopError)) console.error(error);
  process.exit(1);
});
