/**
 * Bounds of a short interactive transaction: wait at most 5 s for a pool
 * connection and hold it at most 15 s. Every interactive transaction states
 * its bounds explicitly (long ones, e.g. a study save, pass their own).
 */
export const SHORT_TRANSACTION = { maxWait: 5_000, timeout: 15_000 } as const;
