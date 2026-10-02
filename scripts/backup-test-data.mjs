#!/usr/bin/env node
// Test data for scripts/test-backup-restore.sh — plain Node (>= 20), zero deps.
//
//   node scripts/backup-test-data.mjs seed   <baseUrl> <stateFile>
//     registers a researcher and a participant, uploads a video (a real clip
//     followed by 256 KiB of random bytes in an MP4 `free` box, so a byte-exact
//     comparison means something), comments, likes and views it, saves and
//     publishes a study with a custom Python algorithm, has the participant
//     agree to the consent text, join, get a ranking, record interactions and
//     answer the questionnaire; then writes what the API shows (video metadata
//     and SHA-256 of the streamed file and thumbnail, comments, the study's
//     result tables, progress) to <stateFile>.
//     A second participant joins the study and rates a video too: the account
//     `mutate` deletes after the backup.
//   node scripts/backup-test-data.mjs mutate <baseUrl> <stateFile>
//     after the backup: uploads a second video and adds a comment (both must
//     be gone after a restore), and the second participant deletes their
//     account, withdrawing their study data (the restore must NOT bring it
//     back: scripts/restore.sh replays the deletion journal).
//   node scripts/backup-test-data.mjs verify <baseUrl> <stateFile>
//     after a restore: both remaining accounts sign in with their passwords,
//     the deleted one does not, and the API shows exactly the recorded state —
//     the media byte for byte, the deleted participant's study rows gone — and
//     none of the post-backup changes.
//
// The server must accept uploads (VIDEO_UPLOADS_ENABLED=true) and open
// researcher sign-up (ALLOW_OPEN_RESEARCHER_SIGNUP=true). The researcher
// confirms their email address with a link from the operator command in the
// API image (scripts/e2e-account-links.mjs; the test's COMPOSE_* variables
// select the stack); the confirmation is part of the backed-up state.
// Exits non-zero on the first failed check.

import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountLink, linkToken } from './e2e-account-links.mjs';

const [command, baseArg, stateFile] = process.argv.slice(2);
if (!['seed', 'mutate', 'verify'].includes(command) || !baseArg || !stateFile) {
  console.error('Usage: node scripts/backup-test-data.mjs seed|mutate|verify <baseUrl> <stateFile>');
  process.exit(2);
}
const BASE_URL = baseArg.replace(/\/+$/, '');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function api(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, { method, headers, body: payload });
  const json = (res.headers.get('content-type') ?? '').includes('application/json')
    ? await res.json().catch(() => null)
    : (await res.arrayBuffer(), null);
  return { res, json };
}

async function expectJson(method, path, expected, options) {
  const { res, json } = await api(method, path, options);
  assert(res.status === expected,
    `${method} ${path}: expected ${expected}, got ${res.status}${json?.error ? ` (${json.error.code}: ${json.error.message})` : ''}`);
  return json;
}

