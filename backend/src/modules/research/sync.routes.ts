import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { requireConfirmedEmail, requireResearcher } from '../../lib/authz.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { studyPlatformVideosAvailable } from '../../lib/videos.js';
import { isUniqueConstraintError, lockRowForUpdate, prisma } from '../../lib/prisma.js';
import { enrichResearchExperimentVideoBatch, enrichResearchExperimentVideos } from './enrichment.js';
import { forgetExperimentCaches } from './experiment-caches.js';
import { assertExperimentProjectConfiguration, environmentLimits, pythonProjectsAvailable } from './environments.js';
import { deleteExecutorSandboxes } from './executor-client.js';
import {
  applyShareAlgorithm,
  derivedAlgorithmRows,
  derivedQuestionRows,
  writeImportedTables,
  type ImportedTablesInput,
} from './imported-tables.js';
import { guessableIdsMessage, guessableParticipantIds } from './participant-ids.js';
import { assertPlatformVideosAllowed, platformSelectionIds, syncPlatformVideoCopies } from './platform-video-copies.js';
import { deleteRemovedInvitations, invitationDeliveryConfigured } from './invitations.js';
import { parseStoredProjectFiles } from './project-files.js';
import { publishedAlgorithmArmId, resolvePublishedAlgorithmSnapshots } from './published-algorithms.js';
import { rankingEventSummary } from './ranking-events.js';
import {
  PythonFilterValidationRequestSchema,
  PythonRecommenderClientError,
  validatePythonFilter,
  type PythonFilterValidationResponse,
} from './python-filter-client.js';
import {
  EnrichVideosSchema,
  ExportQuery,
  IdParam,
  MAX_SYNC_BODY_BYTES,
  PageQuery,
  PatchExperimentSchema,
  RESEARCH_ERROR_CODES,
  RESEARCH_SAVE_WARNING_CODES,
  RESEARCH_TABLES,
  SyncSchema,
  TablePageQuery,
  TableParams,
} from './schemas.js';
import {
  algorithmRowPayload,
  databaseExperimentPayload,
  feedbackQuestionPayload,
  omitRawImports,
  toDraft,
  toDraftSummary,
  videoRowPayload,
  videoSummaryPayload,
  videoSummarySelect,
} from './serializers.js';
import {
  LOCKED_MESSAGE_PREFIX,
  collectionStarted,
  dataCollectionState,
  experimentLocked,
  structuralChanges,
  structuralSelect,
  type IncomingStructure,
} from './structural-lock.js';
import { largeSyncBodyGate, releaseLargeSyncSlot } from './sync-body-gate.js';
import {
  OWNER_TABLE_COLUMNS,
  attachmentName,
  countTable,
  csvChunks,
  exportFileTimestamp,
  exportStream,
  jsonArrayChunks,
  ownerRowSerializer,
  readTablePage,
  studyExportMeta,
  studyJsonChunks,
  tableRows,
} from './tables.js';
import {
  databaseSyncLimit,
  enrichmentLimit,
  experimentDeleteLimit,
  experimentPatchLimit,
  exportLimit,
  pageOf,
  pythonServiceUnavailable,
  pythonValidationLimit,
  tableReadLimit,
  updatedAtCursorWhere,
  validateExperimentPythonComponents,
} from './helpers.js';

// Researcher authoring: Python validation, listing, definition/database sync,
// the owner's summary, tables and exports, enrichment, lifecycle patches and
// deletion.

/** At most this many rows come back from one enrichment call. */
const MAX_ENRICHED_ROWS_IN_ANSWER = 200;

async function ownedExperimentOrThrow(id: string, ownerId: string): Promise<{ id: string; dataEpoch: string }> {
  const owned = await prisma.researchExperiment.findFirst({ where: { id, ownerId }, select: { id: true, dataEpoch: true } });
  if (!owned) throw notFound('Experiment database not found');
  return owned;
}

/**
 * `shareData` after a PATCH: an explicit value wins; publishing a study that
 * was not published applies the sharing choice saved with its draft
 * (`shareDataOnPublish`); anything else keeps the stored flag.
 */
