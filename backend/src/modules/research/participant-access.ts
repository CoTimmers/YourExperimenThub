import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../../plugins/auth.js';
import { forbidden, notFound, unauthorized } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { completionExperimentSelect, videoProgress, type CompletionExperiment } from './completion.js';
import { participantIdDigest } from './identity-keys.js';
import { NOT_BOUND_MESSAGE } from './participant-binding.js';

// Who may see or take part in a study, and who a participant is (contracts
// C12 and C16). Identities are derived by the server: a client cannot pick
// another participant's id, rebind an imported row or use a guessed id as a
// credential.

/** One message for every "no access" answer, so codes and ids reveal nothing. */
export const STUDY_NOT_FOUND_MESSAGE = 'Experiment not found';

export const studyAccessSelect = {
  id: true,
  ownerId: true,
  status: true,
  participantMode: true,
} satisfies Prisma.ResearchExperimentSelect;

export interface StudyAccessExperiment {
  id: string;
  ownerId: string;
  status: string;
  participantMode: string;
}

export interface CurrentInvitation {
  participantId: string;
  email: string;
}

export interface StudyAccess {
  owner: boolean;
  /** The caller's current accepted invitation (email-invitation studies). */
  invitation: CurrentInvitation | null;
}

/**
 * The accepted invitation of `accountId`. Invitations exist only for emails on
 * the study's list: saving the list and issuing invitations delete the others
 * in the same transaction (contract C16).
 */
export function currentInvitation(experimentId: string, accountId: string): Promise<CurrentInvitation | null> {
  return prisma.researchExperimentInvitation.findFirst({
    where: { experimentId, acceptedByUserId: accountId, acceptedAt: { not: null } },
    orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
    select: { participantId: true, email: true },
  });
}

/**
 * Access rules: the owner always (drafts included); anyone else only for a
 * published study that is not synthetic and, for email-invitation studies,
 * with a current accepted invitation. Every refusal of those rules is the same
 * 404 as an unknown study (no existence oracle). With `participantAccount`,
 * a non-owner must also be signed in with a participant account (403).
 */
export async function resolveStudyAccess(
  experiment: StudyAccessExperiment,
  account: AuthUser | undefined,
  options: { participantAccount: boolean },
): Promise<StudyAccess> {
  if (account && account.id === experiment.ownerId) return { owner: true, invitation: null };
  if (experiment.status !== 'published' || experiment.participantMode === 'synthetic') {
    throw notFound(STUDY_NOT_FOUND_MESSAGE);
  }
  let invitation: CurrentInvitation | null = null;
  if (experiment.participantMode === 'emailInvites') {
    invitation = account ? await currentInvitation(experiment.id, account.id) : null;
    if (!invitation) throw notFound(STUDY_NOT_FOUND_MESSAGE);
  }
  if (options.participantAccount) {
    if (!account) throw unauthorized();
    if (account.accountType !== 'participant') throw forbidden('A participant account is required');
  }
  return { owner: false, invitation };
}

/**
 * Open-code identity: one stable id per account and study, never chosen by the
 * client. A keyed digest: knowing the account id does not give the study id.
 */
export function derivedParticipantId(experimentId: string, accountId: string): string {
  return `p-${participantIdDigest('account', experimentId, accountId)}`;
}

export const participantUserSelect = {
  participantId: true,
  externalId: true,
  accountId: true,
  source: true,
  algorithmId: true,
  assignmentSource: true,
} satisfies Prisma.ResearchExperimentUserSelect;
export type ParticipantUser = Prisma.ResearchExperimentUserGetPayload<{ select: typeof participantUserSelect }>;

/** The caller's participant row of the study, or null before they joined. */
export function boundParticipantRow(experimentId: string, accountId: string): Promise<ParticipantUser | null> {
  return prisma.researchExperimentUser.findUnique({
    where: { experimentId_accountId: { experimentId, accountId } },
    select: participantUserSelect,
  });
}

/**
 * Access check plus binding: the caller must have joined the study and act
 * under the participant id the server gave them. Read without a lock: the
 * write that follows re-checks the binding in its own transaction
 * (participant-binding.ts).
 */
export async function boundParticipant(
  experiment: StudyAccessExperiment,
  account: AuthUser,
  claimedParticipantId: string,
): Promise<{ assignment: ParticipantUser; access: StudyAccess }> {
  const access = await resolveStudyAccess(experiment, account, { participantAccount: true });
  const assignment = await boundParticipantRow(experiment.id, account.id);
  if (!assignment) throw forbidden(NOT_BOUND_MESSAGE);
  if (assignment.participantId !== claimedParticipantId) {
    throw forbidden('The participant identifier does not belong to this account');
  }
  return { assignment, access };
}

// ---- progress (C12) -----------------------------------------------------------

export interface ParticipantProgress {
  completedVideoIds: string[];
  completedVideoCount: number;
  /** Videos the participant reported unavailable (and did not complete): resolved, never offered again. */
  skippedVideoIds: string[];
  skippedVideoCount: number;
  videoPhaseComplete: boolean;
  questionnaireSubmitted: boolean;
  completed: boolean;
}

export const EMPTY_PROGRESS: ParticipantProgress = {
  completedVideoIds: [],
  completedVideoCount: 0,
  skippedVideoIds: [],
  skippedVideoCount: 0,
  videoPhaseComplete: false,
  questionnaireSubmitted: false,
  completed: false,
};

/** Experiment columns progress needs: the completion rule's plus the study length and end form. */
export const progressExperimentSelect = {
  ...completionExperimentSelect,
  interactionDepth: true,
  endFormEnabled: true,
} satisfies Prisma.ResearchExperimentSelect;

/**
 * Server-side progress, the source of truth for resuming a study (C12). A
 * video counts once its required step was recorded, a video reported
 * unavailable is skipped, and the video phase ends at the target of
 * completion.ts (skips count toward it only within a small allowance).
 */
export async function participantProgress(
  experiment: CompletionExperiment & { interactionDepth: number; endFormEnabled: boolean },
  participantId: string,
): Promise<ParticipantProgress> {
  const [videos, submitted, questionCount] = await Promise.all([
    videoProgress(experiment, participantId),
    prisma.researchExperimentQuestionnaireResponse.findFirst({
      where: { experimentId: experiment.id, participantId },
      select: { questionId: true },
    }),
    experiment.endFormEnabled
      ? prisma.researchExperimentFeedbackQuestion.count({ where: { experimentId: experiment.id } })
      : Promise.resolve(0),
  ]);
  const questionnaireSubmitted = submitted !== null;
  const questionnaireRequired = experiment.endFormEnabled && questionCount > 0;
  return {
    completedVideoIds: videos.completedVideoIds,
    completedVideoCount: videos.completedVideoIds.length,
    skippedVideoIds: videos.skippedVideoIds,
    skippedVideoCount: videos.skippedVideoIds.length,
    videoPhaseComplete: videos.videoPhaseComplete,
    questionnaireSubmitted,
    completed: videos.videoPhaseComplete && (questionnaireSubmitted || !questionnaireRequired),
  };
}
