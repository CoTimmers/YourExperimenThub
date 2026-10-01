import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { isUniqueConstraintError, prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { invitationTokenHash, isInvitationExpired } from './invitations.js';
import {
  EMPTY_PROGRESS,
  STUDY_NOT_FOUND_MESSAGE,
  boundParticipant,
  boundParticipantRow,
  derivedParticipantId,
  participantProgress,
  participantUserSelect,
  progressExperimentSelect,
  resolveStudyAccess,
  studyAccessSelect,
  type ParticipantUser,
} from './participant-access.js';
import { completionExperimentSelect, videoProgress } from './completion.js';
import { participantCompletionUrl } from './completion-url.js';
import { consentTextHash, recordedConsent } from './consent.js';
import { lockParticipantBinding, lostBindingError } from './participant-binding.js';
import { rankExperimentSelect, rankParticipantSlate } from './participant-ranking.js';
import { encodeQuestionnaireAnswer, isScaleQuestion } from './questionnaire.js';
import { guardParticipantRanking } from './rank-guard.js';
import {
  AcceptInvitationSchema,
  CodeParam,
  IdParam,
  ParticipantAssignmentSchema,
  ParticipantExperimentRankSchema,
  ParticipantInteractionSchema,
  QuestionnaireSubmissionSchema,
  RESEARCH_ERROR_CODES,
  type ParticipantSource,
} from './schemas.js';
import { questionnaireResponsePayload } from './serializers.js';
import { etagMatches, participantStudyPayload } from './study-payload.js';
import { normalizeVideoIdList } from './video-ids.js';
import {
  configuredAlgorithmIds,
  invitationAcceptLimit,
  participantAssignmentLimit,
  participantInteractionLimit,
  participantRankingLimit,
  questionnaireLimit,
} from './helpers.js';

// Participant-facing study access, assignment, progress, ranking, interaction
// and questionnaire submission, plus invitation acceptance.

const JOIN_TRANSACTION = { maxWait: 5_000, timeout: 15_000 } as const;

/** `profile` sent for an imported participant row (manual claim or re-join): 400, the import is kept. */
const IMPORTED_PROFILE_MESSAGE = 'The profile of an imported participant is set by the research team and cannot be sent';

/** Experiment columns the join reads before its transaction (no raw imports). */
const assignmentSelect = {
  ...studyAccessSelect,
  ...progressExperimentSelect,
  algorithms: true,
  publishedAlgorithms: true,
  customAlgorithmName: true,
  algorithmAssignmentMode: true,
  consentText: true,
  completionUrl: true,
} satisfies Prisma.ResearchExperimentSelect;

/** Arm configuration (and consent text) re-read under the experiment row lock taken by the join. */
interface LockedJoinConfig {
  nextAssignmentIndex: number;
  status: string;
  participantMode: string;
  algorithmAssignmentMode: string;
  experimentPurpose: string;
  algorithms: Prisma.JsonValue;
  publishedAlgorithms: Prisma.JsonValue;
  customAlgorithmName: string;
  consentText: string;
}

/**
 * Informed consent (API-CONTRACT.md "Informed consent"): the first join of a
 * study with a consent text must carry the participant's agreement — the
 * `consentTextHash` of the payload they read. Missing: `409 CONSENT_REQUIRED`
 * (the web app shows the consent step); another text (edited since the page
 * loaded): `409 CONSENT_CHANGED`. Nothing is written either way.
 */
function assertConsent(consentText: string, agreedHash: string | undefined): void {
  const current = consentTextHash(consentText);
  if (!current) return;
  if (!agreedHash) {
    throw new AppError(409, RESEARCH_ERROR_CODES.consentRequired, 'This study asks for your consent before you take part.');
  }
  if (agreedHash !== current) {
    throw new AppError(
      409,
      RESEARCH_ERROR_CODES.consentChanged,
      'The consent information of this study changed. Read it again before you take part.',
    );
  }
}

/**
 * The account's "may contact me again" consent, snapshotted on the row a
 * first join creates. Read under a share lock of the account row: a
 * withdrawal (PATCH /account) updates that row first, then every study row
 * of the account, so it either precedes this read or waits for the new row.
 */
async function accountContactConsent(tx: Prisma.TransactionClient, accountId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<Array<{ contactAgain: boolean }>>`
    SELECT "contactAgain" FROM "User" WHERE "id" = ${accountId} FOR SHARE`;
  return row?.contactAgain ?? false;
}

function armIds(config: {
  experimentPurpose: string;
  algorithms: Prisma.JsonValue;
  publishedAlgorithms: Prisma.JsonValue;
  customAlgorithmName: string;
}): string[] {
  return config.experimentPurpose === 'training' ? ['data-collection'] : configuredAlgorithmIds(config);
}

/**
 * The atomic part of a join (contract C15): one `UPDATE … RETURNING` bumps the
 * round-robin index and the participant count and returns the arm
 * configuration under the row lock, so a concurrent structural save (which
 * locks the same row) either precedes the join entirely or sees it.
 */
/**
 * How long a join waits for the experiment row lock (REVIEW-1B nit): a save
 * of a large import holds it for up to its transaction timeout, so a join
 * gives up early with 503 STUDY_BUSY + Retry-After instead of failing on its
 * own transaction timeout. Tests shorten it.
 */
export const joinLockTiming = { lockTimeoutMs: 5_000 };
const JOIN_RETRY_AFTER_SECONDS = 2;

/** Postgres `lock_not_available` (SET LOCAL lock_timeout expired), however Prisma wraps it. */
function isLockTimeout(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const meta = (error as { meta?: { code?: unknown } }).meta;
  if (meta?.code === '55P03') return true;
  const message = String((error as { message?: unknown }).message ?? '');
  return message.includes('55P03') || /lock timeout/i.test(message);
}

async function lockJoinConfig(
  tx: Prisma.TransactionClient,
  experimentId: string,
  increments: { assignmentIndex: number; participantCount: number },
): Promise<LockedJoinConfig> {
  await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${Math.max(1, Math.floor(joinLockTiming.lockTimeoutMs))}ms'`);
  const [config] = await tx.$queryRaw<LockedJoinConfig[]>`
    UPDATE "ResearchExperiment"
    SET "nextAssignmentIndex" = "nextAssignmentIndex" + ${increments.assignmentIndex},
        "participantCount" = "participantCount" + ${increments.participantCount}
    WHERE "id" = ${experimentId}
    RETURNING "nextAssignmentIndex", "status"::text AS "status", "participantMode"::text AS "participantMode",
      "algorithmAssignmentMode"::text AS "algorithmAssignmentMode", "experimentPurpose"::text AS "experimentPurpose",
      "algorithms", "publishedAlgorithms", "customAlgorithmName", "consentText"`;
  if (!config) throw notFound(STUDY_NOT_FOUND_MESSAGE);
  return config;
}

class JoinRaceError extends Error {}
/** The imported row was claimed between the pre-check and the claim (by this account or another one). */
class ClaimRaceError extends Error {}

/**
 * The join re-checks, under the experiment row lock, what the access check
 * read before it: a non-owner may only join a published, non-synthetic study
 * (a concurrent PATCH may have unpublished it) and, for an invitation study,
 * only with an invitation that still exists (a concurrent save may have
 * removed the email). Refusals are the same 404 as an unknown study.
 */
async function recheckAccessUnderLock(
  tx: Prisma.TransactionClient,
  config: LockedJoinConfig,
  experimentId: string,
  accountId: string,
  owner: boolean,
): Promise<void> {
  if (owner) return;
  if (config.status !== 'published' || config.participantMode === 'synthetic') throw notFound(STUDY_NOT_FOUND_MESSAGE);
  if (config.participantMode === 'emailInvites') {
    const invitation = await tx.researchExperimentInvitation.findFirst({
      where: { experimentId, acceptedByUserId: accountId, acceptedAt: { not: null } },
      select: { id: true },
    });
    if (!invitation) throw notFound(STUDY_NOT_FOUND_MESSAGE);
  }
}

export default async function participantRoutes(app: FastifyInstance) {
  app.get('/research/experiments/code/:code', { preHandler: [app.optionalAuth] }, async (req, reply) => {
    const { code } = CodeParam.parse(req.params);
    const experiment = await prisma.researchExperiment.findFirst({
      where: { code, status: 'published' },
      select: { ...studyAccessSelect, dataEpoch: true, syncVersion: true, updatedAt: true },
    });
    if (!experiment) throw notFound(STUDY_NOT_FOUND_MESSAGE);
    // Invite-only and synthetic studies answer exactly like an unknown code.
    await resolveStudyAccess(experiment, req.user, { participantAccount: false });
    const payload = await participantStudyPayload(experiment);
    reply.header('etag', payload.etag);
    // Access depends on the caller: never shared by caches, always revalidated.
    reply.header('cache-control', 'private, no-cache');
    reply.header('vary', 'Authorization');
    if (etagMatches(req.headers['if-none-match'], payload.etag)) return reply.status(304).send();
    return reply.type('application/json; charset=utf-8').send(payload.body);
  });

  app.post(
    '/research/experiments/:id/assignment',
    { ...participantAssignmentLimit, preHandler: [app.authenticate], bodyLimit: 64 * 1024 },
    async (req) => {
      const { id } = IdParam.parse(req.params);
      const body = ParticipantAssignmentSchema.parse(req.body ?? {});
      const account = req.user!;
      const experiment = await prisma.researchExperiment.findUnique({ where: { id }, select: assignmentSelect });
      if (!experiment) throw notFound(STUDY_NOT_FOUND_MESSAGE);
      const access = await resolveStudyAccess(experiment, account, { participantAccount: true });
      const manual = experiment.algorithmAssignmentMode === 'manual';
      if (armIds(experiment).length === 0) throw badRequest('This experiment has no configured algorithm arms');

      const respond = async (row: ParticipantUser) => {
        const progress = await participantProgress(experiment, row.participantId);
        return {
          participantId: row.participantId,
          externalId: row.externalId,
          algorithmId: row.algorithmId,
          assignmentSource: row.assignmentSource,
          progress,
          // Only once the server counts the study as completed (API-CONTRACT.md "Completion URL").
          completionUrl: participantCompletionUrl(experiment.completionUrl, progress, row),
          // The owner's own rows are real study data; the UI warns about them.
          ownerParticipant: access.owner,
        };
      };

      // An imported participant's profile is research data the team imported
      // (contract C12): neither the claim nor a re-join may replace it.
      const refuseImportedProfile = (row: Pick<ParticipantUser, 'source'>) => {
        if (body.profile !== undefined && row.source === 'imported') throw badRequest(IMPORTED_PROFILE_MESSAGE);
      };

      const rejoin = async (existing: ParticipantUser) => {
        refuseImportedProfile(existing);
        if (body.externalId !== undefined && body.externalId !== existing.externalId) {
          if (manual || existing.source === 'imported') {
            throw conflict('This account already joined the study with another participant identifier');
          }
          // The recruitment id may be corrected until the participant produced data.
          const started = await prisma.researchExperimentInteraction.findFirst({
            where: { experimentId: id, participantId: existing.participantId, source: { not: 'imported' } },
            select: { interactionId: true },
          });
          if (started) throw conflict('The participant identifier cannot change after the study started');
        }
        const data = {
          ...(body.profile !== undefined ? { profile: body.profile } : {}),
          ...(body.externalId !== undefined && !manual && existing.source !== 'imported' ? { externalId: body.externalId } : {}),
        };
        if (Object.keys(data).length === 0) return existing;
        // Conditional on the binding: a participation withdrawn or anonymized
        // since it was read is not written back.
        const updated = await prisma.researchExperimentUser.updateMany({
          where: { experimentId: id, participantId: existing.participantId, accountId: account.id },
          data,
        });
        if (updated.count !== 1) throw await lostBindingError(account.id);
        return { ...existing, ...(data.externalId !== undefined ? { externalId: data.externalId } : {}) };
      };

      const existing = await boundParticipantRow(id, account.id);
      if (existing) return respond(await rejoin(existing));

      // A first join records the participant's consent to the study's text
      // (checked again under the row lock below: a save may change the text
      // until the first participant joined).
      assertConsent(experiment.consentText, body.consentTextHash);

      // The owner's own session is study data but not a participant: it
      // neither counts as one nor consumes a round-robin slot.
      const participantIncrement = access.owner ? 0 : 1;
      const joinedAt = new Date().toISOString();
      let row: ParticipantUser;
      try {
        if (manual) {
          // Manual assignment (C12): claim an imported participant row by its id.
          const externalId = body.externalId;
          if (!externalId) throw badRequest('Enter the participant identifier the research team gave you');
          const imported = await prisma.researchExperimentUser.findUnique({
            where: { experimentId_participantId: { experimentId: id, participantId: externalId } },
            select: participantUserSelect,
          });
          if (!imported || imported.source !== 'imported') throw notFound('Unknown participant identifier');
          if (imported.accountId && imported.accountId !== account.id) {
            throw conflict('That participant identifier is already bound to another account');
          }
          refuseImportedProfile(imported);
          row = await prisma.$transaction(async (tx) => {
            const config = await lockJoinConfig(tx, id, { assignmentIndex: 0, participantCount: participantIncrement });
            await recheckAccessUnderLock(tx, config, id, account.id, access.owner);
            if (config.algorithmAssignmentMode !== 'manual') throw new JoinRaceError();
            assertConsent(config.consentText, body.consentTextHash);
            const contactAgain = await accountContactConsent(tx, account.id);
            if (!armIds(config).includes(imported.algorithmId)) {
              throw badRequest('No valid manual algorithm assignment exists for this participant');
            }
            // The imported row keeps its algorithmId and source; only the
            // binding and the participant's own fields are written.
            const claimed = await tx.researchExperimentUser.updateMany({
              where: { experimentId: id, participantId: imported.participantId, accountId: null, source: 'imported' },
              data: {
                accountId: account.id,
                externalId,
                assignmentSource: 'manual',
                contactAgain,
                ...recordedConsent(config.consentText, new Date()),
              },
            });
            // Claimed meanwhile: roll back (the participant count included) and
            // decide below whether it was this account (idempotent) or another.
            if (claimed.count !== 1) throw new ClaimRaceError();
            // An import without a join time gets the claim time.
            await tx.researchExperimentUser.updateMany({
              where: { experimentId: id, participantId: imported.participantId, joinedAt: '' },
              data: { joinedAt },
            });
            return tx.researchExperimentUser.findUniqueOrThrow({
              where: { experimentId_participantId: { experimentId: id, participantId: imported.participantId } },
              select: participantUserSelect,
            });
          }, JOIN_TRANSACTION);
        } else {
          const participantId = access.invitation?.participantId ?? derivedParticipantId(id, account.id);
          const source: ParticipantSource = access.owner ? 'owner' : access.invitation ? 'invited' : 'open';
          row = await prisma.$transaction(async (tx) => {
            const config = await lockJoinConfig(tx, id, {
              assignmentIndex: access.owner ? 0 : 1,
              participantCount: participantIncrement,
            });
            await recheckAccessUnderLock(tx, config, id, account.id, access.owner);
            if (config.algorithmAssignmentMode === 'manual' || config.participantMode !== experiment.participantMode) {
              throw new JoinRaceError();
            }
            assertConsent(config.consentText, body.consentTextHash);
            const arms = armIds(config);
            if (arms.length === 0) throw badRequest('This experiment has no configured algorithm arms');
            // A participant takes the slot the increment reserved; the owner
            // previews the arm of the next slot without taking it.
            const slot = access.owner ? config.nextAssignmentIndex : config.nextAssignmentIndex - 1;
            const algorithmId = arms.length === 1 ? arms[0]! : arms[slot % arms.length]!;
            return tx.researchExperimentUser.create({
              data: {
                experimentId: id,
                participantId,
                externalId: body.externalId ?? '',
                accountId: account.id,
                source,
                profile: body.profile ?? '',
                contactAgain: await accountContactConsent(tx, account.id),
                algorithmId,
                assignmentSource: arms.length === 1 ? 'single' : 'roundRobin',
                joinedAt,
                ...recordedConsent(config.consentText, new Date(joinedAt)),
              },
              select: participantUserSelect,
            });
          }, JOIN_TRANSACTION);
        }
      } catch (error) {
        if (error instanceof JoinRaceError) throw conflict('The study settings changed while joining; retry.');
        if (isLockTimeout(error)) {
          throw new AppError(
            503,
            RESEARCH_ERROR_CODES.studyBusy,
            'The study is being updated right now; retry in a few seconds.',
            { 'retry-after': String(JOIN_RETRY_AFTER_SECONDS) },
          );
        }
        if (error instanceof ClaimRaceError) {
          // A concurrent claim of the same account (double submit, retry) is
          // the same join: answer it like a re-join (contract C12).
          const raced = await boundParticipantRow(id, account.id);
          if (raced) return respond(await rejoin(raced));
          throw conflict('That participant identifier is already bound to another account');
        }
        if (!isUniqueConstraintError(error)) throw error;
        // Another request of the same account joined first: that binding wins.
        const raced = await boundParticipantRow(id, account.id);
        if (raced) return respond(await rejoin(raced));
        throw conflict('That participant identifier is already in use in this study');
      }
      return respond(row);
    },
  );

  app.get('/research/experiments/:id/progress', { preHandler: [app.authenticate] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const experiment = await prisma.researchExperiment.findUnique({
      where: { id },
      select: { ...studyAccessSelect, ...progressExperimentSelect, completionUrl: true },
    });
    if (!experiment) throw notFound(STUDY_NOT_FOUND_MESSAGE);
    const access = await resolveStudyAccess(experiment, req.user!, { participantAccount: true });
    const assignment = await boundParticipantRow(id, req.user!.id);
    if (!assignment) {
      // Owner preview: nothing is stored for a preview, and it never leaves for the completion URL.
      if (access.owner) return { participantId: '', progress: EMPTY_PROGRESS, preview: true, completionUrl: '' };
      throw forbidden('Request a participant assignment before reading study progress');
    }
    const progress = await participantProgress(experiment, assignment.participantId);
    return {
      participantId: assignment.participantId,
      progress,
      preview: false,
      // The participant's own completion link, only once the study is completed (API-CONTRACT.md "Completion URL").
      completionUrl: participantCompletionUrl(experiment.completionUrl, progress, assignment),
    };
  });

  app.post(
    '/research/experiments/code/:code/rank',
    { ...participantRankingLimit, preHandler: [app.authenticate], bodyLimit: 3 * 1024 * 1024 },
    async (req) => {
      const { code } = CodeParam.parse(req.params);
      const body = ParticipantExperimentRankSchema.parse(req.body);
      const account = req.user!;
      const experiment = await prisma.researchExperiment.findUnique({ where: { code }, select: rankExperimentSelect });
      if (!experiment) throw notFound(STUDY_NOT_FOUND_MESSAGE);
      const configuredArms = new Set(configuredAlgorithmIds(experiment));

      let participantId: string;
      let algorithmId: string;
      if (body.preview) {
        // Owner preview (C13): any configured arm, drafts included, nothing recorded.
        const access = await resolveStudyAccess(experiment, account, { participantAccount: false });
        if (!access.owner) throw forbidden('Only the experiment owner can preview rankings');
        if (experiment.experimentPurpose !== 'recommender') {
          throw badRequest('This experiment does not use recommendation ranking');
        }
        algorithmId = body.algorithmId!;
        if (!configuredArms.has(algorithmId)) throw badRequest('The selected algorithm is not configured for this experiment');
        participantId = body.participantId ?? 'preview';
      } else {
        const { assignment } = await boundParticipant(experiment, account, body.participantId!);
        if (experiment.experimentPurpose !== 'recommender') {
          throw badRequest('This experiment does not use recommendation ranking');
        }
        if (body.algorithmId !== undefined && !configuredArms.has(body.algorithmId)) {
          throw badRequest('The selected algorithm is not configured for this experiment');
        }
        if (body.algorithmId !== undefined && body.algorithmId !== assignment.algorithmId) {
          throw forbidden('The selected algorithm does not match this participant assignment');
        }
        algorithmId = assignment.algorithmId;
        participantId = assignment.participantId;
      }

      const guardKey = body.preview
        ? `${experiment.id}\u0000preview\u0000${account.id}`
        : `${experiment.id}\u0000${participantId}`;
      const fingerprint = createHash('sha256').update(JSON.stringify([
        algorithmId,
        body.candidateIds ?? null,
        body.sourceVideoId ?? null,
        body.limit,
        body.preview,
      ])).digest('hex');
      return guardParticipantRanking(guardKey, fingerprint, () => rankParticipantSlate({
        experiment,
        participantId,
        ...(body.preview ? {} : { accountId: account.id }),
        algorithmId,
        ...(body.candidateIds ? { candidateIds: body.candidateIds } : {}),
        ...(body.sourceVideoId ? { sourceVideoId: body.sourceVideoId } : {}),
        limit: body.limit,
        preview: body.preview,
        logger: app.log,
      }));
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
        include: {
          experiment: {
            select: { id: true, code: true, name: true, status: true, participantMode: true, participantLanguage: true },
          },
        },
      });
      // An invitation whose email was removed from the study no longer exists
      // (deleted when the list is saved, contract C16).
      if (
        !invitation
        || invitation.experiment.status !== 'published'
        || invitation.experiment.participantMode !== 'emailInvites'
      ) {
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
          select: { id: true },
        });
      }
      return {
        experimentId: invitation.experimentId,
        participantId: invitation.participantId,
        code: invitation.experiment.code,
        studyName: invitation.experiment.name,
        // The invitation and study pages speak the study's language.
        participantLanguage: invitation.experiment.participantLanguage,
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
        throw badRequest('The interaction participant must match the submitted participant reference');
      }
      const experiment = await prisma.researchExperiment.findUnique({
        where: { id },
        select: { ...studyAccessSelect, ...completionExperimentSelect, interactionDepth: true },
      });
      if (!experiment) throw notFound(STUDY_NOT_FOUND_MESSAGE);
      const { assignment } = await boundParticipant(experiment, req.user!, body.user.userId);

      const interaction = body.interaction;
      if (interaction.algorithmId.trim() && interaction.algorithmId.trim() !== assignment.algorithmId) {
        throw forbidden('The interaction algorithm does not match this participant assignment');
      }
      // Ids are the study's video ids as they are (the schema refused other forms).
      const videoId = interaction.videoId.trim();
      const recommendedVideoIds = normalizeVideoIdList(interaction.recommendedVideoIds);
      const referencedVideoIds = Array.from(new Set([
        ...(videoId ? [videoId] : []),
        ...recommendedVideoIds.split('|').filter(Boolean),
      ]));
      if (referencedVideoIds.length > 0) {
        const memberRows = await prisma.researchExperimentVideo.findMany({
          where: { experimentId: id, videoId: { in: referencedVideoIds } },
          select: { videoId: true },
        });
        const members = new Set(memberRows.map((row) => row.videoId));
        if (referencedVideoIds.some((referenced) => !members.has(referenced))) {
          throw badRequest('Interactions may only reference videos that belong to this experiment');
        }
      }

      // Server time is authoritative: a client-supplied createdAt would let a
      // participant reorder the ranking history the recommender sees. Only the
      // interaction is written: the participant row (profile, contactAgain,
      // arm) belongs to the assignment (contract C12).
      //
      // A re-post of a stored interactionId (API-CONTRACT.md "Participant
      // events"): the same content is an idempotent retry (200, stored
      // createdAt); a `watch_time` of the same viewing (same participant,
      // video) merges into the stored row, keeping the larger watch time and
      // that report's metadata (one row per viewing, never decreasing); any
      // other difference is 409 INTERACTION_CONFLICT.
      const content: StoredInteractionContent = {
        participantId: assignment.participantId,
        videoId,
        eventType: interaction.eventType,
        rating: interaction.rating,
        liked: interaction.liked,
        watchTimeMs: interaction.watchTimeMs,
        rank: interaction.rank,
        recommendationSetId: interaction.recommendationSetId,
        recommendedVideoIds,
        recommendationLatencyMs: interaction.recommendationLatencyMs,
        textFeedback: interaction.textFeedback,
        metadata: interaction.metadata,
      };
      //
      // The write re-checks the binding in its own transaction
      // (participant-binding.ts): an event still in flight when the account
      // is withdrawn or anonymized is refused and leaves nothing.
      const accountId = req.user!.id;
      const createdAt = await prisma.$transaction(async (tx) => {
        if (!(await lockParticipantBinding(tx, id, assignment.participantId, accountId))) return null;
        const existing = await storedInteraction(tx, id, interaction.interactionId);
        if (existing) return applyRepost(tx, id, interaction.interactionId, existing, content);
        const now = new Date().toISOString();
        // ON CONFLICT DO NOTHING: a concurrent post of the same id that
        // committed first (this insert waited for it) is a re-post.
        const inserted = await tx.researchExperimentInteraction.createMany({
          data: [{
            experimentId: id,
            interactionId: interaction.interactionId,
            ...content,
            algorithmId: assignment.algorithmId,
            createdAt: now,
            source: 'runtime',
          }],
          skipDuplicates: true,
        });
        if (inserted.count === 1) return now;
        const raced = await storedInteraction(tx, id, interaction.interactionId);
        if (!raced) throw conflict('That interaction was changed by another request; retry');
        return applyRepost(tx, id, interaction.interactionId, raced, content);
      }, SHORT_TRANSACTION);
      if (createdAt === null) throw await lostBindingError(accountId);

      // A video counts once its required step is recorded; a reported
      // unavailable video is skipped (completion.ts).
      const progress = await videoProgress(experiment, assignment.participantId);
      return {
        saved: true,
        interactionId: interaction.interactionId,
        createdAt,
        completedVideoCount: progress.completedVideoIds.length,
        skippedVideoCount: progress.skippedVideoIds.length,
        videoPhaseComplete: progress.videoPhaseComplete,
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
        select: { ...studyAccessSelect, endFormEnabled: true },
      });
      if (!experiment) throw notFound(STUDY_NOT_FOUND_MESSAGE);
      const { assignment } = await boundParticipant(experiment, req.user!, body.user.userId);
      const questions = await prisma.researchExperimentFeedbackQuestion.findMany({
        where: { experimentId: id },
        orderBy: [{ position: 'asc' }, { questionId: 'asc' }],
      });
      // The questionnaire the client answered is not the study's current one
      // (409 QUESTIONNAIRE_CHANGED: reload the study and answer again). The
      // structural lock (C14) keeps the question ids and types fixed once
      // collection started, so only a client holding an outdated copy of the
      // study gets here.
      const questionnaireChanged = () => new AppError(
        409,
        RESEARCH_ERROR_CODES.questionnaireChanged,
        'The questionnaire of this study changed. Reload the study to answer the current questions.',
      );
      if (!experiment.endFormEnabled || questions.length === 0) throw questionnaireChanged();

      // Once per participant (C12): a stored submission is never overwritten;
      // re-posting the same submissionId is an idempotent success.
      const storedSubmission = async () => {
        const stored = await prisma.researchExperimentQuestionnaireResponse.findMany({
          where: { experimentId: id, participantId: assignment.participantId },
          orderBy: { questionId: 'asc' },
        });
        if (stored.length === 0) return null;
        if (body.submissionId && stored.every((row) => row.submissionId === body.submissionId)) {
          return { responses: stored.map(questionnaireResponsePayload) };
        }
        throw new AppError(
          409,
          RESEARCH_ERROR_CODES.questionnaireAlreadySubmitted,
          'This questionnaire has already been submitted for this participant.',
        );
      };
      const already = await storedSubmission();
      if (already) return already;

      const answersByQuestion = new Map<string, z.infer<typeof QuestionnaireSubmissionSchema>['responses'][number]>();
      for (const response of body.responses) {
        if (answersByQuestion.has(response.questionId)) throw badRequest('Each questionnaire question can only be answered once');
        answersByQuestion.set(response.questionId, response);
      }
      // Answers must cover exactly the study's questions. Clients submit only
      // complete forms, so another set of question ids means the client holds
      // another version of the questionnaire.
      if (
        answersByQuestion.size !== questions.length
        || questions.some((question) => !answersByQuestion.has(question.questionId))
      ) {
        throw questionnaireChanged();
      }

      const submissionId = body.submissionId ?? `questionnaire-${randomUUID()}`;
      const submittedAt = new Date();
      const responseRows = questions.map((question) => {
        const answer = answersByQuestion.get(question.questionId)!;
        const isScale = isScaleQuestion(question.type);
        if (isScale && answer.answerValue == null) {
          throw badRequest(`Choose a scale value for "${question.text}"`);
        }
        if (!isScale && !answer.answerText.trim()) {
          throw badRequest(`Enter an answer for "${question.text}"`);
        }
        return {
          experimentId: id,
          participantId: assignment.participantId,
          questionId: question.questionId,
          questionText: question.text,
          questionType: question.type,
          ...encodeQuestionnaireAnswer(question.type, answer),
          submissionId,
          submittedAt,
        };
      });

      // One statement: every answer or none. The participant row is not
      // touched (its fields belong to the assignment, contract C12). The
      // binding is re-checked in the same transaction (participant-binding.ts):
      // answers in flight when the account is withdrawn or anonymized are
      // refused and leave nothing.
      const accountId = req.user!.id;
      let stored: boolean;
      try {
        stored = await prisma.$transaction(async (tx) => {
          if (!(await lockParticipantBinding(tx, id, assignment.participantId, accountId))) return false;
          await tx.researchExperimentQuestionnaireResponse.createMany({ data: responseRows });
          return true;
        }, SHORT_TRANSACTION);
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        const raced = await storedSubmission();
        if (raced) return raced;
        throw error;
      }
      if (!stored) throw await lostBindingError(accountId);

      return {
        responses: responseRows.map((response) => ({
          ...response,
          submittedAt: response.submittedAt.toISOString(),
        })),
      };
    },
  );
}

