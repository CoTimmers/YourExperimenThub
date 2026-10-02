import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';

// Which rows are a synthetic run's results (contract C17): the participant
// rows with source `synthetic` and their non-imported interactions and
// questionnaire answers — never a row selected by id prefix, which could match
// researcher imports named `synthetic-…`. The runner writes a persona run's
// participant row, interactions and answers in one transaction.

/** Arm index of persona `personaIndex`, run `runIndex` (both 0-based): the persona × run design stays balanced. */
export function syntheticArmIndex(personaIndex: number, runIndex: number, armCount: number): number {
  return (personaIndex + runIndex) % armCount;
}

/** The participant id of one persona run. */
export function syntheticParticipantId(personaId: string, run: number): string {
  return `synthetic-${personaId}-run-${run}`;
}

export interface DeletedSyntheticResults {
  users: number;
  interactions: number;
  questionnaireResponses: number;
  syntheticLlmCalls: number;
  rankingEvents: number;
}

/**
 * Deletes every synthetic result of an experiment: the synthetic participant
 * rows, their non-imported interactions and answers, the LLM audit rows and
 * the synthetic ranking events. Human participants, researcher imports and
 * participant ranking events are never touched.
 */
export async function deleteSyntheticResults(tx: Prisma.TransactionClient, experimentId: string): Promise<DeletedSyntheticResults> {
  const interactions = await tx.$executeRaw`
    DELETE FROM "ResearchExperimentInteraction" AS i
    WHERE i."experimentId" = ${experimentId}
      AND i."source" <> 'imported'
      AND i."participantId" IN (
        SELECT u."participantId" FROM "ResearchExperimentUser" AS u
        WHERE u."experimentId" = ${experimentId} AND u."source" = 'synthetic'
      )`;
  const questionnaireResponses = await tx.$executeRaw`
    DELETE FROM "ResearchExperimentQuestionnaireResponse" AS r
    WHERE r."experimentId" = ${experimentId}
      AND r."participantId" IN (
        SELECT u."participantId" FROM "ResearchExperimentUser" AS u
        WHERE u."experimentId" = ${experimentId} AND u."source" = 'synthetic'
      )`;
  const users = await tx.researchExperimentUser.deleteMany({ where: { experimentId, source: 'synthetic' } });
  const syntheticLlmCalls = await tx.researchExperimentSyntheticLlmCall.deleteMany({ where: { experimentId } });
  const rankingEvents = await tx.researchExperimentRankingEvent.deleteMany({ where: { experimentId, source: 'synthetic' } });
  return {
    users: users.count,
    interactions,
    questionnaireResponses,
    syntheticLlmCalls: syntheticLlmCalls.count,
    rankingEvents: rankingEvents.count,
  };
}

/** True when a previous run left results a new run would replace. */
export async function syntheticResultsExist(experimentId: string): Promise<boolean> {
  const row = await prisma.researchExperimentUser.findFirst({
    where: { experimentId, source: 'synthetic' },
    select: { participantId: true },
  });
  return row !== null;
}

/**
 * Persona runs whose participant id is taken by a non-synthetic participant
 * row (an import): the run would fail when persisting, so the start refuses.
 */
export async function syntheticIdCollisions(
  experimentId: string,
  personas: ReadonlyArray<{ id: string; runCount: number }>,
): Promise<string[]> {
  const ids = personas.flatMap((persona) =>
    Array.from({ length: persona.runCount }, (_, index) => syntheticParticipantId(persona.id, index + 1)));
  if (ids.length === 0) return [];
  const rows = await prisma.researchExperimentUser.findMany({
    where: { experimentId, participantId: { in: ids }, source: { not: 'synthetic' } },
    select: { participantId: true },
    orderBy: { participantId: 'asc' },
  });
  return rows.map((row) => row.participantId);
}
