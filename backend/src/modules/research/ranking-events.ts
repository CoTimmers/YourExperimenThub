import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Prisma, RankingReason } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { jsonArray, parseJsonArray } from './shared.js';

// Every Python ranking attempt (participant route or synthetic runner) leaves
// one owner-only row so researchers can see how often their pipeline actually
// ran versus fell back, and why.

export const RANKING_OUTCOMES = ['python', 'fallback'] as const;
export type RankingOutcome = typeof RANKING_OUTCOMES[number];

// `project_error` (contract P5): the researcher's Python project raised or
// returned an invalid mapping; `python` stays the success outcome for both
// function and project arms ("researcher code ran").
export const RANKING_FALLBACK_REASONS = ['', 'unavailable', 'unusable_result', 'capacity', 'stage_errors', 'project_error'] as const;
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

/** Owner payloads carry at most this many events (newest first). */
export const MAX_RANKING_EVENTS_IN_PAYLOAD = 5_000;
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

/** Bounded warnings of a client `warnings` JSON string ([] when unparsable). */
export function parseWarningsJson(value: string, context: { experimentId?: string } = {}): string[] {
  return boundedWarnings(parseJsonArray(value, { ...context, field: 'rankingEvents.warnings' }));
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
}

/** Persists one ranking event; never throws (a failed audit write must not fail the ranking). */
export async function recordRankingEvent(input: RankingEventInput, logger?: FastifyBaseLogger): Promise<void> {
  try {
    await prisma.researchExperimentRankingEvent.create({
      data: {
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
      },
    });
  } catch (err) {
    logger?.warn({ err, experimentId: input.experimentId }, 'failed to record ranking event');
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
    // JSON-encoded string array on the wire (the column is a jsonb array).
    warnings: JSON.stringify(boundedWarnings(jsonArray(row.warnings))),
    candidateCount: row.candidateCount,
    returnedCount: row.returnedCount,
    latencyMs: row.latencyMs,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
  };
}
