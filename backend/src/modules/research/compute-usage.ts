import type { FastifyBaseLogger } from 'fastify';
import { config } from '../../config.js';
import { AppError } from '../../lib/errors.js';
import { isUniqueConstraintError, prisma } from '../../lib/prisma.js';

// Daily CPU budget per researcher (contract P3): validations, fits, builds and
// synthetic project ranking are charged; participant ranking never is. One
// row per researcher and UTC day, incremented atomically so several API
// replicas can charge concurrently.

export const COMPUTE_QUOTA_EXCEEDED_CODE = 'COMPUTE_QUOTA_EXCEEDED';
/** A build's CPU time is unknown to the API; every started build is charged this flat amount. */
export const BUILD_COMPUTE_CHARGE_MS = 120_000;

export function utcDay(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function dailyComputeBudgetMs(): number {
  return config.RESEARCH_DAILY_COMPUTE_SECONDS * 1_000;
}

export async function computeMsUsedToday(ownerId: string): Promise<number> {
  const row = await prisma.researchComputeUsage.findUnique({
    where: { ownerId_day: { ownerId, day: utcDay() } },
    select: { cpuMs: true },
  });
  return row?.cpuMs ?? 0;
}

export async function computeSecondsUsedToday(ownerId: string): Promise<number> {
  return Math.floor((await computeMsUsedToday(ownerId)) / 1_000);
}

export function computeQuotaExceeded(usedMs: number): AppError {
  return new AppError(
    409,
    COMPUTE_QUOTA_EXCEEDED_CODE,
    `Your daily compute budget of ${config.RESEARCH_DAILY_COMPUTE_SECONDS.toLocaleString()} CPU-seconds is used up `
    + `(${Math.floor(usedMs / 1_000).toLocaleString()} s used today, UTC). It resets at midnight UTC.`,
  );
}

/** Throws `409 COMPUTE_QUOTA_EXCEEDED` when today's budget is spent. Returns the used milliseconds otherwise. */
export async function assertComputeBudget(ownerId: string): Promise<number> {
  const usedMs = await computeMsUsedToday(ownerId);
  if (usedMs >= dailyComputeBudgetMs()) throw computeQuotaExceeded(usedMs);
  return usedMs;
}

/** Adds CPU milliseconds to today's usage; never throws (a failed charge must not fail the operation). */
export async function recordComputeUsage(ownerId: string, cpuMs: number, logger?: FastifyBaseLogger): Promise<void> {
  const amount = Math.max(0, Math.floor(Number.isFinite(cpuMs) ? cpuMs : 0));
  if (amount === 0) return;
  const day = utcDay();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await prisma.researchComputeUsage.upsert({
        where: { ownerId_day: { ownerId, day } },
        create: { ownerId, day, cpuMs: amount },
        update: { cpuMs: { increment: amount } },
      });
      return;
    } catch (error) {
      // Two replicas creating the day's row at once: the loser retries as an increment.
      if (isUniqueConstraintError(error) && attempt === 0) continue;
      logger?.warn({ err: error, ownerId }, 'failed to record compute usage');
      return;
    }
  }
}
