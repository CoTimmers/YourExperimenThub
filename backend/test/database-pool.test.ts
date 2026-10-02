import { describe, expect, it } from 'vitest';

// The Prisma pool of one API process is DATABASE_POOL_SIZE connections
// (appended to DATABASE_URL as connection_limit in config.ts). Set before the
// application modules load. A TEST_DATABASE_URL that already carries
// connection_limit keeps its own value (explicit URL parameters win).
process.env.DATABASE_POOL_SIZE = '3';

describe('database connection pool', () => {
  it('passes DATABASE_POOL_SIZE to Prisma: concurrent queries never use more connections', async () => {
    const { config, withPoolParameters } = await import('../src/config.js');
    const { prisma } = await import('../src/lib/prisma.js');
    const limit = Number(new URL(config.DATABASE_URL).searchParams.get('connection_limit'));
    expect(limit).toBeGreaterThan(0);
    if (!new URL(process.env.DATABASE_URL!).searchParams.has('connection_limit')) expect(limit).toBe(3);
    expect(withPoolParameters(process.env.DATABASE_URL!, 3, 10)).toBe(config.DATABASE_URL);

    // Each query holds its connection for 150 ms; with 4 x limit of them in
    // flight, every connection the pool opens is busy at the same time.
    const rows = await Promise.all(
      Array.from({ length: limit * 4 }, () =>
        prisma.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS "pid", pg_sleep(0.15)::text AS "slept"`,
      ),
    );
    const backends = new Set(rows.map(([row]) => row!.pid));
    expect(backends.size).toBeGreaterThan(1);
    expect(backends.size).toBeLessThanOrEqual(limit);
  });
});
