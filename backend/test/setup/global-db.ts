// Vitest global setup: one migrated PostgreSQL template database per run.
//
// Server resolution, in order:
//   1. TEST_DATABASE_URL — any PostgreSQL 13+ server with the pg_trgm
//      extension available (the postgres images ship it; CI uses a service
//      container). The role needs CREATEDB; the URL's database (e.g.
//      `postgres`) is only used to issue CREATE/DROP DATABASE. Query
//      parameters (e.g. ?connection_limit=5) are carried to every test database.
//   2. Docker — starts (or reuses) the disposable `yeh-test-postgres` container
//      (the stack's pinned image from docker-compose.yml) on 127.0.0.1:55433
//      with tmpfs storage and durability off. It is left running for the
//      next run; `docker rm -f yeh-test-postgres` removes it.
//   3. Otherwise the run fails with instructions.
//
// The template is built with `prisma migrate deploy` (the committed history,
// exactly as production), then locked (IS_TEMPLATE, ALLOW_CONNECTIONS false)
// so no session can ever block `CREATE DATABASE … TEMPLATE`. file-db.ts clones
// it for every test file; teardown drops every database of the run.
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { TestProject } from 'vitest/node';
import {
  TEST_DATABASE_PREFIX,
  databaseUrl,
  dropDatabase,
  quoteIdentifier,
  withAdminClient,
} from './postgres.js';

const execFileAsync = promisify(execFile);

const CONTAINER = 'yeh-test-postgres';
const CONTAINER_PORT = 55433;
const CONTAINER_URL = `postgresql://yeh_test:yeh_test@127.0.0.1:${CONTAINER_PORT}/postgres`;
// Databases of runs that crashed before their teardown are swept after this.
const STALE_RUN_MS = 3 * 60 * 60 * 1000;

const backendRoot = resolve(import.meta.dirname, '../..');

// The stack's PostgreSQL image, pinned by digest in ONE place — the postgres
// service of docker-compose.yml (updated by Dependabot) — so the tests run on
// exactly what production runs. Only used when the container is created.
function stackPostgresImage(): string {
  const compose = readFileSync(resolve(backendRoot, '../docker-compose.yml'), 'utf8');
  const image = /^\s*image:\s*(postgres:[^\s#]+)/m.exec(compose)?.[1];
  if (!image) throw new Error('docker-compose.yml names no postgres image; set TEST_DATABASE_URL instead.');
  return image;
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function docker(args: string[]) {
  return spawnSync('docker', args, { encoding: 'utf8' });
}

function dockerAvailable(): boolean {
  const info = docker(['info', '--format', '{{.ServerVersion}}']);
  return !info.error && info.status === 0;
}

async function startTestContainer(): Promise<string> {
  const state = docker(['inspect', '--format', '{{.State.Running}}', CONTAINER]);
  if (state.status !== 0) {
    const run = docker([
      'run', '--detach', '--rm',
      '--name', CONTAINER,
      '--label', 'com.yourexperimenthub.purpose=backend-tests',
      '--publish', `127.0.0.1:${CONTAINER_PORT}:5432`,
      '--tmpfs', '/var/lib/postgresql/data',
      '--env', 'POSTGRES_USER=yeh_test',
      '--env', 'POSTGRES_PASSWORD=yeh_test',
      '--env', 'POSTGRES_DB=postgres',
      stackPostgresImage(),
      // Throwaway data: trade durability for speed. Parallel test files each
      // hold a small connection pool.
      '-c', 'fsync=off',
      '-c', 'synchronous_commit=off',
      '-c', 'full_page_writes=off',
      '-c', 'max_connections=500',
    ]);
    // A concurrent run may have created it first; reuse that one.
    if (run.status !== 0 && docker(['inspect', CONTAINER]).status !== 0) {
      throw new Error(
        `Could not start the ${CONTAINER} test database container:\n${run.stderr.trim()}\n` +
          `Is port ${CONTAINER_PORT} taken? Free it or set TEST_DATABASE_URL to another PostgreSQL server.`,
      );
    }
  } else if (state.stdout.trim() !== 'true') {
    docker(['start', CONTAINER]);
  }

  // -h 127.0.0.1: the image's init phase runs a socket-only temporary server
  // that would satisfy a socket check before the real server listens.
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const ready = docker(['exec', CONTAINER, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'yeh_test', '-d', 'postgres']);
    if (ready.status === 0) return CONTAINER_URL;
    await sleep(500);
  }
  throw new Error(`The ${CONTAINER} container did not become ready; inspect it with: docker logs ${CONTAINER}`);
}

async function resolveServer(): Promise<string> {
  const configured = process.env.TEST_DATABASE_URL?.trim();
  if (configured) return configured;
  if (dockerAvailable()) return startTestContainer();
  throw new Error(
    'The backend tests need PostgreSQL. Either start Docker (the harness then runs the disposable ' +
      `${CONTAINER} container on 127.0.0.1:${CONTAINER_PORT}) or set ` +
      'TEST_DATABASE_URL=postgresql://USER:PASSWORD@HOST:PORT/postgres (a role with CREATEDB).',
  );
}

async function waitForConnection(adminUrl: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await withAdminClient(adminUrl, (client) => client.$queryRawUnsafe('SELECT 1'));
      return;
    } catch (error) {
      lastError = error;
      await sleep(250);
    }
  }
  throw new Error(`Cannot connect to the test PostgreSQL server (${new URL(adminUrl).host}): ${String(lastError)}`);
}

