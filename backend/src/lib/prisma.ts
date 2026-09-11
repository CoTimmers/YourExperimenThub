import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();

// Prisma error code P2002 = unique-constraint violation.
export function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2002');
}
