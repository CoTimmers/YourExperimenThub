import type { FastifyInstance } from 'fastify';
import { requireResearcher } from '../../lib/authz.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { isUniqueConstraintError, prisma } from '../../lib/prisma.js';
import { enrichResearchExperimentVideos } from './enrichment.js';
import { assertExperimentProjectConfiguration, environmentLimits, pythonProjectsAvailable } from './environments.js';
import { deleteExecutorSandboxes } from './executor-client.js';
import { invitationDeliveryConfigured } from './invitations.js';
import { parseWarningsJson, rankingReasonColumn } from './ranking-events.js';
import { parseStoredProjectFiles } from './project-files.js';
import { publishedAlgorithmArmId, resolvePublishedAlgorithmSnapshots } from './published-algorithms.js';
import {
  PythonFilterValidationRequestSchema,
  PythonRecommenderClientError,
  validatePythonFilter,
  type PythonFilterValidationResponse,
} from './python-filter-client.js';
import {
  EnrichVideosSchema,
  IdParam,
  PageQuery,
  PatchExperimentSchema,
  RESEARCH_ERROR_CODES,
  SyncSchema,
} from './schemas.js';
import {
  includeOwnerDatabase,
  normalizeRecommendedVideoIds,
  preserveExistingEnrichment,
  toDatabase,
  toDraft,
} from './serializers.js';
import { nullableJson } from './shared.js';
import {
  databaseSyncLimit,
  enrichmentLimit,
  experimentDeleteLimit,
  experimentPatchLimit,
  pageOf,
  parseDate,
  pythonServiceUnavailable,
  pythonValidationLimit,
  updatedAtCursorWhere,
  validateExperimentPythonComponents,
} from './helpers.js';

// Researcher authoring: Python validation, listing, definition/database sync,
// enrichment, lifecycle patches and deletion.

