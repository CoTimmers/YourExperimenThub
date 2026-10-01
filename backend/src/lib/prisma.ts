import { Prisma, PrismaClient } from '@prisma/client';
import { config } from '../config.js';

// One pool per API replica, sized explicitly (DATABASE_POOL_SIZE is appended
// to the URL as `connection_limit` in config.ts) instead of Prisma's
// CPU-count default, so replicas x pool size can be planned against
// PostgreSQL's max_connections.
export const prisma = new PrismaClient({ datasourceUrl: config.DATABASE_URL });

// Prisma error code P2002 = unique-constraint violation.
export function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2002');
}

/**
 * Takes the row lock of `table`.`id` for the rest of the transaction
 * (`SELECT … FOR UPDATE`). PostgreSQL runs transactions at READ COMMITTED:
 * every statement sees the rows committed when *it* starts, so a "count the
 * children, then store the count" or "read the state, then apply a delta"
 * sequence loses concurrent writes unless the writers serialize on a common
 * row first. Lock that row before the reads; concurrent transactions queue on
 * it and each subsequent statement sees the previous writer's commit.
 */
export async function lockRowForUpdate(
  tx: Prisma.TransactionClient,
  table: 'Video' | 'ResearchExperiment' | 'User',
  id: string,
): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id} FOR UPDATE`;
}