function sharingAfterPatch(
  stored: { status: string; shareData: boolean; shareDataOnPublish: boolean },
  body: { status?: string | undefined; shareData?: boolean | undefined },
): boolean {
  if (body.shareData !== undefined) return body.shareData;
  const publishing = body.status === 'published' && stored.status !== 'published';
  return publishing ? stored.shareDataOnPublish : stored.shareData;
}

/** onRequest guard: runs before the body is read. */
async function researcherOnly(req: FastifyRequest): Promise<void> {
  requireResearcher(req);
}

/** Videos participants reported unavailable (`video_unavailable` events), most reported first. */
const MAX_UNAVAILABLE_VIDEO_REPORTS = 200;
function unavailableVideoReports(experimentId: string) {
  return prisma.$queryRaw<Array<{ videoId: string; participants: number; lastReportedAt: string }>>`
    SELECT "videoId", COUNT(DISTINCT "participantId")::int AS "participants", MAX("createdAt") AS "lastReportedAt"
    FROM "ResearchExperimentInteraction"
    WHERE "experimentId" = ${experimentId} AND "eventType" = 'video_unavailable' AND "source" <> 'imported'
    GROUP BY "videoId"
    ORDER BY "participants" DESC, "videoId" ASC
    LIMIT ${MAX_UNAVAILABLE_VIDEO_REPORTS}`;
}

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
      // The builder offers "Videos on this platform" when uploads are on
      // (GET /capabilities) or when there already is a video to pick: a
      // public one, or one of this researcher's unlisted uploads.
      platformVideos: await studyPlatformVideosAvailable(req.user!.id),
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

  // Listing: drafts without the raw import fields (up to ~5 MB each); the
  // complete draft is `GET …/database`.
  app.get('/research/experiments/mine', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const query = PageQuery.parse(req.query ?? {});
    const rows = await prisma.researchExperiment.findMany({
      where: { ownerId: req.user!.id, ...updatedAtCursorWhere(query.cursor) },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      omit: omitRawImports,
    });
    const page = pageOf(rows, query.limit);
    return { items: page.items.map(toDraftSummary), nextCursor: page.nextCursor };
  });

  // Saving a study (API-CONTRACT.md "Saving a study"): the researcher's draft
  // and imports. Authentication runs before the body is read (onRequest), and
  // large bodies queue on a per-replica gate before they are parsed.
  app.put(
    '/research/experiments/:id/database',
    {
      ...databaseSyncLimit,
      onRequest: [app.authenticate, researcherOnly],
      preParsing: [largeSyncBodyGate],
      onResponse: [releaseLargeSyncSlot],
      onRequestAbort: [releaseLargeSyncSlot],
      bodyLimit: MAX_SYNC_BODY_BYTES,
    },
    async (req, reply) => {
      const ownerId = req.user!.id;
      const { id } = IdParam.parse(req.params);
      const body = SyncSchema.parse(req.body);
      if (body.experiment.id !== id) throw badRequest('Experiment id mismatch');
      const existing = await prisma.researchExperiment.findUnique({
        where: { id },
        select: { ownerId: true, syncVersion: true, status: true, publishedAlgorithms: true, customAlgorithmMode: true },
      });
      // A foreign id is indistinguishable from a missing one (no existence oracle).
      if (existing && existing.ownerId !== ownerId) throw notFound('Experiment not found');
      // Creating a study (a new one, or a copy of a shared dataset) needs a confirmed address.
      if (!existing) requireConfirmedEmail(req);
      if (existing && body.experiment.syncVersion !== existing.syncVersion) {
        throw conflict('This experiment changed on the server. Refresh before saving again.');
      }
      if (!existing && body.experiment.syncVersion !== 0) {
        throw conflict('A new experiment must start at sync version 0');
      }
      // A save never publishes, unpublishes or archives an existing experiment
      // (only PATCH does): `status` is refused there, the stored one is kept.
      // A new experiment needs one and starts as a draft or published.
      if (existing && body.experiment.status !== undefined) {
        throw badRequest('experiment.status: A save keeps the status of an existing experiment; change it with PATCH');
      }
      if (!existing && body.experiment.status === undefined) {
        throw badRequest('experiment.status: Required when the save creates the experiment (draft or published)');
      }
      if (!existing && body.experiment.status === 'archived') {
        throw badRequest('experiment.status: A new experiment starts as a draft or published');
      }
      const status = existing ? existing.status : body.experiment.status!;
      const codeOwner = await prisma.researchExperiment.findFirst({
        where: { code: body.experiment.code, id: { not: id } },
        select: { id: true },
      });
      if (codeOwner) throw new AppError(409, RESEARCH_ERROR_CODES.codeTaken, 'That study code is already in use');

      const publishedAlgorithms = await resolvePublishedAlgorithmSnapshots(
        body.experiment.publishedAlgorithms,
        existing?.publishedAlgorithms,
      );
      const experiment = {
        ...body.experiment,
        status,
        publishedAlgorithms,
        // An environment only means something for a project arm; outside
        // project mode an arbitrary (possibly foreign) id must not be stored,
        // or it would pin that environment as "in use".
        customProjectEnvironmentId: body.experiment.customAlgorithmMode === 'project'
          ? body.experiment.customProjectEnvironmentId
          : '',
      };
      await validateExperimentPythonComponents(experiment);
      await assertExperimentProjectConfiguration(experiment, ownerId);

      const now = new Date();
      const nextSyncVersion = (existing?.syncVersion ?? 0) + 1;
      // Raw imports omitted from an existing experiment's save keep their stored value.
      // A platform study's list is its video ids only: a title label after `|`
      // is dropped (titles live in the catalog copies, platform-video-copies.ts).
      const rawVideoIds = experiment.videoIds ?? '';
      const rawImports = {
        ...(experiment.videoIds !== undefined || !existing
          ? { videoIds: experiment.datasetMode === 'platform' ? platformSelectionIds(rawVideoIds) : rawVideoIds }
          : {}),
        ...(experiment.interactions !== undefined || !existing ? { importedInteractions: experiment.interactions ?? '' } : {}),
        ...(experiment.metadata !== undefined || !existing ? { metadata: experiment.metadata ?? '' } : {}),
        ...(experiment.userIds !== undefined || !existing ? { userIds: experiment.userIds ?? '' } : {}),
      };
      // Server-owned: the owner, run state, counters, the sharing flags (PATCH)
      // and the timestamps (a save is "now"; createdAt is set once).
      const commonData = {
        ownerId,
        code: experiment.code,
        name: experiment.name,
        experimentPurpose: experiment.experimentPurpose,
        trainingVideoSelection: experiment.trainingVideoSelection,
        trainingVideoIds: experiment.trainingVideoIds,
        participantInstructions: experiment.participantInstructions,
        consentText: experiment.consentText,
        completionUrl: experiment.completionUrl,
        datasetMode: experiment.datasetMode,
        datasetName: experiment.datasetName,
        ...rawImports,
        videoFormat: experiment.videoFormat,
        participantMode: experiment.participantMode,
        participantEmails: experiment.participantEmails,
        openRouterModel: experiment.openRouterModel,
        syntheticPersonas: experiment.syntheticPersonas,
        syntheticSystemPrompt: experiment.syntheticSystemPrompt,
        syntheticChoicePrompt: experiment.syntheticChoicePrompt,
        syntheticDecisionPrompt: experiment.syntheticDecisionPrompt,
        syntheticQuestionnairePrompt: experiment.syntheticQuestionnairePrompt,
        algorithms: experiment.algorithms,
        publishedAlgorithms,
        algorithmAssignmentMode: experiment.algorithmAssignmentMode,
        customAlgorithmName: experiment.customAlgorithmName,
        customAlgorithmCode: experiment.customAlgorithmCode,
        customAlgorithmMode: experiment.customAlgorithmMode,
        customProjectFiles: experiment.customProjectFiles,
        customProjectEnvironmentId: experiment.customProjectEnvironmentId,
        participantLanguage: experiment.participantLanguage,
        preFilterMethods: experiment.preFilterMethods,
        postFilterMethods: experiment.postFilterMethods,
        customPreFilterName: experiment.customPreFilterName,
        customPreFilterCode: experiment.customPreFilterCode,
        customPostFilterName: experiment.customPostFilterName,
        customPostFilterCode: experiment.customPostFilterCode,
        trainBeforeStart: experiment.trainBeforeStart,
        warmupInteractions: experiment.warmupInteractions,
        warmupVideoIds: experiment.warmupVideoIds,
        warmupMinWatchSeconds: experiment.warmupMinWatchSeconds,
        feedbackTypes: experiment.feedbackTypes,
        interactionDepth: experiment.interactionDepth,
        recommendationLimit: experiment.recommendationLimit,
        endFormEnabled: experiment.endFormEnabled,
        questions: experiment.questions,
        // The draft's sharing choice; `shareData` itself changes only when
        // the study is published (below, and PATCH).
        shareDataOnPublish: experiment.shareDataOnPublish,
        updatedAt: now,
      };

      const configuredArms = [
        // Blank entries are no arm (as in the stored comparison: structural-lock.ts).
        ...experiment.algorithms.map((algorithmId) => algorithmId.trim()).filter(Boolean),
        ...publishedAlgorithms.map((snapshot) => publishedAlgorithmArmId(snapshot.publicationId)),
        ...(experiment.customAlgorithmName.trim() ? [experiment.customAlgorithmName.trim()] : []),
      ];
      // Researcher imports; a table left out of an existing experiment's save
      // keeps its stored rows.
      const tables: ImportedTablesInput = {
        videos: body.database.videos ?? (existing ? undefined : []),
        users: body.database.users ?? (existing ? undefined : []),
        interactions: body.database.interactions ?? (existing ? undefined : []),
      };
      const videosInOrder = tables.videos
        ? [...tables.videos].sort((left, right) =>
          left.position - right.position || (left.videoId < right.videoId ? -1 : left.videoId > right.videoId ? 1 : 0))
        : null;
      const incoming: IncomingStructure = {
        participantMode: experiment.participantMode,
        algorithmAssignmentMode: experiment.algorithmAssignmentMode,
        experimentPurpose: experiment.experimentPurpose,
        arms: configuredArms,
        publishedAlgorithms,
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
        feedbackTypes: experiment.feedbackTypes,
        warmupVideoIds: experiment.warmupVideoIds,
        warmupMinWatchSeconds: experiment.warmupMinWatchSeconds,
        interactionDepth: experiment.interactionDepth,
        trainingVideoSelection: experiment.trainingVideoSelection,
        trainingVideoIds: experiment.trainingVideoIds,
        endFormEnabled: experiment.endFormEnabled,
        questions: experiment.questions,
        consentText: experiment.consentText,
        videos: videosInOrder,
        importedUsers: tables.users ?? null,
        importedInteractions: tables.interactions ?? null,
        rawImports,
      };

      const lockEnvironment = async (tx: Prisma.TransactionClient) => {
        if (!experiment.customProjectEnvironmentId) return;
        // Serializes with environment deletion (C18), which locks the same row.
        const environment = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "ResearchEnvironment"
          WHERE "id" = ${experiment.customProjectEnvironmentId} AND "ownerId" = ${ownerId}
          FOR SHARE`;
        if (environment.length === 0) throw badRequest('customProjectEnvironmentId: Unknown environment');
      };

      let rewroteVideos = false;
      let createdAt = now;
      try {
        await prisma.$transaction(async (tx) => {
          let shareAlgorithm = false;
          let locked = false;
          if (existing) {
            // Joins lock this row too (participant.routes.ts): no participant
            // can join between the lock check below and the write.
            await lockRowForUpdate(tx, 'ResearchExperiment', id);
            const stored = await tx.researchExperiment.findUnique({
              where: { id },
              select: { ...structuralSelect, createdAt: true },
            });
            if (!stored || stored.ownerId !== ownerId) throw notFound('Experiment not found');
            if (stored.syncVersion !== existing.syncVersion) {
              throw conflict('This experiment changed on the server. Refresh before saving again.');
            }
            if (stored.syntheticRunStatus === 'queued' || stored.syntheticRunStatus === 'running') {
              throw experimentLocked(
                'A synthetic run is queued or running and reads this configuration; save again when it has finished.',
              );
            }
            locked = collectionStarted(await dataCollectionState(tx, id));
            if (locked) {
              const changes = await structuralChanges(tx, id, stored, incoming);
              if (changes.length > 0) throw experimentLocked(`${LOCKED_MESSAGE_PREFIX} Changed: ${changes.join(', ')}.`);
            }
            await lockEnvironment(tx);
            const claimed = await tx.researchExperiment.updateMany({
              where: { id, ownerId, syncVersion: existing.syncVersion },
              // Run state, participant counts, the sharing flags and the
              // status are server-owned (they change through PATCH only).
              data: { ...commonData, syncVersion: nextSyncVersion },
            });
            if (claimed.count !== 1) throw conflict('This experiment changed on the server. Refresh before saving again.');
            shareAlgorithm = stored.shareAlgorithm;
            createdAt = stored.createdAt;
            // Contract C16: emails removed from the study lose their invitation now.
            await deleteRemovedInvitations(tx, id, experiment.participantEmails);
          } else {
            await lockEnvironment(tx);
            await tx.researchExperiment.create({
              data: {
                id,
                ...commonData,
                status,
                // A new experiment is shared only when it is created
                // published with the draft's sharing choice on; it starts
                // without run state or participants; its timestamps are the
                // server's.
                shareData: status === 'published' && experiment.shareDataOnPublish,
                shareAlgorithm: false,
                syntheticRunStatus: 'idle',
                syntheticRunCompleted: 0,
                syntheticRunTotal: 0,
                syntheticRunError: '',
                participantCount: 0,
                nextAssignmentIndex: 0,
                syncVersion: nextSyncVersion,
                createdAt: now,
              },
              select: { id: true },
            });
          }
          // After data collection started the imported tables stay exactly as
          // stored (the lock above refused any change to them).
          if (!locked) {
            // New platform videos follow the picker's rules; their catalog
            // rows stay locked until this save commits.
            if (tables.videos) await assertPlatformVideosAllowed(tx, id, ownerId, tables.videos);
            await writeImportedTables(tx, id, tables);
            rewroteVideos = tables.videos !== undefined;
            // Platform rows carry the catalog's details, never the client's.
            if (tables.videos) await syncPlatformVideoCopies(tx, { experimentId: id });
          }
          // Arm and questionnaire rows are derived from the draft (their ids
          // and structure are locked above; labels and wording may change).
          await tx.researchExperimentAlgorithm.deleteMany({ where: { experimentId: id } });
          const arms = derivedAlgorithmRows(experiment, shareAlgorithm);
          if (arms.length > 0) {
            await tx.researchExperimentAlgorithm.createMany({ data: arms.map((arm) => ({ ...arm, experimentId: id })) });
          }
          await tx.researchExperimentFeedbackQuestion.deleteMany({ where: { experimentId: id } });
          const questions = derivedQuestionRows(experiment.questions);
          if (questions.length > 0) {
            await tx.researchExperimentFeedbackQuestion.createMany({
              data: questions.map((question) => ({ ...question, experimentId: id })),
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
          if (!existing) throw conflict('This experiment was created by another request. Refresh before saving again.');
          throw conflict('An imported row identifier is already in use');
        }
        throw error;
      }

      forgetExperimentCaches(id);
      if (rewroteVideos) {
        void enrichResearchExperimentVideos(id, { force: false, logger: app.log }).catch((err) => {
          app.log.warn({ err, experimentId: id }, 'scheduled video enrichment failed');
        });
      }
      // A saved project arm (files, environment or dataset changed: every save
      // bumps the dataset version) must not keep serving from a warm sandbox.
      if (existing && (existing.customAlgorithmMode === 'project' || experiment.customAlgorithmMode === 'project')) {
        void deleteExecutorSandboxes(id, app.log);
      }

      const warnings: Array<{ code: string; message: string }> = [];
      if (experiment.algorithmAssignmentMode === 'manual') {
        const importedIds = tables.users
          ? tables.users.map((user) => user.userId)
          : (await prisma.researchExperimentUser.findMany({
              where: { experimentId: id, source: 'imported' },
              select: { participantId: true },
            })).map((row) => row.participantId);
        const report = guessableParticipantIds(importedIds);
        if (report) warnings.push({ code: RESEARCH_SAVE_WARNING_CODES.guessableParticipantIds, message: guessableIdsMessage(report) });
      }

      return reply.status(200).send({
        syncVersion: nextSyncVersion,
        status,
        createdAt: createdAt.toISOString(),
        updatedAt: now.toISOString(),
        warnings,
      });
    },
  );

  // The owner's study summary (contract C15): the complete draft, videos
  // without provider metadata, arms and questions, plus table sizes. Result
  // tables are read page by page or exported.
  app.get('/research/experiments/:id/database', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const row = await prisma.researchExperiment.findFirst({ where: { id, ownerId: req.user!.id } });
    if (!row) throw notFound('Experiment database not found');
    const [videos, algorithms, questions, counts, unavailableVideos] = await Promise.all([
      prisma.researchExperimentVideo.findMany({
        where: { experimentId: id },
        orderBy: [{ position: 'asc' }, { videoId: 'asc' }],
        select: videoSummarySelect,
      }),
      prisma.researchExperimentAlgorithm.findMany({ where: { experimentId: id }, orderBy: { algorithmId: 'asc' } }),
      prisma.researchExperimentFeedbackQuestion.findMany({
        where: { experimentId: id },
        orderBy: [{ position: 'asc' }, { questionId: 'asc' }],
      }),
      Promise.all(([
        'videos',
        'users',
        'interactions',
        'questionnaireResponses',
        'syntheticLlmCalls',
        'rankingEvents',
      ] as const).map(async (table) => [table, await countTable(table, id)] as const)),
      unavailableVideoReports(id),
    ]);
    return {
      experiment: toDraft(row),
      database: {
        experiment: databaseExperimentPayload(row),
        videos: videos.map(videoSummaryPayload),
        algorithms: algorithms.map(algorithmRowPayload),
        feedbackQuestions: questions.map(feedbackQuestionPayload),
      },
      counts: Object.fromEntries(counts),
      // Videos participants could not play (each such video is skipped for
      // that participant's progress, contract C12).
      unavailableVideos,
    };
  });

  app.get('/research/experiments/:id/tables/:table', { ...tableReadLimit, preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id, table } = TableParams.parse(req.params);
    const query = TablePageQuery.parse(req.query ?? {});
    const owned = await ownedExperimentOrThrow(id, req.user!.id);
    return readTablePage(table, { experimentId: id, dataEpoch: owned.dataEpoch, scope: 'owner' }, {
      limit: query.limit,
      ...(query.cursor ? { cursor: query.cursor } : {}),
      serialize: ownerRowSerializer(table),
      filter: { source: query.source },
    });
  });

  // Every ranking event aggregated server-side (arm × source × outcome ×
  // reason, warnings, time range) for the dashboard, whatever the volume.
  app.get('/research/experiments/:id/ranking-summary', { ...tableReadLimit, preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    await ownedExperimentOrThrow(id, req.user!.id);
    return rankingEventSummary(id);
  });

  app.get('/research/experiments/:id/export', { ...exportLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const query = ExportQuery.parse(req.query ?? {});
    const row = await prisma.researchExperiment.findFirst({
      where: { id, ownerId: req.user!.id },
      ...(query.table ? { omit: omitRawImports } : {}),
    });
    if (!row) throw notFound('Experiment database not found');
    const table = query.table;
    // The file name says what was exported and when (UTC): CODE-table[-source]-20261001T143005Z.csv.
    const generatedAt = new Date();
    const stamp = exportFileTimestamp(generatedAt);
    let chunks: AsyncIterable<string>;
    let filename: string;
    if (table) {
      const batches = tableRows(table, id, ownerRowSerializer(table), { source: query.source });
      chunks = query.format === 'csv' ? csvChunks(OWNER_TABLE_COLUMNS[table], batches) : jsonArrayChunks(batches);
      filename = attachmentName([row.code, table, ...(query.source ? [query.source] : []), stamp], query.format);
    } else {
      chunks = studyJsonChunks(
        studyExportMeta('owner', row, generatedAt),
        toDraft(row as Parameters<typeof toDraft>[0]),
        RESEARCH_TABLES.map((name) => ({
          name,
          batches: () => tableRows(name, id, ownerRowSerializer(name)),
        })),
      );
      filename = attachmentName([row.code, stamp], 'json');
    }
    reply
      .header('content-type', query.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${filename}"`)
      .header('cache-control', 'no-store');
    return reply.send(exportStream(chunks));
  });

  app.post('/research/experiments/:id/videos/enrich', { ...enrichmentLimit, preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const body = EnrichVideosSchema.parse(req.body ?? {});
    await ownedExperimentOrThrow(id, req.user!.id);

    const startedAt = new Date().toISOString();
    const { summary, videoIds } = await enrichResearchExperimentVideoBatch(id, {
      force: body.force,
      limit: body.limit,
      logger: app.log,
      youtubeApiKey: body.youtubeApiKey,
    });
    // The rows this call enriched, plus rows other claimants (a save's batch,
    // the worker) finished while it waited.
    const rows = await prisma.researchExperimentVideo.findMany({
      where: {
        experimentId: id,
        OR: [
          { videoId: { in: videoIds } },
          { enrichedAt: { gte: startedAt }, enrichmentStatus: { notIn: ['pending', 'enriching'] } },
        ],
      },
      orderBy: [{ position: 'asc' }, { videoId: 'asc' }],
      take: MAX_ENRICHED_ROWS_IN_ANSWER,
    });
    return { summary, videos: rows.map(videoRowPayload) };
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
        shareDataOnPublish: true,
        customAlgorithmMode: true,
        customAlgorithmName: true,
        customProjectFiles: true,
        customProjectEnvironmentId: true,
      },
    });
    if (!existing) throw notFound('Experiment not found');
    const resultingStatus = body.status ?? existing.status;
    // Publishing needs a confirmed address; unpublishing, archiving and sharing choices do not.
    if (resultingStatus === 'published' && existing.status !== 'published') requireConfirmedEmail(req);
    if (sharingAfterPatch(existing, body) && resultingStatus !== 'published') {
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
    await prisma.$transaction(async (tx) => {
      // Re-checked on the locked row: two concurrent PATCHes (archive and
      // share) cannot both pass a check made on a pre-read (REVIEW-1B risk 4),
      // and publishing applies the sharing choice stored at that moment.
      await lockRowForUpdate(tx, 'ResearchExperiment', id);
      const current = await tx.researchExperiment.findFirst({
        where: { id, ownerId: req.user!.id },
        select: { status: true, shareData: true, shareDataOnPublish: true },
      });
      if (!current) throw notFound('Experiment not found');
      const nextStatus = body.status ?? current.status;
      const nextShareData = sharingAfterPatch(current, body);
      if (nextShareData && nextStatus !== 'published') {
        throw badRequest('Only published experiments can share a public dataset');
      }
      const data = {
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(nextShareData !== current.shareData ? { shareData: nextShareData } : {}),
        // An explicit choice on a (still) published study becomes the study's
        // choice; a withdrawal that comes with unpublishing or archiving
        // keeps the choice for the next publication.
        ...(body.shareData !== undefined && nextStatus === 'published' ? { shareDataOnPublish: body.shareData } : {}),
        ...(body.shareAlgorithm !== undefined ? { shareAlgorithm: body.shareAlgorithm } : {}),
        updatedAt: new Date(),
        syncVersion: { increment: 1 },
      };
      const result = await tx.researchExperiment.updateMany({ where: { id, ownerId: req.user!.id }, data });
      if (result.count === 0) throw notFound('Experiment not found');
      // The arm rows' `shared` flag follows the experiment's.
      if (body.shareAlgorithm !== undefined) await applyShareAlgorithm(tx, id, body.shareAlgorithm);
    }, { maxWait: 5_000, timeout: 15_000 });
    forgetExperimentCaches(id);
    const updated = await prisma.researchExperiment.findUniqueOrThrow({ where: { id }, omit: omitRawImports });
    if (resultingStatus === 'archived' && existing.status !== 'archived' && existing.customAlgorithmMode === 'project') {
      void deleteExecutorSandboxes(id, app.log);
    }
    // Without the raw import fields, like `mine`.
    return { experiment: toDraftSummary(updated) };
  });

  app.delete('/research/experiments/:id', { ...experimentDeleteLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const removed = await prisma.researchExperiment.deleteMany({ where: { id, ownerId: req.user!.id } });
    if (removed.count === 0) throw notFound('Experiment not found');
    forgetExperimentCaches(id);
    void deleteExecutorSandboxes(id, app.log);
    return reply.status(204).send();
  });
}
