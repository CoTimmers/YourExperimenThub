import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Prisma, RankingReason } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { lockParticipantBinding } from './participant-binding.js';
import { jsonStrings } from './shared.js';

// Every Python ranking attempt (participant route or synthetic runner) leaves
// one owner-only row so researchers can see how often their pipeline actually
// ran versus fell back, and why.

export const RANKING_OUTCOMES = ['python', 'fallback'] as const;
export type RankingOutcome = typeof RANKING_OUTCOMES[number];

// `project_error` (contract P5): the researcher's Python project raised or
// returned an invalid mapping; `python` stays the success outcome for both
// function and project arms ("researcher code ran"). `no_candidates` (C13):
// nothing eligible was left to rank, the participant received an empty slate.
export const RANKING_FALLBACK_REASONS = [
  '',
  'unavailable',
  'unusable_result',
  'capacity',
  'stage_errors',
  'project_error',
  'no_candidates',
] as const;
export type RankingFallbackReason = typeof RANKING_FALLBACK_REASONS[number];

// The database enum names the empty reason `none` (stored as the label '').
export function rankingReasonColumn(reason: RankingFallbackReason): RankingReason {
  return reason === '' ? 'none' : reason;
}

export function rankingReasonWire(reason: RankingReason): RankingFallbackReason {
  return reason === 'none' ? '' : reason;
}

export const RANKING_EVENT_SOURCES = ['participant', 'synthetic'] as const;
export type RankingEventSource = typeof RANKING_EVENT_SOURCES[number];

export const MAX_RANKING_EVENT_WARNINGS = 20;
export const MAX_RANKING_EVENT_WARNING_LENGTH = 500;
/** Upper bound of the JSON-encoded `warnings` column/payload string. */
export const MAX_RANKING_EVENT_WARNINGS_JSON_LENGTH = 12_000;

// The recommender reports fail-open custom stages as
// 'Custom <stage> "<name>" failed for N candidate(s); those candidates were …'.
const STAGE_ERROR_WARNING = /failed for \d+ candidate\(s\)/i;

export type RankingEventRow = Prisma.ResearchExperimentRankingEventGetPayload<{}>;

/**
 * Warnings within the documented bounds. U+0000 (possible in service error
 * text, not storable in jsonb) becomes U+FFFD.
 */
export function boundedWarnings(warnings: readonly unknown[] | undefined): string[] {
  return (warnings ?? [])
    .filter((warning): warning is string => typeof warning === 'string' && warning.trim().length > 0)
    .slice(0, MAX_RANKING_EVENT_WARNINGS)
    .map((warning) => warning.slice(0, MAX_RANKING_EVENT_WARNING_LENGTH).replaceAll('\u0000', '\uFFFD'));
}

/** A successful Python ranking whose custom stages failed for some rows is `python` + `stage_errors`. */
export function pythonOutcomeReason(warnings: readonly string[] | undefined): RankingFallbackReason {
  return (warnings ?? []).some((warning) => STAGE_ERROR_WARNING.test(warning)) ? 'stage_errors' : '';
}

export interface RankingEventInput {
  experimentId: string;
  participantId: string;
  algorithmId: string;
  outcome: RankingOutcome;
  reason: RankingFallbackReason;
  warnings?: readonly string[];
  candidateCount: number;
  returnedCount: number;
  latencyMs: number;
  source: RankingEventSource;
  /** Slate id returned to the client (the impressions' recommendationSetId). */
  slateId?: string;
}

/**
 * Persists one ranking event. A participant's event (`binding`: the account
 * the participant id is bound to) is written only while that binding exists,
 * checked in the same transaction (participant-binding.ts): false when the
 * participation was withdrawn or anonymized while the ranking ran — nothing
 * is written and the caller refuses the request. Otherwise true; a failed
 * write is logged, never thrown (a failed audit write must not fail the
 * ranking).
 */
export async function recordRankingEvent(
  input: RankingEventInput,
  logger?: FastifyBaseLogger,
  binding?: { accountId: string },
): Promise<boolean> {
  const data = {
    id: `rank-${randomUUID()}`,
    experimentId: input.experimentId,
    participantId: input.participantId.slice(0, 500),
    algorithmId: input.algorithmId.slice(0, 160),
    outcome: input.outcome,
    reason: rankingReasonColumn(input.reason),
    warnings: boundedWarnings(input.warnings),
    candidateCount: Math.max(0, Math.floor(input.candidateCount)),
    returnedCount: Math.max(0, Math.floor(input.returnedCount)),
    latencyMs: Math.max(0, Math.floor(input.latencyMs)),
    source: input.source,
    slateId: (input.slateId ?? '').slice(0, 240),
  };
  try {
    if (!binding) {
      await prisma.researchExperimentRankingEvent.create({ data });
      return true;
    }
    return await prisma.$transaction(async (tx) => {
      if (!(await lockParticipantBinding(tx, input.experimentId, input.participantId, binding.accountId))) return false;
      await tx.researchExperimentRankingEvent.create({ data });
      return true;
    }, SHORT_TRANSACTION);
  } catch (err) {
    logger?.warn({ err, experimentId: input.experimentId }, 'failed to record ranking event');
    return true;
  }
}

