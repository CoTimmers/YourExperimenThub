// Shared helpers for the PostgreSQL test harness (global-db.ts, file-db.ts).
import { PrismaClient } from '@prisma/client';

/** Every database the harness creates starts with this prefix. */
export const TEST_DATABASE_PREFIX = 'yeh_test_';

export interface TestDatabaseContext {
  /** Server URL whose database is only used to CREATE/DROP test databases. */
  adminUrl: string;
  /** Migrated template database of this run (never connected to after setup). */
  template: string;
  /** Name prefix shared by every database of this run. */
  runPrefix: string;
  uploadDir: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabase: TestDatabaseContext;
  }
}

/** `url` pointing at `database` instead; credentials and query parameters are kept. */
export function databaseUrl(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

/** Harness-generated names only: lowercase ASCII, digits and underscores. */
export function quoteIdentifier(name: string): string {
  if (!/^[a-z0-9_]{1,63}$/.test(name)) throw new Error(`Unexpected test database name: ${name}`);
  return `"${name}"`;
}

/** Runs `task` with a short-lived client on the admin database. */
export async function withAdminClient<T>(adminUrl: string, task: (client: PrismaClient) => Promise<T>): Promise<T> {
  const client = new PrismaClient({ datasourceUrl: adminUrl });
  try {
    return await task(client);
  } finally {
    await client.$disconnect();
  }
}

/** Drops a harness database, terminating any session still attached to it. */
export async function dropDatabase(client: PrismaClient, name: string): Promise<void> {
  const quoted = quoteIdentifier(name);
  // A template database cannot be dropped until it is an ordinary one again.
  await client.$executeRawUnsafe(`ALTER DATABASE ${quoted} WITH IS_TEMPLATE false ALLOW_CONNECTIONS true`).catch(() => {});
  await client.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${quoted} WITH (FORCE)`);
}