/** The client-sent content of a participant event (what a re-post is compared on). */
interface StoredInteractionContent {
  participantId: string;
  videoId: string;
  eventType: string;
  rating: string;
  liked: string;
  watchTimeMs: string;
  rank: string;
  recommendationSetId: string;
  recommendedVideoIds: string;
  recommendationLatencyMs: string;
  textFeedback: string;
  metadata: string;
}

const storedInteractionSelect = {
  participantId: true,
  videoId: true,
  eventType: true,
  rating: true,
  liked: true,
  watchTimeMs: true,
  rank: true,
  recommendationSetId: true,
  recommendedVideoIds: true,
  recommendationLatencyMs: true,
  textFeedback: true,
  metadata: true,
  source: true,
  createdAt: true,
} satisfies Prisma.ResearchExperimentInteractionSelect;

function storedInteraction(client: Prisma.TransactionClient, experimentId: string, interactionId: string) {
  return client.researchExperimentInteraction.findUnique({
    where: { experimentId_interactionId: { experimentId, interactionId } },
    select: storedInteractionSelect,
  });
}

const CONTENT_FIELDS = [
  'videoId', 'eventType', 'rating', 'liked', 'watchTimeMs', 'rank', 'recommendationSetId', 'recommendedVideoIds',
  'recommendationLatencyMs', 'textFeedback', 'metadata',
] as const satisfies ReadonlyArray<keyof StoredInteractionContent>;

