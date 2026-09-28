import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { requireParticipantOrOwner } from '../../lib/authz.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { isUniqueConstraintError, lockRowForUpdate, prisma } from '../../lib/prisma.js';
import {
  fallbackExperimentRanking,
  intersectExperimentCandidateIds,
  sanitizePythonRanking,
} from './experiment-ranking.js';
import { invitationTokenHash, isInvitationExpired } from './invitations.js';
import { parsePublishedAlgorithmSnapshots, publishedAlgorithmArmId } from './published-algorithms.js';
import { PARTICIPANT_PYTHON_SLOT_WAIT_MS, acquirePythonRankingSlot } from './python-capacity.js';
import { parseStoredProjectFiles } from './project-files.js';
import { rankProjectArm, type ProjectRankFailureReason } from './project-ranking.js';
import {
  MAX_EXPERIMENT_RANK_INTERACTIONS,
  isRecommenderBusyError,
  rankExperimentWithPython,
} from './python-filter-client.js';
import { pythonOutcomeReason, recordRankingEvent, type RankingEventInput } from './ranking-events.js';
import {
  AcceptInvitationSchema,
  CodeParam,
  IdParam,
  ParticipantAssignmentSchema,
  ParticipantExperimentRankSchema,
  ParticipantInteractionSchema,
  QuestionnaireSubmissionSchema,
} from './schemas.js';
import {
  includeDatabase,
  normalizeRecommendedVideoIds,
  toParticipantDatabase,
  toParticipantDraft,
  toPythonExperimentInteraction,
} from './serializers.js';
import {
  PYTHON_POST_FILTER_METHODS,
  PYTHON_PRE_FILTER_METHODS,
  parseStoredMethods,
  toPythonCandidate,
} from './shared.js';
import {
  assertParticipantAccess,
  boundParticipant,
  configuredAlgorithmIds,
  invitationAcceptLimit,
  participantAssignmentLimit,
  participantInteractionLimit,
  participantRankingLimit,
  questionnaireLimit,
} from './helpers.js';

// Participant-facing study access, assignment, ranking, interaction and
// questionnaire submission, plus invitation acceptance.

// Participant warnings stay generic: researcher error text is owner-only.
const PROJECT_FALLBACK_WARNINGS: Record<ProjectRankFailureReason, string> = {
  unavailable: 'Python ranking was unavailable; the dataset order was used.',
  capacity: 'Python ranking is busy; the dataset order was used.',
  project_error: 'Python ranking failed; the dataset order was used.',
};