export function toRankingEventPayload(row: RankingEventRow) {
  return {
    id: row.id,
    experimentId: row.experimentId,
    participantId: row.participantId,
    algorithmId: row.algorithmId,
    outcome: row.outcome,
    reason: rankingReasonWire(row.reason),
    // JSON-encoded string array on the wire (the column is a jsonb array of
    // strings, bounded when written).
    warnings: JSON.stringify(jsonStrings(row.warnings)),
    candidateCount: row.candidateCount,
    returnedCount: row.returnedCount,
    latencyMs: row.latencyMs,
    source: row.source,
    slateId: row.slateId,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---- owner summary (GET …/ranking-summary) -----------------------------------

export interface RankingSummaryGroup {
  algorithmId: string;
  source: RankingEventSource;
  outcome: RankingOutcome;
  reason: RankingFallbackReason;
  count: number;
  /** Events of the group whose warnings list is not empty. */
  withWarnings: number;
  /** Sum of the group's latencyMs. */
  latencyMsTotal: number;
}

export interface RankingSummary {
  total: number;
  firstAt: string | null;
  lastAt: string | null;
  groups: RankingSummaryGroup[];
  topWarnings: Array<{ message: string; count: number }>;
}

/** The dashboard lists this many of the most frequent warning texts. */
export const RANKING_SUMMARY_TOP_WARNINGS = 5;

function compareCodepoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Every ranking event of an experiment aggregated in SQL (no row limit): one
 * group per (arm, source, outcome, reason), the time range and the most
 * frequent warning texts. Both statements read the experiment's rows (an
 * index scan on experimentId, or a sequential scan when the experiment holds
 * most of the table); EXPLAIN on 200 000 events showed no index would avoid
 * reading every row the aggregate needs (about 50 ms for 120 000 events).
 */
export async function rankingEventSummary(experimentId: string): Promise<RankingSummary> {
  const [groups, warnings] = await Promise.all([
    prisma.$queryRaw<Array<{
      algorithmId: string;
      source: string;
      outcome: string;
      reason: string;
      count: number;
      withWarnings: number;
      latencyMsTotal: bigint | number;
      firstAt: Date;
      lastAt: Date;
    }>>`
      SELECT
        "algorithmId",
        "source"::text AS "source",
        "outcome"::text AS "outcome",
        "reason"::text AS "reason",
        COUNT(*)::int AS "count",
        COUNT(*) FILTER (
          WHERE CASE WHEN jsonb_typeof("warnings") = 'array' THEN jsonb_array_length("warnings") ELSE 0 END > 0
        )::int AS "withWarnings",
        COALESCE(SUM("latencyMs"), 0)::bigint AS "latencyMsTotal",
        MIN("createdAt") AS "firstAt",
        MAX("createdAt") AS "lastAt"
      FROM "ResearchExperimentRankingEvent"
      WHERE "experimentId" = ${experimentId}
      GROUP BY "algorithmId", "source", "outcome", "reason"`,
    prisma.$queryRaw<Array<{ message: string; count: number }>>`
      SELECT btrim(w."value") AS "message", COUNT(*)::int AS "count"
      FROM "ResearchExperimentRankingEvent" e
      CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(e."warnings") = 'array' THEN e."warnings" ELSE '[]'::jsonb END
      ) AS w("value")
      -- Events without warnings (most of them) never reach the lateral join;
      -- this also keeps the planner's row estimate (and JIT) in check.
      WHERE e."experimentId" = ${experimentId} AND e."warnings" <> '[]'::jsonb AND btrim(w."value") <> ''
      GROUP BY btrim(w."value")
      ORDER BY COUNT(*) DESC, btrim(w."value") COLLATE "C" ASC
      LIMIT ${RANKING_SUMMARY_TOP_WARNINGS}`,
  ]);

  let firstAt: Date | null = null;
  let lastAt: Date | null = null;
  let total = 0;
  const summaryGroups: RankingSummaryGroup[] = groups.map((group) => {
    total += group.count;
    if (!firstAt || group.firstAt < firstAt) firstAt = group.firstAt;
    if (!lastAt || group.lastAt > lastAt) lastAt = group.lastAt;
    return {
      algorithmId: group.algorithmId,
      source: group.source as RankingEventSource,
      outcome: group.outcome as RankingOutcome,
      // The enum label of `none` is '' (the wire value).
      reason: group.reason as RankingFallbackReason,
      count: group.count,
      withWarnings: group.withWarnings,
      latencyMsTotal: Number(group.latencyMsTotal),
    };
  });
  summaryGroups.sort((left, right) =>
    compareCodepoints(left.algorithmId, right.algorithmId)
    || compareCodepoints(left.source, right.source)
    || compareCodepoints(left.outcome, right.outcome)
    || compareCodepoints(left.reason, right.reason));
  return {
    total,
    firstAt: firstAt ? (firstAt as Date).toISOString() : null,
    lastAt: lastAt ? (lastAt as Date).toISOString() : null,
    groups: summaryGroups,
    topWarnings: warnings.map((warning) => ({ message: warning.message, count: warning.count })),
  };
}
