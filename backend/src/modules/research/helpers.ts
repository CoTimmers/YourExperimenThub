import type { Prisma } from '@prisma/client';
import { AppError, badRequest, forbidden } from '../../lib/errors.js';
import { decodeCursor, encodeCursor } from '../../lib/pagination.js';
import { prisma } from '../../lib/prisma.js';
import { parsePublishedAlgorithmSnapshots, publishedAlgorithmArmId } from './published-algorithms.js';
import {
  PythonRecommenderClientError,
  validatePythonFilter,
  type PythonFilterValidationResponse,
} from './python-filter-client.js';
import { parseJsonArray } from './shared.js';
import type { ExperimentDraftInput } from './schemas.js';


// Per-user (per-replica) route limits, enforced whenever app.ts registers
// @fastify/rate-limit (always outside NODE_ENV=test; tests opt in with
// buildApp({ rateLimit: true })). Expensive or side-effecting routes are
// stricter than the documented 60/min mutation default.
export function rateLimited(max: number, timeWindow: string) {
  return { config: { rateLimit: { max, timeWindow } } };
}
export const pythonValidationLimit = rateLimited(30, '1 minute');
export const participantRankingLimit = rateLimited(120, '1 minute');
export const invitationSendLimit = rateLimited(5, '1 hour');
export const invitationAcceptLimit = rateLimited(10, '1 minute');
export const syntheticStartLimit = rateLimited(3, '1 hour');
export const databaseSyncLimit = rateLimited(30, '1 minute');
export const experimentPatchLimit = rateLimited(60, '1 minute');
export const experimentDeleteLimit = rateLimited(30, '1 minute');
export const enrichmentLimit = rateLimited(30, '1 minute');
export const participantAssignmentLimit = rateLimited(30, '1 minute');
// Participants emit several events per watched video; keep headroom above the
// generic mutation budget without allowing floods.
export const participantInteractionLimit = rateLimited(120, '1 minute');
export const questionnaireLimit = rateLimited(10, '1 minute');

export function pythonServiceUnavailable(error: unknown, action: string): AppError {
  const reason = error instanceof PythonRecommenderClientError ? error.message : 'The Python service failed';
  return new AppError(
    503,
    'PYTHON_RECOMMENDER_UNAVAILABLE',
    `${action} could not be completed because the Python recommender service is unavailable. ${reason}`,
  );
}

export async function validateExperimentPythonComponents(experiment: ExperimentDraftInput): Promise<void> {
  // In project mode the custom arm runs in the sandbox executor and
  // `customAlgorithmCode` is ignored (contract P5); the filters still apply to
  // the other arms and are validated as before.
  const components = [
    ['pre', 'customPreFilterCode', experiment.customPreFilterCode],
    ['post', 'customPostFilterCode', experiment.customPostFilterCode],
    ['algorithm', 'customAlgorithmCode', experiment.customAlgorithmMode === 'project' ? '' : experiment.customAlgorithmCode],
  ] as const;
  const configured = components.filter(([, , source]) => source.trim());
  if (configured.length === 0) return;

  let responses: PythonFilterValidationResponse[];
  try {
    responses = await Promise.all(configured.map(([stage, , source]) =>
      validatePythonFilter({ stage, source, samples: [] }),
    ));
  } catch (error) {
    throw pythonServiceUnavailable(error, 'The experiment save');
  }

  for (let index = 0; index < configured.length; index += 1) {
    const [, field] = configured[index]!;
    const result = responses[index]!;
    if (!result.valid) throw badRequest(`${field}: ${result.error ?? 'Invalid Python implementation'}`);
  }
}

/** Keyset pagination on (updatedAt desc, id desc) shared by the experiment listings. */
export function updatedAtCursorWhere(rawCursor: string | undefined): Prisma.ResearchExperimentWhereInput {
  const cursor = decodeCursor(rawCursor);
  if (!cursor) return {};
  const updatedAt = new Date(cursor.v);
  if (Number.isNaN(updatedAt.getTime())) throw badRequest('Invalid cursor');
  return {
    OR: [
      { updatedAt: { lt: updatedAt } },
      { updatedAt, id: { lt: cursor.id } },
    ],
  };
}

export function pageOf<T extends { id: string; updatedAt: Date }>(rows: T[], limit: number): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  const nextCursor = rows.length > limit && last
    ? encodeCursor({ v: last.updatedAt.toISOString(), id: last.id })
    : null;
  return { items, nextCursor };
}

export function parseDate(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('Invalid timestamp');
  return date;
}

export function stringify(value: unknown): string {
  return JSON.stringify(value);
}

export async function invitedParticipantId(experimentId: string, accountId: string): Promise<string | null> {
  const invitation = await prisma.researchExperimentInvitation.findFirst({
    where: { experimentId, acceptedByUserId: accountId, acceptedAt: { not: null } },
    select: { participantId: true },
  });
  return invitation?.participantId ?? null;
}

export async function assertParticipantAccess(
  experiment: { id: string; ownerId: string; status: string; participantMode: string },
  account: { id: string; accountType: 'researcher' | 'participant' },
  claimedParticipantId?: string,
): Promise<void> {
  if (experiment.status !== 'published' && experiment.ownerId !== account.id) {
    throw forbidden('This experiment is not open to participants');
  }
  if (experiment.ownerId !== account.id && account.accountType !== 'participant') {
    throw forbidden('A participant account is required');
  }
  if (experiment.ownerId === account.id) return;
  if (experiment.participantMode === 'synthetic') {
    throw forbidden('This study is run with synthetic participants');
  }
  if (experiment.participantMode !== 'emailInvites') return;
  const participantId = await invitedParticipantId(experiment.id, account.id);
  if (!participantId || (claimedParticipantId && claimedParticipantId !== participantId)) {
    throw forbidden('Use the unique invitation link sent to your email address');
  }
}

export function configuredAlgorithmIds(experiment: {
  id: string;
  algorithms: string;
  customAlgorithmName: string;
  publishedAlgorithms: string;
}): string[] {
  const builtIns = parseJsonArray(experiment.algorithms, { experimentId: experiment.id, field: 'algorithms' })
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim());
  const published = parsePublishedAlgorithmSnapshots(experiment.publishedAlgorithms)
    .map((snapshot) => publishedAlgorithmArmId(snapshot.publicationId));
  const custom = experiment.customAlgorithmName.trim();
  return Array.from(new Set([...builtIns, ...published, ...(custom ? [custom] : [])]));
}

export async function boundParticipant(
  experiment: { id: string; ownerId: string; status: string; participantMode: string },
  account: { id: string; accountType: 'researcher' | 'participant' },
  claimedParticipantId: string,
) {
  await assertParticipantAccess(experiment, account, claimedParticipantId);
  const assignment = await prisma.researchExperimentUser.findUnique({
    where: {
      experimentId_accountId: {
        experimentId: experiment.id,
        accountId: account.id,
      },
    },
  });
  if (!assignment) throw forbidden('Request a participant assignment before submitting study data');
  if (assignment.participantId !== claimedParticipantId) {
    throw forbidden('The participant identifier does not belong to this account');
  }
  return assignment;
}
