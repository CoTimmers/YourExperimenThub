import { Prisma, PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();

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
  table: 'Video' | 'ResearchExperiment',
  id: string,
): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id} FOR UPDATE`;
}
