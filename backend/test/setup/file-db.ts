// Runs before each test file's imports: clone the run's migrated template into
// a private PostgreSQL database and point Prisma at it, so test files never
// share rows and can run in parallel. Tests that mock ../src/lib/prisma.js are
// unaffected. The database is dropped when the file finishes (global teardown
// sweeps anything left behind).
import { randomUUID } from 'node:crypto';
import { afterAll, inject } from 'vitest';
import { databaseUrl, dropDatabase, quoteIdentifier, withAdminClient } from './postgres.js';

const { adminUrl, template, runPrefix, uploadDir } = inject('testDatabase');
const database = `${runPrefix}${randomUUID().replaceAll('-', '')}`;

await withAdminClient(adminUrl, (client) =>
  client.$executeRawUnsafe(`CREATE DATABASE ${quoteIdentifier(database)} TEMPLATE ${quoteIdentifier(template)}`),
);
process.env.DATABASE_URL = databaseUrl(adminUrl, database);
process.env.UPLOAD_DIR ??= uploadDir;
// Uploads are off by default (VIDEO_UPLOADS_ENABLED); most suites upload
// fixtures through POST /videos, so they run with uploads on. The default
// and the disabled server are covered by uploads-disabled.test.ts, which
// removes the variable before it imports the app.
process.env.VIDEO_UPLOADS_ENABLED ??= 'true';

// Registered first, so it runs after every afterAll of the test file itself
// (vitest's default "stack" hook order).
afterAll(async () => {
  // Close this file's application client first (a no-op when the file never
  // queried, or mocked the module) so the drop does not cut live sessions.
  try {
    const { prisma } = await import('../../src/lib/prisma.js');
    await prisma?.$disconnect?.();
  } catch {
    // The module may be mocked without a Prisma client.
  }
  await withAdminClient(adminUrl, (client) => dropDatabase(client, database));
});