// nginx rate-limits /api/v1/auth/ per IP: wait a 429 out (bounded).
async function authApi(path, body) {
  for (let attempt = 0; ; attempt++) {
    const result = await api('POST', path, { body });
    if (result.res.status !== 429 || attempt >= 12) return result;
    await new Promise((resolve) => setTimeout(resolve, Math.min(30, Number(result.res.headers.get('retry-after')) || 6) * 1000));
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

async function register(accountType, label) {
  const uniq = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  const account = {
    email: `backup-${label}-${uniq}@example.com`,
    password: `backup-${randomBytes(9).toString('hex')}`,
    accountType,
    ...(accountType === 'researcher' ? { handle: `bk${label}${uniq}`.slice(0, 30), displayName: `Backup ${label}` } : {}),
  };
  const { res, json } = await authApi('/api/v1/auth/register', { ...account, privacyNoticeAcknowledged: true, termsVersion: await currentTermsVersion() });
  assert(res.status === 201, `register ${label}: ${res.status} ${json?.error?.message ?? ''}`);
  return { ...account, id: json.user.id, token: json.accessToken };
}

async function login(account) {
  const { res, json } = await authApi('/api/v1/auth/login', { email: account.email, password: account.password });
  assert(res.status === 200, `login ${account.email}: ${res.status} ${json?.error?.message ?? ''}`);
  assert(json.user.id === account.id, `login ${account.email}: another account id (${json.user.id})`);
  return json.accessToken;
}

async function download(url, token) {
  const res = await fetch(url.startsWith('http') ? url : `${BASE_URL}${url}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  assert(res.status === 200, `GET ${url}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// The smoke test's embedded clip (a real 64x64 H.264 mp4), so no local ffmpeg is needed.
async function clip() {
  const smoke = await readFile(join(dirname(fileURLToPath(import.meta.url)), 'e2e-smoke.mjs'), 'utf8');
  const match = smoke.match(/TINY_MP4_BASE64 =\s*'([A-Za-z0-9+/=]+)'/);
  assert(match, 'cannot find TINY_MP4_BASE64 in scripts/e2e-smoke.mjs');
  const padding = randomBytes(256 * 1024);
  const free = Buffer.alloc(8);
  free.writeUInt32BE(8 + padding.length, 0);
  free.write('free', 4, 'latin1');
  return Buffer.concat([Buffer.from(match[1], 'base64'), free, padding]);
}

async function upload(token, title) {
  const bytes = await clip();
  const form = new FormData();
  form.append('title', title);
  form.append('description', 'Uploaded by scripts/backup-test-data.mjs');
  form.append('tags', 'backup,restore');
  form.append('visibility', 'public');
  form.append('file', new Blob([bytes], { type: 'video/mp4' }), 'backup.mp4');
  const json = await expectJson('POST', '/api/v1/videos', 201, { token, body: form });
  return { video: json.video, bytes };
}

// --- The study (same shape as scripts/e2e-research-algorithm.mjs) -----------
const ALGORITHM = `import numpy as np

def score_candidate(candidate, context):
    rows = context["interactions"]
    weights = np.array([row["weight"] for row in rows] or [0.0])
    matches = np.array([1.0 if row["video_id"] == candidate["video_id"] else 0.0 for row in rows] or [0.0])
    return 10.0 * float(np.dot(weights, matches)) - float(np.log1p(candidate["view_count"]))
`;
const STUDY_VIDEOS = [
  { videoId: 'video-a', views: 50_000, likes: [] },
  { videoId: 'video-b', views: 900, likes: ['rater-1', 'rater-2'] },
  { videoId: 'video-c', views: 20_000, likes: ['rater-3'] },
];
const RESULT_TABLES = ['users', 'interactions', 'questionnaireResponses', 'rankingEvents', 'videos'];

function studyBody(id, code) {
  const now = new Date().toISOString();
  return {
    experiment: {
      id, code, name: 'Backup and restore study', status: 'published', experimentPurpose: 'recommender',
      datasetMode: 'interactions', datasetName: 'backup-dataset', videoFormat: 'long', participantMode: 'openCode',
      algorithms: [], customAlgorithmName: 'backup-cf', customAlgorithmCode: ALGORITHM, interactionDepth: STUDY_VIDEOS.length,
      feedbackTypes: ['rating'], endFormEnabled: true,
      questions: [{ id: 'q1', text: 'The recommendations matched my interests.', type: 'agreement' }],
      consentText: 'Backup test study: your ratings are stored for a restore test.', syncVersion: 0,
    },
    database: {
      videos: STUDY_VIDEOS.map((v, position) => ({
        videoId: v.videoId, source: 'imported', sourceId: v.videoId, title: `Video ${v.videoId}`, url: `https://example.com/${v.videoId}`,
        thumbnailUrl: '', datasetName: 'backup-dataset', position, playable: true, viewCount: String(v.views), likeCount: '0',
        commentCount: '0', tags: 'backup', publishedAt: now,
      })),
      users: [],
      interactions: STUDY_VIDEOS.flatMap((v) => v.likes.map((rater, index) => ({
        interactionId: `imported-${v.videoId}-${index}`, userId: rater, videoId: v.videoId, eventType: 'feedback', rating: '',
        liked: 'true', watchTimeMs: '', algorithmId: '', rank: '', recommendationSetId: '', recommendedVideoIds: '',
        recommendationLatencyMs: '', textFeedback: '', createdAt: now, metadata: '',
      }))),
    },
  };
}

async function tableRows(token, experimentId, table) {
  const items = [];
  let cursor = null;
  let total = 0;
  do {
    const page = await expectJson('GET', `/api/v1/research/experiments/${experimentId}/tables/${table}?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 200, { token });
    items.push(...page.items);
    total = page.total;
    cursor = page.nextCursor;
  } while (cursor);
  assert(items.length === total, `${table}: read ${items.length} rows, total ${total}`);
  return items;
}

// What the API shows about the seeded data (compared after a restore).
async function snapshot(state, researcherToken, participantToken) {
  const video = (await expectJson('GET', `/api/v1/videos/${state.videoId}`, 200, { token: researcherToken })).video;
  const comments = (await expectJson('GET', `/api/v1/videos/${state.videoId}/comments?sort=new&limit=50`, 200, { token: researcherToken })).items;
  const tables = {};
  for (const table of RESULT_TABLES) tables[table] = await tableRows(researcherToken, state.experimentId, table);
  // Background enrichment may still change the imported videos' provider fields: compare the researcher's.
  tables.videos = tables.videos.map(({ videoId, source, sourceId, position, datasetName }) => ({ videoId, source, sourceId, position, datasetName }));
  const progress = (await expectJson('GET', `/api/v1/research/experiments/${state.experimentId}/progress`, 200, { token: participantToken })).progress;
  return {
    video: {
      id: video.id, title: video.title, description: video.description, tags: video.tags, visibility: video.visibility,
      durationSec: video.durationSec, likeCount: video.likeCount, commentCount: video.commentCount, hasThumbnail: Boolean(video.thumbnailUrl),
    },
    videoSha256: sha256(await download(video.streamUrl, researcherToken)),
    thumbnailSha256: video.thumbnailUrl ? sha256(await download(video.thumbnailUrl, researcherToken)) : null,
    comments: comments.map((comment) => ({ id: comment.id, text: comment.text })).sort((a, b) => a.id.localeCompare(b.id)),
    tables,
    progress,
  };
}

function sameJson(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${label} differs after the restore:\n  expected ${e.slice(0, 600)}\n  actual   ${a.slice(0, 600)}`);
}

async function seed() {
  const capabilities = await expectJson('GET', '/api/v1/capabilities', 200);
  assert(capabilities.videoUploads === true, 'the server must accept uploads (VIDEO_UPLOADS_ENABLED=true)');
  const researcher = await register('researcher', 'res');
  if (capabilities.emailVerificationRequired) {
    const { res, json } = await authApi('/api/v1/auth/email/verify', { token: linkToken(await accountLink('verify-email', researcher.email)) });
    assert(res.status === 200, `email confirmation: ${res.status} ${json?.error?.message ?? ''}`);
  }
  const participant = await register('participant', 'part');
  const leaver = await register('participant', 'leave');

  const { video, bytes } = await upload(researcher.token, 'Backup test video');
  assert(video.thumbnailUrl, 'the server generated no thumbnail (ffmpeg in the api image?)');
  await expectJson('POST', `/api/v1/videos/${video.id}/comments`, 201, { token: researcher.token, body: { text: 'Comment before the backup' } });
  await expectJson('POST', `/api/v1/videos/${video.id}/comments`, 201, { token: participant.token, body: { text: 'Participant comment before the backup' } });
  await expectJson('PUT', `/api/v1/videos/${video.id}/reaction`, 200, { token: participant.token, body: { type: 'like' } });
  await expectJson('POST', `/api/v1/videos/${video.id}/view`, 200, { token: participant.token });

  const experimentId = `backup-exp-${Date.now().toString(36)}`;
  const code = `BK${Date.now().toString(36)}`.toUpperCase();
  await expectJson('PUT', `/api/v1/research/experiments/${experimentId}/database`, 200, { token: researcher.token, body: studyBody(experimentId, code) });
  const payload = await expectJson('GET', `/api/v1/research/experiments/code/${code}`, 200, { token: participant.token });
  const assignment = await expectJson('POST', `/api/v1/research/experiments/${experimentId}/assignment`, 200, {
    token: participant.token, body: { externalId: 'PROLIFIC-BACKUP-1', consentTextHash: payload.experiment.consentTextHash },
  });
  const slate = await expectJson('POST', `/api/v1/research/experiments/code/${code}/rank`, 200, {
    token: participant.token, body: { participantId: assignment.participantId, limit: STUDY_VIDEOS.length },
  });
  assert(slate.fallback !== true && slate.items?.length === STUDY_VIDEOS.length, `rank: ${JSON.stringify(slate).slice(0, 300)}`);
  for (const [index, fields] of [{ eventType: 'watch_time', watchTimeMs: '42000' }, { eventType: 'rating', rating: '5' }].entries()) {
    await expectJson('POST', `/api/v1/research/experiments/${experimentId}/interactions`, 200, {
      token: participant.token,
      body: {
        user: { experimentId, userId: assignment.participantId },
        interaction: {
          experimentId, interactionId: `backup-${index}-${randomBytes(4).toString('hex')}`, userId: assignment.participantId,
          videoId: slate.items[0].videoId, eventType: 'rating', rating: '', liked: '', watchTimeMs: '', algorithmId: '', rank: '1',
          recommendationSetId: slate.slateId, recommendedVideoIds: '', recommendationLatencyMs: '', textFeedback: '', source: 'runtime',
          metadata: '', ...fields,
        },
      },
    });
  }
  await expectJson('POST', `/api/v1/research/experiments/${experimentId}/questionnaire-responses`, 200, {
    token: participant.token,
    body: { user: { experimentId, userId: assignment.participantId }, submissionId: 'backup-sub-1', responses: [{ questionId: 'q1', answerText: '', answerValue: 4 }] },
  });
  // The participant who deletes their account after the backup.
  const leaverAssignment = await expectJson('POST', `/api/v1/research/experiments/${experimentId}/assignment`, 200, {
    token: leaver.token, body: { externalId: 'PROLIFIC-BACKUP-2', consentTextHash: payload.experiment.consentTextHash },
  });
  await expectJson('POST', `/api/v1/research/experiments/${experimentId}/interactions`, 200, {
    token: leaver.token,
    body: {
      user: { experimentId, userId: leaverAssignment.participantId },
      interaction: {
        experimentId, interactionId: `backup-leaver-${randomBytes(4).toString('hex')}`, userId: leaverAssignment.participantId,
        videoId: STUDY_VIDEOS[0].videoId, eventType: 'rating', rating: '2', liked: '', watchTimeMs: '', algorithmId: '', rank: '',
        recommendationSetId: '', recommendedVideoIds: '', recommendationLatencyMs: '', textFeedback: '', source: 'runtime', metadata: '',
      },
    },
  });

  const state = {
    researcher: { id: researcher.id, email: researcher.email, password: researcher.password },
    participant: { id: participant.id, email: participant.email, password: participant.password },
    leaver: { id: leaver.id, email: leaver.email, password: leaver.password, participantId: leaverAssignment.participantId },
    videoId: video.id, uploadedSha256: sha256(bytes), uploadedBytes: bytes.length, experimentId, code,
    retentionDays: capabilities.privacy?.backupRetentionDays,
  };
  state.expected = await snapshot(state, researcher.token, participant.token);
  assert(state.expected.videoSha256 === state.uploadedSha256, 'the streamed video differs from the uploaded bytes');
  assert(state.expected.tables.users.length === 2 && state.expected.tables.interactions.length === 6
    && state.expected.tables.questionnaireResponses.length === 1 && state.expected.tables.rankingEvents.length === 1,
  `unexpected study tables: ${JSON.stringify(Object.fromEntries(Object.entries(state.expected.tables).map(([k, v]) => [k, v.length])))}`);
  await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  console.log(`seeded: video ${video.id} (${bytes.length} bytes), study ${code}, ${state.expected.comments.length} comments`);
}

async function mutate() {
  const state = JSON.parse(await readFile(stateFile, 'utf8'));
  const token = await login(state.researcher);
  const { video } = await upload(token, 'Uploaded after the backup');
  const comment = await expectJson('POST', `/api/v1/videos/${state.videoId}/comments`, 201, { token, body: { text: 'Comment after the backup' } });
  state.afterBackup = { videoId: video.id, commentId: comment.comment.id };
  let deleted = '';
  if (!state.leaverDeleted) {
    // Only once: after the first restore the journal replay keeps it deleted.
    const leaverToken = await login(state.leaver);
    const { res } = await api('DELETE', '/api/v1/account', { token: leaverToken, body: { password: state.leaver.password, choice: 'withdraw' } });
    assert(res.status === 204, `DELETE /account of the second participant: ${res.status}`);
    state.leaverDeleted = true;
    deleted = `, account ${state.leaver.id} deleted`;
  }
  await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  console.log(`after the backup: video ${video.id}, comment ${comment.comment.id}${deleted}`);
}

async function verify() {
  const state = JSON.parse(await readFile(stateFile, 'utf8'));
  const researcherToken = await login(state.researcher);
  const participantToken = await login(state.participant);
  const actual = await snapshot(state, researcherToken, participantToken);
  assert(actual.videoSha256 === state.uploadedSha256, 'the restored video is not byte-for-byte the uploaded one');
  for (const key of ['video', 'videoSha256', 'thumbnailSha256', 'comments', 'progress']) sameJson(key, actual[key], state.expected[key]);
  // The account deleted after the backup stays deleted (journal replay): it
  // cannot sign in, and its withdrawn study rows are gone.
  const expectedTables = { ...state.expected.tables };
  if (state.leaverDeleted) {
    const { res } = await authApi('/api/v1/auth/login', { email: state.leaver.email, password: state.leaver.password });
    assert(res.status === 401, `the account deleted after the backup signs in again (${res.status}): the deletion journal was not replayed`);
    for (const table of ['users', 'interactions']) {
      expectedTables[table] = expectedTables[table].filter((row) => row.userId !== state.leaver.participantId);
    }
    assert(expectedTables.users.length === 1 && expectedTables.interactions.length === 5, 'unexpected expected tables');
  }
  for (const table of RESULT_TABLES) sameJson(`table ${table}`, actual.tables[table], expectedTables[table]);
  if (state.afterBackup) {
    const gone = await api('GET', `/api/v1/videos/${state.afterBackup.videoId}`, { token: researcherToken });
    assert(gone.res.status === 404, `the video uploaded after the backup is still there (${gone.res.status})`);
    assert(!actual.comments.some((comment) => comment.id === state.afterBackup.commentId), 'the comment written after the backup is still there');
  }
  const capabilities = await expectJson('GET', '/api/v1/capabilities', 200);
  assert(capabilities.privacy?.backupRetentionDays === state.retentionDays, 'capabilities.privacy.backupRetentionDays changed');
  console.log(`verified: accounts sign in, video ${state.videoId} byte-for-byte (${state.uploadedBytes} bytes) + thumbnail, `
    + `${actual.comments.length} comments, study tables ${RESULT_TABLES.map((t) => `${t}=${actual.tables[t].length}`).join(' ')}`
    + `${state.afterBackup ? ', post-backup changes gone' : ''}${state.leaverDeleted ? ', the account deleted after the backup still deleted' : ''}`);
}

({ seed, mutate, verify })[command]().catch((error) => {
  console.error(`backup-test-data ${command}: ${error.message}`);
  process.exit(1);
});