export default async function syncRoutes(app: FastifyInstance) {
  // Tells the researcher UI which integrations the operator provides. There is
  // no platform OpenRouter or YouTube key: researchers always bring their own.
  app.get('/research/capabilities', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    return {
      emailDelivery: invitationDeliveryConfigured(),
      // Contract P5: executor configured and ready, plus the per-researcher
      // environment quotas the dashboard renders.
      pythonProjects: await pythonProjectsAvailable(),
      environments: environmentLimits(),
    };
  });

  app.post(
    '/research/python-filters/validate',
    { ...pythonValidationLimit, preHandler: [app.authenticate], bodyLimit: 512 * 1024 },
    async (req) => {
      requireResearcher(req);
      const body = PythonFilterValidationRequestSchema.parse(req.body);
      let result: PythonFilterValidationResponse;
      try {
        result = await validatePythonFilter(body);
      } catch (error) {
        throw pythonServiceUnavailable(error, 'Python method validation');
      }

      const requestedSamples = new Map(body.samples.map((sample) => [sample.id, sample]));
      const seen = new Set<string>();
      const results = (result.results ?? []).filter((sample) => {
        if (!requestedSamples.has(sample.id) || seen.has(sample.id)) return false;
        seen.add(sample.id);
        return true;
      });
      if (result.valid && body.samples.length > 0 && results.length !== requestedSamples.size) {
        throw pythonServiceUnavailable(
          new PythonRecommenderClientError('invalid-response', 'The Python service omitted validation samples'),
          'Python method validation',
        );
      }
      const wrongType = results.find((sample) =>
        sample.value !== undefined
        && (body.stage === 'pre' ? typeof sample.value !== 'boolean' : typeof sample.value !== 'number'),
      );
      if (wrongType) {
        throw pythonServiceUnavailable(
          new PythonRecommenderClientError('invalid-response', 'The Python service returned the wrong method result type'),
          'Python method validation',
        );
      }

      return {
        valid: result.valid,
        ...(result.error ? { error: result.error } : {}),
        ...(result.results ? { results } : {}),
      };
    },
  );
  app.get('/research/experiments/mine', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const query = PageQuery.parse(req.query ?? {});
    const rows = await prisma.researchExperiment.findMany({
      where: { ownerId: req.user!.id, ...updatedAtCursorWhere(query.cursor) },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const page = pageOf(rows, query.limit);
    return { items: page.items.map(toDraft), nextCursor: page.nextCursor };
  });
  app.put(
    '/research/experiments/:id/database',
    { ...databaseSyncLimit, preHandler: [app.authenticate], bodyLimit: 5 * 1024 * 1024 },
    async (req, reply) => {
      requireResearcher(req);
      const { id } = IdParam.parse(req.params);
      const body = SyncSchema.parse(req.body);
      if (body.experiment.id !== id || body.database.experiment.id !== id) {
        throw badRequest('Experiment id mismatch');
      }
      const existing = await prisma.researchExperiment.findUnique({
        where: { id },
        select: {
          ownerId: true,
          syncVersion: true,
          publishedAlgorithms: true,
          syntheticRunStatus: true,
          syntheticRunCompleted: true,
          syntheticRunTotal: true,
          syntheticRunError: true,
          customAlgorithmMode: true,
        },
      });
      // A foreign id is indistinguishable from a missing one (no existence oracle).
      if (existing && existing.ownerId !== req.user!.id) throw notFound('Experiment not found');
      if (existing && body.experiment.syncVersion !== existing.syncVersion) {
        throw conflict('This experiment changed on the server. Refresh before saving again.');
      }
      if (!existing && body.experiment.syncVersion !== 0) {
        throw conflict('A new experiment must start at sync version 0');
      }
      const codeOwner = await prisma.researchExperiment.findFirst({
        where: { code: body.experiment.code, id: { not: id } },
        select: { id: true },
      });
      if (codeOwner) throw new AppError(409, RESEARCH_ERROR_CODES.codeTaken, 'That study code is already in use');

      if (existing) {
        const [runtimeInteractions, questionnaireResponses, syntheticCalls] = await Promise.all([
          prisma.researchExperimentInteraction.count({
            where: { experimentId: id, source: { not: 'imported' } },
          }),
          prisma.researchExperimentQuestionnaireResponse.count({ where: { experimentId: id } }),
          prisma.researchExperimentSyntheticLlmCall.count({ where: { experimentId: id } }),
        ]);
        if (runtimeInteractions > 0 || questionnaireResponses > 0 || syntheticCalls > 0) {
          throw new AppError(
            409,
            RESEARCH_ERROR_CODES.experimentLocked,
            'Structural synchronization is locked after data collection starts. Use the safe experiment patch controls instead.',
          );
        }
      }

      const publishedAlgorithms = await resolvePublishedAlgorithmSnapshots(
        body.experiment.publishedAlgorithms,
        existing?.publishedAlgorithms,
      );
      const experiment = {
        ...body.experiment,
        publishedAlgorithms,
        // An environment only means something for a project arm; outside
        // project mode an arbitrary (possibly foreign) id must not be stored,
        // or it would pin that environment as "in use".
        customProjectEnvironmentId: body.experiment.customAlgorithmMode === 'project'
          ? body.experiment.customProjectEnvironmentId
          : '',
      };
      await validateExperimentPythonComponents(experiment);
      await assertExperimentProjectConfiguration(experiment, req.user!.id);

      const existingVideos = await prisma.researchExperimentVideo.findMany({ where: { experimentId: id } });
      const existingVideoById = new Map(existingVideos.map((video) => [video.videoId, video]));
      const videoRows = body.database.videos.map((video) => preserveExistingEnrichment(video, existingVideoById.get(video.videoId)));
      const nextSyncVersion = (existing?.syncVersion ?? 0) + 1;
      const commonData = {
        ownerId: req.user!.id,
        code: experiment.code,
        name: experiment.name,
        status: experiment.status,
        experimentPurpose: experiment.experimentPurpose,
        trainingVideoSelection: experiment.trainingVideoSelection,
        trainingVideoIds: experiment.trainingVideoIds,
        participantInstructions: experiment.participantInstructions,
        datasetMode: experiment.datasetMode,
        datasetName: experiment.datasetName,
        videoIds: experiment.videoIds,
        importedInteractions: experiment.interactions,
        metadata: experiment.metadata,
        videoFormat: experiment.videoFormat,
        userIds: experiment.userIds,
        participantMode: experiment.participantMode,
        participantEmails: experiment.participantEmails,
        syntheticUsers: experiment.syntheticUsers,
        openRouterModel: experiment.openRouterModel,
        syntheticPersonas: experiment.syntheticPersonas,
        syntheticSystemPrompt: experiment.syntheticSystemPrompt,
        syntheticChoicePrompt: experiment.syntheticChoicePrompt,
        syntheticDecisionPrompt: experiment.syntheticDecisionPrompt,
        syntheticQuestionnairePrompt: experiment.syntheticQuestionnairePrompt,
        syntheticPromptVersion: experiment.syntheticPromptVersion,
        syntheticRunStatus: experiment.syntheticRunStatus,
        syntheticRunCompleted: experiment.syntheticRunCompleted,
        syntheticRunTotal: experiment.syntheticRunTotal,
        syntheticRunError: experiment.syntheticRunError,
        algorithms: experiment.algorithms,
        publishedAlgorithms,
        algorithmAssignmentMode: experiment.algorithmAssignmentMode,
        customAlgorithmName: experiment.customAlgorithmName,
        customAlgorithmCode: experiment.customAlgorithmCode,
        customAlgorithmMode: experiment.customAlgorithmMode,
        customProjectFiles: experiment.customProjectFiles,
        customProjectEnvironmentId: experiment.customProjectEnvironmentId,
        preFilterMethods: experiment.preFilterMethods,
        postFilterMethods: experiment.postFilterMethods,
        customPreFilterName: experiment.customPreFilterName,
        customPreFilterCode: experiment.customPreFilterCode,
        customPostFilterName: experiment.customPostFilterName,
        customPostFilterCode: experiment.customPostFilterCode,
        shareAlgorithm: experiment.shareAlgorithm,
        trainBeforeStart: experiment.trainBeforeStart,
        warmupInteractions: experiment.warmupInteractions,
        warmupVideoIds: experiment.warmupVideoIds,
        warmupMinWatchSeconds: experiment.warmupMinWatchSeconds,
        feedbackTypes: experiment.feedbackTypes,
        interactionDepth: experiment.interactionDepth,
        recommendationLimit: experiment.recommendationLimit,
        endFormEnabled: experiment.endFormEnabled,
        questions: experiment.questions,
        shareData: experiment.shareData,
        createdAt: parseDate(experiment.createdAt),
        updatedAt: parseDate(experiment.updatedAt),
      };

      const configuredArms = [
        ...experiment.algorithms.map((algorithmId) => algorithmId.trim()),
        ...publishedAlgorithms.map((snapshot) => publishedAlgorithmArmId(snapshot.publicationId)),
        ...(experiment.customAlgorithmName.trim() ? [experiment.customAlgorithmName.trim()] : []),
      ];
      const configuredArmSet = new Set(configuredArms);
      const providedAlgorithmRows = body.database.algorithms.filter((row) => configuredArmSet.has(row.algorithmId));
      const providedById = new Map(providedAlgorithmRows.map((row) => [row.algorithmId, row]));
      const algorithmRows = configuredArms.map((algorithmId) => {
        const provided = providedById.get(algorithmId);
        const snapshot = publishedAlgorithms.find((item) => publishedAlgorithmArmId(item.publicationId) === algorithmId);
        return provided ?? {
          experimentId: id,
          algorithmId,
          label: snapshot?.name ?? algorithmId,
          source: snapshot ? 'published' : algorithmId === experiment.customAlgorithmName.trim() ? 'custom' : 'builtin',
          shared: snapshot ? true : experiment.shareAlgorithm,
          trainBeforeStart: experiment.trainBeforeStart,
          warmupInteractions: experiment.warmupInteractions,
        };
      });

      try {
        await prisma.$transaction(async (tx) => {
          if (existing) {
            const claimed = await tx.researchExperiment.updateMany({
              where: { id, ownerId: req.user!.id, syncVersion: existing.syncVersion },
              data: {
                ...commonData,
                // Run state and participant counts are server-owned.
                syntheticRunStatus: existing.syntheticRunStatus,
                syntheticRunCompleted: existing.syntheticRunCompleted,
                syntheticRunTotal: existing.syntheticRunTotal,
                syntheticRunError: existing.syntheticRunError,
                syncVersion: nextSyncVersion,
              },
            });
            if (claimed.count !== 1) throw conflict('This experiment changed on the server. Refresh before saving again.');
          } else {
            await tx.researchExperiment.create({
              data: {
                id,
                ...commonData,
                // A new experiment never starts with run state from a client.
                syntheticRunStatus: 'idle',
                syntheticRunCompleted: 0,
                syntheticRunTotal: 0,
                syntheticRunError: '',
                participantCount: 0,
                nextAssignmentIndex: 0,
                syncVersion: nextSyncVersion,
              },
            });
          }
          await Promise.all([
            tx.researchExperimentVideo.deleteMany({ where: { experimentId: id } }),
            tx.researchExperimentUser.deleteMany({ where: { experimentId: id, source: 'imported' } }),
            tx.researchExperimentInteraction.deleteMany({ where: { experimentId: id, source: 'imported' } }),
            tx.researchExperimentAlgorithm.deleteMany({ where: { experimentId: id } }),
            tx.researchExperimentFeedbackQuestion.deleteMany({ where: { experimentId: id } }),
          ]);
          if (videoRows.length > 0) {
            await tx.researchExperimentVideo.createMany({
              data: videoRows.map((video) => ({ ...video, experimentId: id, metadataJson: nullableJson(video.metadataJson) })),
            });
          }
          const importedUsers = body.database.users.filter((user) => user.source === 'imported');
          if (importedUsers.length > 0) {
            await tx.researchExperimentUser.createMany({
              data: importedUsers.map((user) => ({
                experimentId: id,
                participantId: user.userId,
                accountId: null,
                source: 'imported',
                profile: user.profile,
                contactAgain: false,
                algorithmId: user.algorithmId,
                assignmentSource: user.assignmentSource,
                joinedAt: user.joinedAt,
              })),
            });
          }
          const importedInteractions = body.database.interactions.filter((interaction) => interaction.source === 'imported');
          if (importedInteractions.length > 0) {
            await tx.researchExperimentInteraction.createMany({
              data: importedInteractions.map((interaction) => ({
                experimentId: id,
                interactionId: interaction.interactionId,
                participantId: interaction.userId,
                videoId: interaction.videoId,
                eventType: interaction.eventType,
                rating: interaction.rating,
                liked: interaction.liked,
                watchTimeMs: interaction.watchTimeMs,
                algorithmId: interaction.algorithmId,
                rank: interaction.rank,
                recommendationSetId: interaction.recommendationSetId,
                recommendedVideoIds: normalizeRecommendedVideoIds(interaction.recommendedVideoIds),
                recommendationLatencyMs: interaction.recommendationLatencyMs,
                textFeedback: interaction.textFeedback,
                createdAt: interaction.createdAt,
                source: 'imported',
                metadata: interaction.metadata,
              })),
            });
          }
          if (algorithmRows.length > 0) {
            await tx.researchExperimentAlgorithm.createMany({
              data: algorithmRows.map((algorithm) => ({ ...algorithm, experimentId: id })),
            });
          }
          if (body.database.feedbackQuestions.length > 0) {
            await tx.researchExperimentFeedbackQuestion.createMany({
              data: body.database.feedbackQuestions.map((question) => ({ ...question, experimentId: id })),
            });
          }
          if (!existing && body.database.questionnaireResponses.length > 0) {
            await tx.researchExperimentQuestionnaireResponse.createMany({
              data: body.database.questionnaireResponses.map((response) => ({
                ...response,
                experimentId: id,
                submittedAt: parseDate(response.submittedAt),
              })),
            });
          }
          if (!existing && body.database.syntheticLlmCalls.length > 0) {
            await tx.researchExperimentSyntheticLlmCall.createMany({
              data: body.database.syntheticLlmCalls.map((call) => ({
                ...call,
                experimentId: id,
                parsedAnswer: nullableJson(call.parsedAnswer),
                createdAt: parseDate(call.createdAt),
              })),
            });
          }
          if (!existing && body.database.rankingEvents.length > 0) {
            await tx.researchExperimentRankingEvent.createMany({
              data: body.database.rankingEvents.map((event) => ({
                ...event,
                experimentId: id,
                reason: rankingReasonColumn(event.reason),
                warnings: parseWarningsJson(event.warnings, { experimentId: id }),
                createdAt: parseDate(event.createdAt),
              })),
            });
          }
        }, { timeout: 60_000, maxWait: 10_000 });
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (isUniqueConstraintError(error)) {
          // The code check above raced another save: report it distinctly.
          const raced = await prisma.researchExperiment.findFirst({
            where: { code: body.experiment.code, id: { not: id } },
            select: { id: true },
          });
          if (raced) throw new AppError(409, RESEARCH_ERROR_CODES.codeTaken, 'That study code is already in use');
          throw conflict('An imported row identifier is already in use');
        }
        throw error;
      }

      void enrichResearchExperimentVideos(id, { force: false, logger: app.log }).catch((err) => {
        app.log.warn({ err, experimentId: id }, 'scheduled video enrichment failed');
      });
      // A saved project arm (files, environment or dataset changed: every save
      // bumps the dataset version) must not keep serving from a warm sandbox.
      if (existing && (existing.customAlgorithmMode === 'project' || experiment.customAlgorithmMode === 'project')) {
        void deleteExecutorSandboxes(id, app.log);
      }

      return reply.status(200).send({ syncVersion: nextSyncVersion });
    },
  );
  app.get('/research/experiments/:id/database', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const row = await prisma.researchExperiment.findFirst({
      where: { id, ownerId: req.user!.id },
      include: includeOwnerDatabase,
    });
    if (!row) throw notFound('Experiment database not found');
    return { experiment: toDraft(row), database: toDatabase(row) };
  });
  app.post('/research/experiments/:id/videos/enrich', { ...enrichmentLimit, preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const body = EnrichVideosSchema.parse(req.body ?? {});
    const experiment = await prisma.researchExperiment.findFirst({
      where: { id, ownerId: req.user!.id },
      select: { id: true },
    });
    if (!experiment) throw notFound('Experiment database not found');

    const summary = await enrichResearchExperimentVideos(id, {
      force: body.force,
      limit: body.limit,
      logger: app.log,
      youtubeApiKey: body.youtubeApiKey,
    });
    const row = await prisma.researchExperiment.findFirst({
      where: { id, ownerId: req.user!.id },
      include: includeOwnerDatabase,
    });
    if (!row) throw notFound('Experiment database not found');
    return { summary, database: toDatabase(row) };
  });
  app.patch('/research/experiments/:id', { ...experimentPatchLimit, preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const body = PatchExperimentSchema.parse(req.body);
    const existing = await prisma.researchExperiment.findFirst({
      where: { id, ownerId: req.user!.id },
      select: {
        status: true,
        shareData: true,
        customAlgorithmMode: true,
        customAlgorithmName: true,
        customProjectFiles: true,
        customProjectEnvironmentId: true,
      },
    });
    if (!existing) throw notFound('Experiment not found');
    const resultingStatus = body.status ?? existing.status;
    const resultingShareData = body.shareData ?? existing.shareData;
    if (resultingShareData && resultingStatus !== 'published') {
      throw badRequest('Only published experiments can share a public dataset');
    }
    if (resultingStatus === 'published' && existing.status !== 'published') {
      // Publishing a project arm requires its environment to be ready.
      await assertExperimentProjectConfiguration({
        ...existing,
        status: 'published',
        customProjectFiles: parseStoredProjectFiles(existing.customProjectFiles),
      }, req.user!.id);
    }
    const data = {
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.shareData !== undefined ? { shareData: body.shareData } : {}),
      ...(body.shareAlgorithm !== undefined ? { shareAlgorithm: body.shareAlgorithm } : {}),
      updatedAt: new Date(),
      syncVersion: { increment: 1 },
    };
    const result = await prisma.researchExperiment.updateMany({ where: { id, ownerId: req.user!.id }, data });
    if (result.count === 0) throw notFound('Experiment not found');
    const updated = await prisma.researchExperiment.findUniqueOrThrow({ where: { id } });
    if (resultingStatus === 'archived' && existing.status !== 'archived' && existing.customAlgorithmMode === 'project') {
      void deleteExecutorSandboxes(id, app.log);
    }
    return { experiment: toDraft(updated) };
  });
  app.delete('/research/experiments/:id', { ...experimentDeleteLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const removed = await prisma.researchExperiment.deleteMany({ where: { id, ownerId: req.user!.id } });
    if (removed.count === 0) throw notFound('Experiment not found');
    void deleteExecutorSandboxes(id, app.log);
    return reply.status(204).send();
  });
}