export default async function setup(project: TestProject) {
  const adminUrl = await resolveServer();
  await waitForConnection(adminUrl);

  const runStartedAt = Date.now();
  const runId = `${runStartedAt.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const runPrefix = `${TEST_DATABASE_PREFIX}${runId}_`;
  const template = `${runPrefix}template`;
  const uploadDir = mkdtempSync(join(tmpdir(), 'yeh-backend-test-'));

  const dropRun = async (prefix: string) =>
    withAdminClient(adminUrl, async (client) => {
      const rows = await client.$queryRawUnsafe<Array<{ datname: string }>>(
        'SELECT datname FROM pg_database WHERE starts_with(datname, $1)',
        prefix,
      );
      for (const { datname } of rows) await dropDatabase(client, datname);
    });

  // Sweep databases left behind by runs that were killed before teardown.
  await withAdminClient(adminUrl, async (client) => {
    const rows = await client.$queryRawUnsafe<Array<{ datname: string }>>(
      'SELECT datname FROM pg_database WHERE starts_with(datname, $1)',
      TEST_DATABASE_PREFIX,
    );
    for (const { datname } of rows) {
      const stamp = Number.parseInt(datname.slice(TEST_DATABASE_PREFIX.length).split('_')[0] ?? '', 36);
      if (Number.isFinite(stamp) && runStartedAt - stamp > STALE_RUN_MS) await dropDatabase(client, datname);
    }
  });

  try {
    await withAdminClient(adminUrl, (client) => client.$executeRawUnsafe(`CREATE DATABASE ${quoteIdentifier(template)}`));
    const prismaBin = join(backendRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'prisma.cmd' : 'prisma');
    try {
      await execFileAsync(prismaBin, ['migrate', 'deploy'], {
        cwd: backendRoot,
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl(adminUrl, template),
          PRISMA_HIDE_UPDATE_MESSAGE: '1',
          CHECKPOINT_DISABLE: '1',
        },
        shell: process.platform === 'win32',
      });
    } catch (error) {
      const output = error as { stdout?: string; stderr?: string };
      throw new Error(`prisma migrate deploy failed on the test template:\n${output.stdout ?? ''}${output.stderr ?? ''}`);
    }
    await withAdminClient(adminUrl, (client) =>
      client.$executeRawUnsafe(`ALTER DATABASE ${quoteIdentifier(template)} WITH IS_TEMPLATE true ALLOW_CONNECTIONS false`),
    );
  } catch (error) {
    await dropRun(runPrefix).catch(() => {});
    rmSync(uploadDir, { recursive: true, force: true });
    throw error;
  }

  project.provide('testDatabase', { adminUrl, template, runPrefix, uploadDir });

  return async () => {
    try {
      await dropRun(runPrefix);
    } finally {
      rmSync(uploadDir, { recursive: true, force: true });
    }
  };
}