export default async function participantRoutes(app: FastifyInstance) {
  app.get('/research/experiments/code/:code', { preHandler: [app.optionalAuth] }, async (req) => {
    const { code } = CodeParam.parse(req.params);
    const row = await prisma.researchExperiment.findFirst({
      where: { code: code.toUpperCase(), status: 'published' },
      include: includeDatabase,
    });
    if (!row) throw notFound('Experiment not found');
    if (row.participantMode !== 'openCode') {
      if (!req.user) throw forbidden('This study requires a unique invitation link');
      await assertParticipantAccess(row, req.user);
    }
    return { experiment: toParticipantDraft(row), database: toParticipantDatabase(row) };
  });
  app.post(
    '/research/experiments/:id/assignment',
    { ...participantAssignmentLimit, preHandler: [app.authenticate], bodyLimit: 64 * 1024 },
    async (req) => {
      const { id } = IdParam.parse(req.params);
      const body = ParticipantAssignmentSchema.parse(req.body);
      const experiment = await prisma.researchExperiment.findUnique({
        where: { id },
        select: {
          id: true,
          ownerId: true,
          status: true,
          participantMode: true,
          experimentPurpose: true,
          algorithms: true,
          publishedAlgorithms: true,
          customAlgorithmName: true,
          algorithmAssignmentMode: true,
        },
      });
      if (!experiment) throw notFound('Experiment not found');
      requireParticipantOrOwner(req, experiment.ownerId);
      await assertParticipantAccess(experiment, req.user!, body.participantId);

      const algorithmIds = experiment.experimentPurpose === 'training'
        ? ['data-collection']
        : configuredAlgorithmIds(experiment);
      if (algorithmIds.length === 0) throw badRequest('This experiment has no configured algorithm arms');

      const assign = async () => prisma.$transaction(async (tx) => {
        // Joins of one experiment serialize on its row: participantCount below
        // is recounted from the bound rows, and under READ COMMITTED two
        // concurrent joins would otherwise each miss the other's new row.
        await lockRowForUpdate(tx, 'ResearchExperiment', id);
        const alreadyBound = await tx.researchExperimentUser.findUnique({
          where: {
            experimentId_accountId: {
              experimentId: id,
              accountId: req.user!.id,
            },
          },
        });
        if (alreadyBound) {
          if (alreadyBound.participantId !== body.participantId) {
            throw forbidden('This account is already bound to a different participant identifier');
          }
          const updated = await tx.researchExperimentUser.update({
            where: {
              experimentId_participantId: {
                experimentId: id,
                participantId: alreadyBound.participantId,
              },
            },
            data: { profile: body.profile, contactAgain: body.contactAgain },
          });
          return updated;
        }

        const claimed = await tx.researchExperimentUser.findUnique({
          where: {
            experimentId_participantId: {
              experimentId: id,
              participantId: body.participantId,
            },
          },
        });
        if (claimed?.accountId && claimed.accountId !== req.user!.id) {
          throw conflict('That participant identifier is already bound to another account');
        }

        let algorithmId: string;
        let assignmentSource: string;
        if (experiment.algorithmAssignmentMode === 'manual') {
          if (!claimed?.algorithmId || !algorithmIds.includes(claimed.algorithmId)) {
            throw badRequest('No valid manual algorithm assignment exists for this participant');
          }
          algorithmId = claimed.algorithmId;
          assignmentSource = 'manual';
        } else if (algorithmIds.length === 1) {
          algorithmId = algorithmIds[0]!;
          assignmentSource = 'single';
        } else {
          const counter = await tx.researchExperiment.update({
            where: { id },
            data: { nextAssignmentIndex: { increment: 1 } },
            select: { nextAssignmentIndex: true },
          });
          algorithmId = algorithmIds[(counter.nextAssignmentIndex - 1) % algorithmIds.length]!;
          assignmentSource = 'roundRobin';
        }

        const joinedAt = new Date().toISOString();
        const assignment = claimed
          ? await tx.researchExperimentUser.update({
              where: {
                experimentId_participantId: {
                  experimentId: id,
                  participantId: body.participantId,
                },
              },
              data: {
                accountId: req.user!.id,
                profile: body.profile,
                contactAgain: body.contactAgain,
                algorithmId,
                assignmentSource,
                joinedAt: claimed.joinedAt || joinedAt,
              },
            })
          : await tx.researchExperimentUser.create({
              data: {
                experimentId: id,
                participantId: body.participantId,
                accountId: req.user!.id,
                source: 'open',
                profile: body.profile,
                contactAgain: body.contactAgain,
                algorithmId,
                assignmentSource,
                joinedAt,
              },
            });
        const participantCount = await tx.researchExperimentUser.count({
          where: {
            experimentId: id,
            accountId: { not: null },
            NOT: { accountId: experiment.ownerId },
          },
        });
        await tx.researchExperiment.update({ where: { id }, data: { participantCount } });
        return assignment;
      });

      let assignment;
      try {
        assignment = await assign();
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        assignment = await prisma.researchExperimentUser.findUnique({
          where: {
            experimentId_accountId: {
              experimentId: id,
              accountId: req.user!.id,
            },
          },
        });
        if (!assignment || assignment.participantId !== body.participantId) {
          throw conflict('Participant assignment was claimed concurrently; retry with a fresh study session');
        }
      }
      return {
        participantId: assignment.participantId,
        algorithmId: assignment.algorithmId,
        assignmentSource: assignment.assignmentSource,
      };
    },
  );
  app.post(
    '/research/experiments/code/:code/rank',
    { ...participantRankingLimit, preHandler: [app.authenticate], bodyLimit: 512 * 1024 },
    async (req) => {
      const { code } = CodeParam.parse(req.params);
      const body = ParticipantExperimentRankSchema.parse(req.body);
      const experiment = await prisma.researchExperiment.findFirst({
        where: {
          code: code.toUpperCase(),
          OR: [{ status: 'published' }, { ownerId: req.user!.id }],
        },
        select: {
          id: true,
          ownerId: true,
          status: true,
          participantMode: true,
          experimentPurpose: true,
          algorithms: true,
          publishedAlgorithms: true,
          customAlgorithmName: true,
          customAlgorithmCode: true,
          customAlgorithmMode: true,
          customProjectFiles: true,
          customProjectEnvironmentId: true,
          syncVersion: true,
          preFilterMethods: true,
          postFilterMethods: true,
          customPreFilterName: true,
          customPreFilterCode: true,
          customPostFilterName: true,
          customPostFilterCode: true,
        },
      });
      if (!experiment) throw notFound('Experiment not found');
      requireParticipantOrOwner(req, experiment.ownerId);
      const assignment = await boundParticipant(experiment, req.user!, body.participantId);
      if (experiment.experimentPurpose !== 'recommender') {
        throw badRequest('This experiment does not use recommendation ranking');
      }

      const algorithmIds = configuredAlgorithmIds(experiment);
      if (!new Set(algorithmIds).has(body.algorithmId)) {
        throw badRequest('The selected algorithm is not configured for this experiment');
      }
      if (assignment.algorithmId !== body.algorithmId) {
        throw forbidden('The selected algorithm does not match this participant assignment');
      }

      const requestedLookupIds = Array.from(new Set([
        ...body.candidateIds.map((videoId) => videoId.trim()),
        ...(body.sourceVideoId ? [body.sourceVideoId] : []),
      ]));
      const [videoRows, interactionRows] = await Promise.all([
        prisma.researchExperimentVideo.findMany({
          where: { experimentId: experiment.id, videoId: { in: requestedLookupIds } },
        }),
        prisma.researchExperimentInteraction.findMany({
          where: {
            experimentId: experiment.id,
            OR: [
              { source: 'imported' },
              { participantId: assignment.participantId },
            ],
          },
          orderBy: [{ createdAt: 'desc' }, { interactionId: 'desc' }],
          take: MAX_EXPERIMENT_RANK_INTERACTIONS,
        }),
      ]);
      const videoById = new Map(videoRows.map((video) => [video.videoId, video]));
      const unavailableId = requestedLookupIds.find((videoId) => {
        const video = videoById.get(videoId);
        return !video || !video.playable;
      });
      if (unavailableId) {
        throw badRequest('Every requested video must be a playable member of this experiment');
      }
      if (body.sourceVideoId && !videoById.has(body.sourceVideoId)) {
        throw badRequest('The source video is not available to this experiment');
      }
      const availableCandidateIds = new Set(requestedLookupIds);
      const candidateIds = intersectExperimentCandidateIds(
        body.candidateIds.filter((videoId) => videoId !== body.sourceVideoId),
        availableCandidateIds,
      );
      if (candidateIds.length === 0) {
        throw badRequest('No requested candidates are available in this experiment');
      }
      const candidates = candidateIds.map((videoId, index) => {
        const video = videoById.get(videoId)!;
        return toPythonCandidate(video, index + 1, video.channelTitle || video.source);
      });
      const limit = Math.min(body.limit, candidates.length);
      const fallbackItems = fallbackExperimentRanking(candidateIds, limit);
      const publishedSnapshot = parsePublishedAlgorithmSnapshots(experiment.publishedAlgorithms)
        .find((snapshot) => publishedAlgorithmArmId(snapshot.publicationId) === body.algorithmId);

      // Every attempt is recorded for the owner (contract C9); the participant
      // response stays generic.
      const rankingStartedAt = Date.now();
      const recordOutcome = (event: Pick<RankingEventInput, 'outcome' | 'reason' | 'warnings' | 'returnedCount'>) =>
        recordRankingEvent({
          experimentId: experiment.id,
          participantId: assignment.participantId,
          algorithmId: body.algorithmId,
          candidateCount: candidates.length,
          latencyMs: Date.now() - rankingStartedAt,
          source: 'participant',
          ...event,
        }, app.log);

      const release = await acquirePythonRankingSlot(experiment.id, { waitMs: PARTICIPANT_PYTHON_SLOT_WAIT_MS });
      if (!release) {
        app.log.warn({ experimentId: experiment.id }, 'Python ranking capacity exhausted; dataset order used');
        await recordOutcome({ outcome: 'fallback', reason: 'capacity', returnedCount: fallbackItems.length });
        return {
          items: fallbackItems,
          fallback: true,
          warnings: ['Python ranking is busy; the dataset order was used.'],
        };
      }

      const interactions = interactionRows.reverse().map(toPythonExperimentInteraction);
      // Project arms (contract P5) run in the sandbox executor: the project
      // owns the whole pipeline, so the configured filters are not applied.
      if (experiment.customAlgorithmMode === 'project' && body.algorithmId === experiment.customAlgorithmName.trim()) {
        let outcome: Awaited<ReturnType<typeof rankProjectArm>>;
        try {
          outcome = await rankProjectArm({
            experimentId: experiment.id,
            ownerId: experiment.ownerId,
            syncVersion: experiment.syncVersion,
            files: parseStoredProjectFiles(experiment.customProjectFiles),
            environmentId: experiment.customProjectEnvironmentId,
          }, {
            participantId: body.participantId,
            algorithmId: body.algorithmId,
            ...(body.sourceVideoId ? { sourceVideoId: body.sourceVideoId } : {}),
            limit,
            candidates,
            interactions,
          }, { logger: app.log });
        } finally {
          release();
        }
        if (outcome.kind === 'failed') {
          await recordOutcome({
            outcome: 'fallback',
            reason: outcome.reason,
            warnings: [outcome.detail],
            returnedCount: fallbackItems.length,
          });
          return { items: fallbackItems, fallback: true, warnings: [PROJECT_FALLBACK_WARNINGS[outcome.reason]] };
        }
        if (outcome.returnedByProject > 0 && outcome.items.length === 0) {
          app.log.warn({ experimentId: experiment.id }, 'project ranking returned no eligible candidate IDs');
          await recordOutcome({ outcome: 'fallback', reason: 'unusable_result', returnedCount: fallbackItems.length });
          return {
            items: fallbackItems,
            fallback: true,
            warnings: ['Python ranking returned an unusable result; the dataset order was used.'],
          };
        }
        await recordOutcome({ outcome: 'python', reason: '', returnedCount: outcome.items.length });
        return {
          items: outcome.items,
          fallback: false,
          warnings: outcome.returnedByProject > outcome.items.length
            ? ['Unrecognized or duplicate recommendation IDs were removed.']
            : [],
        };
      }

      let ranked: Awaited<ReturnType<typeof rankExperimentWithPython>>;
      try {
        ranked = await rankExperimentWithPython({
          experimentId: experiment.id,
          participantId: body.participantId,
          algorithmId: body.algorithmId,
          ...(body.sourceVideoId ? { sourceVideoId: body.sourceVideoId } : {}),
          limit,
          preFilterMethods: parseStoredMethods(experiment.preFilterMethods, PYTHON_PRE_FILTER_METHODS, { experimentId: experiment.id, field: 'preFilterMethods' }),
          postFilterMethods: parseStoredMethods(experiment.postFilterMethods, PYTHON_POST_FILTER_METHODS, { experimentId: experiment.id, field: 'postFilterMethods' }),
          customAlgorithm: publishedSnapshot
            ? { name: body.algorithmId, source: publishedSnapshot.source }
            : body.algorithmId === experiment.customAlgorithmName.trim()
              && experiment.customAlgorithmCode.trim()
              ? { name: experiment.customAlgorithmName.trim(), source: experiment.customAlgorithmCode }
              : null,
          customPreFilter: experiment.customPreFilterName.trim() && experiment.customPreFilterCode.trim()
            ? { name: experiment.customPreFilterName.trim(), source: experiment.customPreFilterCode }
            : null,
          customPostFilter: experiment.customPostFilterName.trim() && experiment.customPostFilterCode.trim()
            ? { name: experiment.customPostFilterName.trim(), source: experiment.customPostFilterCode }
            : null,
          candidates,
          interactions,
        });
      } catch (error) {
        // The recommender's own global concurrency guard (503 RECOMMENDER_BUSY)
        // is a capacity condition, not an outage.
        const busy = isRecommenderBusyError(error);
        app.log.warn({ err: error, experimentId: experiment.id }, busy
          ? 'Python recommender busy; dataset order used'
          : 'Python experiment ranking failed');
        await recordOutcome({
          outcome: 'fallback',
          reason: busy ? 'capacity' : 'unavailable',
          warnings: [error instanceof Error ? error.message : 'Python ranking failed'],
          returnedCount: fallbackItems.length,
        });
        return {
          items: fallbackItems,
          fallback: true,
          warnings: [busy
            ? 'Python ranking is busy; the dataset order was used.'
            : 'Python ranking was unavailable; the dataset order was used.'],
        };
      } finally {
        release();
      }

      const items = sanitizePythonRanking(ranked.items, new Set(candidateIds), limit);
      if (ranked.items.length > 0 && items.length === 0) {
        app.log.warn({ experimentId: experiment.id }, 'Python ranking returned no eligible candidate IDs');
        await recordOutcome({
          outcome: 'fallback',
          reason: 'unusable_result',
          warnings: ranked.warnings,
          returnedCount: fallbackItems.length,
        });
        return {
          items: fallbackItems,
          fallback: true,
          warnings: ['Python ranking returned an unusable result; the dataset order was used.'],
        };
      }
      const removedCount = ranked.items.length - items.length;
      await recordOutcome({
        outcome: 'python',
        reason: pythonOutcomeReason(ranked.warnings),
        warnings: ranked.warnings,
        returnedCount: items.length,
      });
      return {
        items,
        fallback: false,
        warnings: [
          ...(ranked.warnings?.length ? ['One or more Python ranking steps used a safe fallback.'] : []),
          ...(removedCount > 0 ? ['Unrecognized or duplicate recommendation IDs were removed.'] : []),
        ].slice(0, 20),
      };
    },
  );
  app.post(
    '/research/invitations/accept',
    { ...invitationAcceptLimit, preHandler: [app.authenticate], bodyLimit: 4 * 1024 },
    async (req) => {
      if (req.user!.accountType !== 'participant') {
        throw forbidden('A participant account is required to accept an invitation');
      }
      const { token } = AcceptInvitationSchema.parse(req.body ?? {});
      const invitation = await prisma.researchExperimentInvitation.findUnique({
        where: { tokenHash: invitationTokenHash(token) },
        include: { experiment: true },
      });
      if (!invitation || invitation.experiment.status !== 'published') {
        throw notFound('Invitation not found or no longer active');
      }
      const alreadyAcceptedByCaller = invitation.acceptedAt !== null && invitation.acceptedByUserId === req.user!.id;
      if (!alreadyAcceptedByCaller && isInvitationExpired(invitation)) {
        throw notFound('Invitation not found or no longer active');
      }
      const account = await prisma.user.findUnique({
        where: { id: req.user!.id },
        select: { email: true },
      });
      if (!account || account.email.toLowerCase() !== invitation.email.toLowerCase()) {
        throw forbidden(`Sign in with ${invitation.email} to accept this invitation`);
      }
      if (!alreadyAcceptedByCaller) {
        await prisma.researchExperimentInvitation.update({
          where: { id: invitation.id },
          data: {
            acceptedAt: invitation.acceptedAt ?? new Date(),
            acceptedByUserId: req.user!.id,
          },
        });
      }
      return {
        experimentId: invitation.experimentId,
        participantId: invitation.participantId,
        code: invitation.experiment.code,
        studyName: invitation.experiment.name,
      };
    },
  );
  app.post(
    '/research/experiments/:id/interactions',
    { ...participantInteractionLimit, preHandler: [app.authenticate], bodyLimit: 512 * 1024 },
    async (req) => {
      const { id } = IdParam.parse(req.params);
      const body = ParticipantInteractionSchema.parse(req.body);
      if (body.user.experimentId !== id || body.interaction.experimentId !== id) {
        throw badRequest('Experiment id mismatch');
      }
      if (body.user.userId !== body.interaction.userId) {
        throw badRequest('The interaction participant must match the submitted participant profile');
      }
      const experiment = await prisma.researchExperiment.findUnique({
        where: { id },
        select: {
          id: true,
          ownerId: true,
          status: true,
          participantMode: true,
          interactionDepth: true,
        },
      });
      if (!experiment) throw notFound('Experiment not found');
      requireParticipantOrOwner(req, experiment.ownerId);
      const assignment = await boundParticipant(experiment, req.user!, body.user.userId);

      const user = body.user;
      const interaction = body.interaction;
      if (interaction.algorithmId.trim() && interaction.algorithmId.trim() !== assignment.algorithmId) {
        throw forbidden('The interaction algorithm does not match this participant assignment');
      }
      const recommendedVideoIds = normalizeRecommendedVideoIds(interaction.recommendedVideoIds);
      const referencedVideoIds = Array.from(new Set([
        ...(interaction.videoId.trim() ? [interaction.videoId.trim().replace(/^youtube:/i, '')] : []),
        ...recommendedVideoIds.split('|').filter(Boolean),
      ]));
      if (referencedVideoIds.length > 0) {
        const memberRows = await prisma.researchExperimentVideo.findMany({
          where: { experimentId: id, videoId: { in: referencedVideoIds } },
          select: { videoId: true },
        });
        const members = new Set(memberRows.map((row) => row.videoId));
        if (referencedVideoIds.some((videoId) => !members.has(videoId))) {
          throw badRequest('Interactions may only reference videos that belong to this experiment');
        }
      }

      // Server time is authoritative: a client-supplied createdAt would let a
      // participant reorder the ranking history the recommender sees.
      const createdAt = new Date().toISOString();
      try {
        await prisma.$transaction(async (tx) => {
        await tx.researchExperimentUser.update({
          where: { experimentId_participantId: { experimentId: id, participantId: assignment.participantId } },
          data: { profile: user.profile, contactAgain: user.contactAgain },
        });
        const existingInteraction = await tx.researchExperimentInteraction.findUnique({
          where: { experimentId_interactionId: { experimentId: id, interactionId: interaction.interactionId } },
          select: { participantId: true },
        });
        if (existingInteraction && existingInteraction.participantId !== assignment.participantId) {
          throw conflict('That interaction identifier belongs to another participant');
        }
        if (!existingInteraction) {
          await tx.researchExperimentInteraction.create({
            data: {
            experimentId: id,
            interactionId: interaction.interactionId,
            participantId: assignment.participantId,
            videoId: interaction.videoId.trim().replace(/^youtube:/i, ''),
            eventType: interaction.eventType,
            rating: interaction.rating,
            liked: interaction.liked,
            watchTimeMs: interaction.watchTimeMs,
            algorithmId: assignment.algorithmId,
            rank: interaction.rank,
            recommendationSetId: interaction.recommendationSetId,
            recommendedVideoIds,
            recommendationLatencyMs: interaction.recommendationLatencyMs,
            textFeedback: interaction.textFeedback,
            createdAt,
            source: 'runtime',
            metadata: interaction.metadata,
            },
          });
        }
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        const raced = await prisma.researchExperimentInteraction.findUnique({
          where: { experimentId_interactionId: { experimentId: id, interactionId: interaction.interactionId } },
          select: { participantId: true },
        });
        if (!raced || raced.participantId !== assignment.participantId) {
          throw conflict('That interaction identifier belongs to another participant');
        }
        // Same participant + same id is an idempotent retry. The first append
        // remains authoritative and is never overwritten.
      }

      const completedVideos = await prisma.researchExperimentInteraction.findMany({
        where: {
          experimentId: id,
          participantId: assignment.participantId,
          videoId: { not: '' },
          eventType: { notIn: ['impression', 'video_unavailable'] },
        },
        distinct: ['videoId'],
        select: { videoId: true },
      });
      const completedVideoCount = completedVideos.length;
      return {
        saved: true,
        interactionId: interaction.interactionId,
        createdAt,
        completedVideoCount,
        videoPhaseComplete: completedVideoCount >= Math.max(1, experiment.interactionDepth),
      };
    },
  );
  app.post(
    '/research/experiments/:id/questionnaire-responses',
    { ...questionnaireLimit, preHandler: [app.authenticate], bodyLimit: 512 * 1024 },
    async (req) => {
      const { id } = IdParam.parse(req.params);
      const body = QuestionnaireSubmissionSchema.parse(req.body);
      if (body.user.experimentId !== id) throw badRequest('Experiment id mismatch');

      const experiment = await prisma.researchExperiment.findUnique({
        where: { id },
        include: { feedbackQuestions: { orderBy: { position: 'asc' } } },
      });
      if (!experiment) throw notFound('Experiment not found');
      requireParticipantOrOwner(req, experiment.ownerId);
      const assignment = await boundParticipant(experiment, req.user!, body.user.userId);
      if (!experiment.endFormEnabled || experiment.feedbackQuestions.length === 0) {
        throw badRequest('This experiment does not have a final questionnaire');
      }

      const answersByQuestion = new Map<string, z.infer<typeof QuestionnaireSubmissionSchema>['responses'][number]>();
      for (const response of body.responses) {
        if (answersByQuestion.has(response.questionId)) throw badRequest('Each questionnaire question can only be answered once');
        answersByQuestion.set(response.questionId, response);
      }
      if (
        answersByQuestion.size !== experiment.feedbackQuestions.length
        || experiment.feedbackQuestions.some((question) => !answersByQuestion.has(question.questionId))
      ) {
        throw badRequest('Answer every questionnaire question before submitting');
      }

      const submissionId = `questionnaire-${randomUUID()}`;
      const submittedAt = new Date();
      const responseRows = experiment.feedbackQuestions.map((question) => {
        const answer = answersByQuestion.get(question.questionId)!;
        const isScale = question.type === 'agreement' || question.type === 'likert';
        if (isScale && answer.answerValue == null) {
          throw badRequest(`Choose a scale value for "${question.text}"`);
        }
        if (!isScale && !answer.answerText.trim()) {
          throw badRequest(`Enter an answer for "${question.text}"`);
        }
        const numericAnswer = answer.answerValue ?? 0;
        const answerValue = isScale ? numericAnswer : null;
        const agreementLabels = ['', 'Strongly disagree', 'Disagree', 'Neither agree nor disagree', 'Agree', 'Strongly agree'];
        const answerText = isScale
          ? question.type === 'agreement' ? agreementLabels[numericAnswer]! : String(numericAnswer)
          : answer.answerText.trim();
        return {
          experimentId: id,
          participantId: assignment.participantId,
          questionId: question.questionId,
          questionText: question.text,
          questionType: question.type,
          answerText,
          answerValue,
          submissionId,
          submittedAt,
        };
      });

      await prisma.$transaction(async (tx) => {
        const user = body.user;
        await tx.researchExperimentUser.update({
          where: { experimentId_participantId: { experimentId: id, participantId: assignment.participantId } },
          data: { profile: user.profile, contactAgain: user.contactAgain },
        });
        for (const response of responseRows) {
          await tx.researchExperimentQuestionnaireResponse.upsert({
            where: {
              experimentId_participantId_questionId: {
                experimentId: id,
                participantId: response.participantId,
                questionId: response.questionId,
              },
            },
            create: response,
            update: {
              questionText: response.questionText,
              questionType: response.questionType,
              answerText: response.answerText,
              answerValue: response.answerValue,
              submissionId: response.submissionId,
              submittedAt: response.submittedAt,
            },
          });
        }
      }, { timeout: 30_000, maxWait: 10_000 });

      return {
        responses: responseRows.map((response) => ({
          ...response,
          submittedAt: response.submittedAt.toISOString(),
        })),
      };
    },
  );
}
