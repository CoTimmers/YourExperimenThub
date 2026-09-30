import type { FastifyInstance } from 'fastify';
import { requireResearcher } from '../../lib/authz.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { lockRowForUpdate, prisma } from '../../lib/prisma.js';
import { forgetCompletionCaches } from './completion.js';
import { collectionStarted, dataCollectionState } from './structural-lock.js';
import { claimSyntheticRun, syntheticRunIsLive } from './synthetic-lease.js';
import { SyntheticRunConfigError, planSyntheticRun, type SyntheticRunPlan } from './synthetic-preconditions.js';
import { runSyntheticParticipants } from './synthetic-runner.js';
import { deleteSyntheticResults, syntheticIdCollisions, syntheticResultsExist } from './synthetic-results.js';
import { IdParam, RESEARCH_ERROR_CODES, StartSyntheticRunSchema, SyntheticActivityQuery } from './schemas.js';
import { experimentPatchLimit, syntheticStartLimit } from './helpers.js';
import { jsonText } from './shared.js';

// Synthetic participant runs: live activity feed, run start, and clearing
// the results of previous runs.

export default async function syntheticRoutes(app: FastifyInstance) {
  app.get(
    '/research/experiments/:id/synthetic-activity',
    { preHandler: [app.authenticate] },
    async (req) => {
      requireResearcher(req);
      const { id } = IdParam.parse(req.params);
      const { limit } = SyntheticActivityQuery.parse(req.query ?? {});
      const experiment = await prisma.researchExperiment.findFirst({
        where: { id, ownerId: req.user!.id },
        select: {
          id: true,
          name: true,
          participantMode: true,
          syntheticRunStatus: true,
          syntheticRunCompleted: true,
          syntheticRunTotal: true,
          syntheticRunError: true,
          _count: { select: { syntheticLlmCalls: true } },
          syntheticLlmCalls: {
            orderBy: [{ createdAt: 'desc' }, { callId: 'desc' }],
            take: limit,
          },
        },
      });
      if (!experiment) throw notFound('Experiment not found');
      if (experiment.participantMode !== 'synthetic') {
        throw badRequest('This experiment is not configured for synthetic participants');
      }
      const now = Date.now();
      const preview = (value: string) => value.length > 20_000
        ? `${value.slice(0, 20_000)}\n\n[Preview truncated; open the database for the complete value.]`
        : value;
      return {
        experimentId: experiment.id,
        name: experiment.name,
        status: experiment.syntheticRunStatus,
        completed: experiment.syntheticRunCompleted,
        total: experiment.syntheticRunTotal,
        callCount: experiment._count.syntheticLlmCalls,
        error: experiment.syntheticRunError,
        updatedAt: new Date(now).toISOString(),
        calls: experiment.syntheticLlmCalls.map((call) => ({
          callId: call.callId,
          participantId: call.participantId,
          personaName: call.personaName,
          personaRun: call.personaRun,
          callType: call.callType,
          phase: call.phase,
          sequence: call.sequence,
          attempt: call.attempt,
          videoId: call.videoId,
          recommendationSetId: call.recommendationSetId,
          model: call.model,
          systemPrompt: preview(call.systemPrompt),
          userPrompt: preview(call.userPrompt),
          rawAnswer: preview(call.rawAnswer),
          parsedAnswer: preview(jsonText(call.parsedAnswer)),
          status: call.status,
          resultStatus: call.resultStatus,
          message: call.error,
          latencyMs: call.status === 'running'
            ? Math.max(call.latencyMs, now - call.createdAt.getTime())
            : call.latencyMs,
          createdAt: call.createdAt.toISOString(),
        })),
      };
    },
  );
  app.post(
    '/research/experiments/:id/synthetic-runs',
    { ...syntheticStartLimit, preHandler: [app.authenticate], bodyLimit: 128 * 1024 },
    async (req, reply) => {
      requireResearcher(req);
      const { id } = IdParam.parse(req.params);
      const body = StartSyntheticRunSchema.parse(req.body ?? {});
      const experiment = await prisma.researchExperiment.findFirst({
        where: { id, ownerId: req.user!.id },
        select: {
          id: true,
          participantMode: true,
          openRouterModel: true,
          experimentPurpose: true,
          trainingVideoSelection: true,
          trainingVideoIds: true,
          syntheticPersonas: true,
          feedbackTypes: true,
          interactionDepth: true,
          warmupVideoIds: true,
          endFormEnabled: true,
          questions: true,
          videos: {
            where: { playable: true },
            select: { videoId: true, sourceId: true, providerUrl: true, url: true },
          },
        },
      });
      if (!experiment) throw notFound('Experiment not found');

      // Every precondition is checked before the run is claimed so a
      // misconfigured experiment answers 400 instead of a run stuck in `queued`.
      let plan: SyntheticRunPlan;
      try {
        plan = planSyntheticRun(experiment, {
          suppliedApiKey: body.openRouterApiKey,
          playableVideos: experiment.videos,
        });
      } catch (error) {
        if (error instanceof SyntheticRunConfigError) throw badRequest(error.message);
        throw error;
      }

      const collisions = await syntheticIdCollisions(id, plan.personas);
      if (collisions.length > 0) {
        throw badRequest(
          `Synthetic participant ids collide with imported participants (${collisions.slice(0, 5).join(', ')}); rename the persona ids.`,
        );
      }

      // A live run wins over the "results exist" prompt: replacing results
      // cannot help while another run still owns the experiment.
      if (await syntheticRunIsLive(id)) throw conflict('Synthetic participants are already running');
      if (await syntheticResultsExist(id) && !body.replaceExistingResults) {
        throw new AppError(
          409,
          'SYNTHETIC_RESULTS_EXIST',
          'Synthetic results already exist. Confirm replacement explicitly before starting a destructive rerun.',
        );
      }
      const leaseId = await claimSyntheticRun(id, req.user!.id);
      if (!leaseId) throw conflict('Synthetic participants are already running');
      // The researcher's key is never logged or stored.
      app.log.info({ experimentId: id, estimatedCalls: plan.estimatedCalls }, 'synthetic run queued');
      void runSyntheticParticipants(id, body.openRouterApiKey, app.log, leaseId).catch(() => {
        /* The runner persists its failure status for the researcher dashboard. */
      });
      return reply.status(202).send({ status: 'queued', estimatedCalls: plan.estimatedCalls });
    },
  );

  // Clears every synthetic result (contract C17, REVIEW-1 L3): synthetic
  // participants with their interactions and answers, the LLM audit rows and
  // the synthetic ranking events. Human participants, imports and participant
  // ranking events stay. Synthetic data is what locks a synthetic study's
  // structure (C14), so once nothing else holds the lock the study can be
  // edited again. Refused while a run is queued or running (it owns the
  // results); a run whose process died is reconciled as failed by the lease
  // sweep within minutes.
  app.delete(
    '/research/experiments/:id/synthetic-results',
    { ...experimentPatchLimit, preHandler: [app.authenticate] },
    async (req) => {
      requireResearcher(req);
      const { id } = IdParam.parse(req.params);
      const ownerId = req.user!.id;
      const result = await prisma.$transaction(async (tx) => {
        // Serializes with saves, joins and run claims, which lock the same row.
        await lockRowForUpdate(tx, 'ResearchExperiment', id);
        const experiment = await tx.researchExperiment.findFirst({
          where: { id, ownerId },
          select: { syntheticRunStatus: true },
        });
        if (!experiment) throw notFound('Experiment not found');
        if (experiment.syntheticRunStatus === 'queued' || experiment.syntheticRunStatus === 'running') {
          throw new AppError(
            409,
            RESEARCH_ERROR_CODES.syntheticRunActive,
            'A synthetic run is queued or running; clear its results once it has finished.',
          );
        }
        const deleted = await deleteSyntheticResults(tx, id);
        await tx.researchExperiment.update({
          where: { id },
          data: {
            syntheticRunStatus: 'idle',
            syntheticRunCompleted: 0,
            syntheticRunTotal: 0,
            syntheticRunError: '',
            syntheticRunLeaseId: '',
            syntheticRunHeartbeatAt: null,
          },
          select: { id: true },
        });
        // Synthetic studies count their persona runs as participants.
        if (deleted.users > 0) {
          await tx.$executeRaw`
            UPDATE "ResearchExperiment" SET "participantCount" = GREATEST(0, "participantCount" - ${deleted.users})
            WHERE "id" = ${id}`;
        }
        const locked = collectionStarted(await dataCollectionState(tx, id));
        return { deleted, locked };
      }, { maxWait: 5_000, timeout: 60_000 });
      forgetCompletionCaches(id);
      return result;
    },
  );
}