/** A plain decimal watch time (same rule as completion.ts), else null. */
function watchMs(value: string): number | null {
  return /^\s*[0-9]{1,12}(\.[0-9]{1,6})?\s*$/.test(value) ? Number(value) : null;
}

function interactionConflict(message: string): AppError {
  return new AppError(409, RESEARCH_ERROR_CODES.interactionConflict, message);
}

/**
 * Applies a re-post of a stored interaction id and returns the stored
 * `createdAt` (see the route): idempotent when identical, a monotonic merge
 * for a `watch_time` of the same viewing, else 409.
 */
async function applyRepost(
  tx: Prisma.TransactionClient,
  experimentId: string,
  interactionId: string,
  stored: Prisma.ResearchExperimentInteractionGetPayload<{ select: typeof storedInteractionSelect }>,
  content: StoredInteractionContent,
): Promise<string> {
  if (stored.participantId !== content.participantId) {
    throw conflict('That interaction identifier belongs to another participant');
  }
  if (stored.source !== 'runtime' || stored.videoId !== content.videoId || stored.eventType !== content.eventType) {
    throw interactionConflict('That interaction identifier was already used for another event');
  }
  if (content.eventType === 'watch_time') {
    const next = watchMs(content.watchTimeMs);
    if (next !== null) {
      // Atomic "keep the max": a concurrent smaller report never wins.
      await tx.$executeRaw`
        UPDATE "ResearchExperimentInteraction"
        SET "watchTimeMs" = ${content.watchTimeMs}, "metadata" = ${content.metadata}
        WHERE "experimentId" = ${experimentId}
          AND "interactionId" = ${interactionId}
          AND "participantId" = ${content.participantId}
          AND "eventType" = 'watch_time'
          AND (
            NOT ("watchTimeMs" ~ ${WATCH_MS_TEXT_PATTERN})
            OR btrim("watchTimeMs")::numeric < ${next}::numeric
          )`;
    }
    return stored.createdAt;
  }
  if (CONTENT_FIELDS.some((field) => stored[field] !== content[field])) {
    throw interactionConflict('That interaction identifier was already used with different content');
  }
  return stored.createdAt;
}

/** SQL twin of `watchMs` (bound as a parameter: no backslash escaping in SQL text). */
const WATCH_MS_TEXT_PATTERN = '^\\s*[0-9]{1,12}(\\.[0-9]{1,6})?\\s*$';
