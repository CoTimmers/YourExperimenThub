import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { Prisma, type DeletionChoice } from '@prisma/client';
import { lockRowForUpdate, prisma } from '../../lib/prisma.js';
import { storage } from '../../lib/storage.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { releaseEnvironmentImage } from '../research/environments.js';
import { deleteExecutorSandboxes } from '../research/executor-client.js';
import { forgetExperimentCaches } from '../research/experiment-caches.js';
import { syncPlatformVideoCopies } from '../research/platform-video-copies.js';
import { cancelSyntheticRun } from '../research/synthetic-lease.js';

// Self-service account deletion (API-CONTRACT.md "Account"). `DELETE
// /account` first flags the account (it can no longer sign in, every session
// is revoked), then `purgeAccount` removes its data step by step: every step
// works in bounded batches or one bounded transaction per study or video, and
// only deletes what is still there, so a purge interrupted by a crash (or run
// twice at once) finishes correctly when it runs again — the supervisor below
// resumes flagged accounts. The account row goes last, once nothing refers to
// it any more; counters other accounts see (likes, comments, replies,
// subscribers, a study's participants) move with the rows they count.
//
// Study data of a participant account follows the owner's choice:
// - withdraw: every row the participant produced in a study — their
//   participant row, runtime interactions, questionnaire answers and the
//   ranking events of their slates — is deleted, and the study's
//   participantCount drops by one;
// - anonymize: those rows stay, unlinked from the account: a fresh random
//   participant id, fresh interaction and ranking event ids (impression and
//   watch-time ids are derived from the participant id), re-keyed slate,
//   submission and viewing ids (`recommendationSetId`/`slateId`,
//   `submissionId`, `metadata.watchViewId`: consistent with each other, not
//   with the ids an earlier export showed), no account, no recruitment id, no
//   profile, no contact consent, and `source: 'anonymized'` (never claimable
//   again, never replaced by an import). The arm, the answers, the times and
//   the consent record stay (the consent record documents that the kept data
//   was given with consent); texts the participant wrote are kept as written.
//
// Both take the study row, then the participant row FOR UPDATE before they
// touch anything — the lock order of every participant write
// (research/participant-binding.ts) — so a write still in flight either
// commits first (and its row is deleted or re-keyed here) or finds its
// binding gone and writes nothing.
// Either way the invitations addressed to the account's email are deleted and
// the address leaves every study's invitee list (a later send would invite the
// person again). A researcher's own imports are the researcher's data: rows
// they imported about a participant stay as imported.

/** Rows deleted per statement in the batched steps. */
const ROW_BATCH = 500;
/** One participant row of one study, or one video with its comments and reactions. */
const ITEM_TRANSACTION = { maxWait: 10_000, timeout: 60_000 } as const;
/** Purge passes before giving up (each pass handles what concurrent requests added during the previous one). */
const MAX_PASSES = 3;
/** Retries of one item transaction that lost a deadlock or a write conflict. */
const CONFLICT_ATTEMPTS = 3;
/** A flagged account older than this is treated as an interrupted deletion and resumed. */
export const DELETION_RESUME_AFTER_MS = 5 * 60 * 1000;
export const DELETION_SWEEP_INTERVAL_MS = 10 * 60 * 1000;

export interface AccountDeletionReport {
  /** Study participations removed (withdraw) or unlinked (anonymize). */
  studiesWithdrawn: number;
  studiesAnonymized: number;
  /** Runtime interactions, questionnaire answers and ranking events deleted (withdraw) or re-keyed (anonymize). */
  interactions: number;
  questionnaireResponses: number;
  rankingEvents: number;
  invitations: number;
  invitationListEntries: number;
  ownedStudies: number;
  syntheticRunsCancelled: number;
  environments: number;
  executorImagesReleased: number;
  publishedAlgorithms: number;
  comments: number;
  commentLikes: number;
  reactions: number;
  subscriptions: number;
  subscribers: number;
  watchHistory: number;
  videos: number;
  videoBytes: number;
  /** Media files the storage adapter could not delete (logged; the rows are gone). */
  mediaFilesNotDeleted: number;
}

function emptyReport(): AccountDeletionReport {
  return {
    studiesWithdrawn: 0,
    studiesAnonymized: 0,
    interactions: 0,
    questionnaireResponses: 0,
    rankingEvents: 0,
    invitations: 0,
    invitationListEntries: 0,
    ownedStudies: 0,
    syntheticRunsCancelled: 0,
    environments: 0,
    executorImagesReleased: 0,
    publishedAlgorithms: 0,
    comments: 0,
    commentLikes: 0,
    reactions: 0,
    subscriptions: 0,
    subscribers: 0,
    watchHistory: 0,
    videos: 0,
    videoBytes: 0,
    mediaFilesNotDeleted: 0,
  };
}

/** A PostgreSQL deadlock or serialization failure, however Prisma wraps it. */
function isRetryableConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, meta, message } = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (code === 'P2034') return true;
  if (meta?.code === '40P01' || meta?.code === '40001') return true;
  return /deadlock detected|could not serialize access/i.test(String(message ?? ''));
}

async function withConflictRetry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= CONFLICT_ATTEMPTS || !isRetryableConflict(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}

/** Runs a batched statement until it affects no more rows; returns the total. */
async function drain(batch: () => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const count = await batch();
    total += count;
    if (count === 0) return total;
  }
}

async function countOf(query: Promise<Array<{ count: number }>>): Promise<number> {
  const [row] = await query;
  return row?.count ?? 0;
}

// ---- request ------------------------------------------------------------------

/**
 * Flags the account for deletion: from this commit on it cannot sign in, its
 * refresh tokens are gone and every access token is stale (authVersion). The
 * same transaction records the deletion in the journal (deletion-journal.ts:
 * account id, type, choice and time — what a restore needs to delete the
 * account again). False when it was already flagged (or no longer exists).
 */
export async function requestAccountDeletion(userId: string, choice: DeletionChoice | null): Promise<boolean> {
  return prisma.$transaction((tx) => flagAccountForDeletion(tx, userId, choice), SHORT_TRANSACTION);
}

/** `requestAccountDeletion` inside the caller's transaction (an administrator's deletion: modules/admin). */
export async function flagAccountForDeletion(
  tx: Prisma.TransactionClient,
  userId: string,
  choice: DeletionChoice | null,
): Promise<boolean> {
  const requestedAt = new Date();
  const flagged = await tx.user.updateMany({
    where: { id: userId, deletionRequestedAt: null },
    data: { deletionRequestedAt: requestedAt, deletionChoice: choice, authVersion: { increment: 1 } },
  });
  if (flagged.count !== 1) return false;
  const { accountType } = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { accountType: true } });
  await tx.accountDeletionJournal.createMany({
    data: [{ accountId: userId, accountType, choice: accountType === 'participant' ? choice ?? 'withdraw' : null, requestedAt }],
    skipDuplicates: true,
  });
  await tx.refreshToken.deleteMany({ where: { userId } });
  // Password reset and email confirmation links stop working with the account.
  await tx.accountToken.deleteMany({ where: { userId } });
  return true;
}

// ---- study participation --------------------------------------------------------

interface BoundRow {
  experimentId: string;
  participantId: string;
}

/**
 * The study row, then the account's participant row, FOR UPDATE (the lock
 * order of participant writes, research/participant-binding.ts). Null when
 * the row is no longer bound to the account.
 */
async function lockBoundParticipation(
  tx: Prisma.TransactionClient,
  userId: string,
  { experimentId, participantId }: BoundRow,
): Promise<{ source: string } | null> {
  // Joins, saves (the structural lock reads these rows) and synthetic-result
  // clears lock the same study row.
  await lockRowForUpdate(tx, 'ResearchExperiment', experimentId);
  const [bound] = await tx.$queryRaw<Array<{ source: string }>>`
    SELECT "source" FROM "ResearchExperimentUser"
    WHERE "experimentId" = ${experimentId} AND "participantId" = ${participantId} AND "accountId" = ${userId}
    FOR UPDATE`;
  return bound ?? null;
}

/** SQL: `anon-` + 32 hex of SHA-256(salt || value), '' kept ''. The salt is random per participation and never stored. */
function reKeyed(salt: string, column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`CASE WHEN ${column} = '' THEN '' ELSE 'anon-' || left(encode(sha256(convert_to(${salt}::text || ${column}, 'UTF8')), 'hex'), 32) END`;
}

/** Withdraw: the participant's rows of one study go, and the study counts one participant less. */
async function withdrawParticipation(userId: string, row: BoundRow, report: AccountDeletionReport): Promise<void> {
  const { experimentId, participantId } = row;
  await prisma.$transaction(async (tx) => {
    const bound = await lockBoundParticipation(tx, userId, row);
    if (!bound) return;
    const interactions = await tx.researchExperimentInteraction.deleteMany({
      where: { experimentId, participantId, source: { not: 'imported' } },
    });
    const answers = await tx.researchExperimentQuestionnaireResponse.deleteMany({ where: { experimentId, participantId } });
    const rankings = await tx.researchExperimentRankingEvent.deleteMany({
      where: { experimentId, participantId, source: 'participant' },
    });
    await tx.researchExperimentUser.delete({ where: { experimentId_participantId: { experimentId, participantId } } });
    // participantCount counts bound participants other than the owner.
    if (bound.source !== 'owner') {
      await tx.$executeRaw`
        UPDATE "ResearchExperiment" SET "participantCount" = GREATEST(0, "participantCount" - 1)
        WHERE "id" = ${experimentId}`;
    }
    report.studiesWithdrawn += 1;
    report.interactions += interactions.count;
    report.questionnaireResponses += answers.count;
    report.rankingEvents += rankings.count;
  }, ITEM_TRANSACTION);
}

/**
 * Anonymize: the participant's rows of one study stay under a fresh random
 * participant id, with fresh event ids and re-keyed slate, submission and
 * viewing ids, no account, no recruitment id, no profile and no contact
 * consent, as `source: 'anonymized'`. Nothing kept is derived from the
 * account, its email or the former ids.
 */
async function anonymizeParticipation(userId: string, row: BoundRow, report: AccountDeletionReport): Promise<void> {
  const { experimentId, participantId } = row;
  const anonymousId = `anon-${randomBytes(12).toString('hex')}`;
  // Slate ids join impressions to ranking events, a submission id groups one
  // questionnaire, a viewing id groups watch-time reports: each is replaced
  // by a keyed digest (the same old id gives the same new id in every table
  // of this participation), so the rows stay consistent with each other but
  // cannot be matched with the ids an earlier export or table view showed.
  const salt = randomBytes(16).toString('hex');
  await prisma.$transaction(async (tx) => {
    const bound = await lockBoundParticipation(tx, userId, row);
    if (!bound) return;
    const metadata = Prisma.sql`"metadata"`;
    const interactions = await tx.$executeRaw`
      UPDATE "ResearchExperimentInteraction"
      SET "participantId" = ${anonymousId},
          "interactionId" = 'anon-' || replace(gen_random_uuid()::text, '-', ''),
          "recommendationSetId" = ${reKeyed(salt, Prisma.sql`"recommendationSetId"`)},
          "metadata" = CASE
            WHEN NOT pg_input_is_valid(${metadata}, 'jsonb') THEN ${metadata}
            WHEN jsonb_typeof(${metadata}::jsonb -> 'watchViewId') = 'string'
              THEN jsonb_set(${metadata}::jsonb, '{watchViewId}', to_jsonb(${reKeyed(salt, Prisma.sql`(${metadata}::jsonb ->> 'watchViewId')`)}))::text
            ELSE ${metadata}
          END
      WHERE "experimentId" = ${experimentId} AND "participantId" = ${participantId} AND "source" <> 'imported'`;
    const answers = await tx.$executeRaw`
      UPDATE "ResearchExperimentQuestionnaireResponse"
      SET "participantId" = ${anonymousId}, "submissionId" = ${reKeyed(salt, Prisma.sql`"submissionId"`)}
      WHERE "experimentId" = ${experimentId} AND "participantId" = ${participantId}`;
    const rankings = await tx.$executeRaw`
      UPDATE "ResearchExperimentRankingEvent"
      SET "participantId" = ${anonymousId}, "id" = 'rank-' || gen_random_uuid()::text,
          "slateId" = ${reKeyed(salt, Prisma.sql`"slateId"`)}
      WHERE "experimentId" = ${experimentId} AND "participantId" = ${participantId} AND "source" = 'participant'`;
    // `anonymized`: no longer an imported row a participant may claim (manual
    // assignment) or a researcher's import may replace, nor an open/invited join.
    await tx.$executeRaw`
      UPDATE "ResearchExperimentUser"
      SET "participantId" = ${anonymousId}, "accountId" = NULL, "externalId" = '', "profile" = '', "contactAgain" = false,
          "source" = 'anonymized'
      WHERE "experimentId" = ${experimentId} AND "participantId" = ${participantId} AND "accountId" = ${userId}`;
    report.studiesAnonymized += 1;
    report.interactions += interactions;
    report.questionnaireResponses += answers;
    report.rankingEvents += rankings;
  }, ITEM_TRANSACTION);
}

async function removeParticipation(userId: string, choice: DeletionChoice, report: AccountDeletionReport): Promise<void> {
  for (;;) {
    const rows = await prisma.researchExperimentUser.findMany({
      where: { accountId: userId },
      select: { experimentId: true, participantId: true },
      orderBy: [{ experimentId: 'asc' }, { participantId: 'asc' }],
      take: 100,
    });
    if (rows.length === 0) return;
    for (const row of rows) {
      await withConflictRetry(() => (choice === 'anonymize'
        ? anonymizeParticipation(userId, row, report)
        : withdrawParticipation(userId, row, report)));
      forgetExperimentCaches(row.experimentId);
    }
  }
}

/**
 * The account's email leaves every study's invitee list (so a later send does
 * not invite the person again) and every invitation addressed to it, or
 * accepted by the account, is deleted. Each study is updated under its row
 * lock (sends and saves take it too) and its syncVersion moves on, so an open
 * builder reloads instead of saving the address back.
 */
async function removeInvitations(user: { id: string; email: string }, report: AccountDeletionReport): Promise<void> {
  const email = user.email.trim().toLowerCase();
  const address = JSON.stringify([email]);
  const listing = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "ResearchExperiment" WHERE "participantEmails" @> ${address}::jsonb ORDER BY "id"`;
  for (const { id } of listing) {
    await withConflictRetry(() => prisma.$transaction(async (tx) => {
      await lockRowForUpdate(tx, 'ResearchExperiment', id);
      const updated = await tx.$executeRaw`
        UPDATE "ResearchExperiment"
        SET "participantEmails" = COALESCE((
              SELECT jsonb_agg(entry.value ORDER BY entry.position)
              FROM jsonb_array_elements("participantEmails") WITH ORDINALITY AS entry(value, position)
              WHERE entry.value <> to_jsonb(${email}::text)
            ), '[]'::jsonb),
            "syncVersion" = "syncVersion" + 1,
            "updatedAt" = now()
        WHERE "id" = ${id} AND "participantEmails" @> ${address}::jsonb`;
      report.invitationListEntries += updated;
      const removed = await tx.researchExperimentInvitation.deleteMany({ where: { experimentId: id, email } });
      report.invitations += removed.count;
    }, ITEM_TRANSACTION));
    forgetExperimentCaches(id);
  }
  const rest = await prisma.researchExperimentInvitation.deleteMany({
    where: { OR: [{ email }, { acceptedByUserId: user.id }] },
  });
  report.invitations += rest.count;
}

// ---- a researcher's own research --------------------------------------------------

/**
 * The account's studies with all their data (a queued or running synthetic
 * run is cancelled first), then its Python environments — their executor
 * images are released when no other environment uses them (best effort,
 * logged) — and its published algorithms. Copies other researchers made of
 * its shared datasets, and the algorithm snapshots their studies pinned, are
 * theirs and stay.
 */
async function removeOwnedResearch(userId: string, report: AccountDeletionReport, logger?: FastifyBaseLogger): Promise<void> {
  for (;;) {
    const studies = await prisma.researchExperiment.findMany({
      where: { ownerId: userId },
      select: { id: true, syntheticRunStatus: true },
      orderBy: { id: 'asc' },
      take: 20,
    });
    if (studies.length === 0) break;
    for (const study of studies) {
      if (study.syntheticRunStatus === 'queued' || study.syntheticRunStatus === 'running') {
        if (await cancelSyntheticRun(study.id, 'Interrupted: the study owner deleted their account', logger)) {
          report.syntheticRunsCancelled += 1;
        }
      }
      // One statement: the study row and, by cascade, every table of the study.
      const removed = await prisma.researchExperiment.deleteMany({ where: { id: study.id, ownerId: userId } });
      report.ownedStudies += removed.count;
      forgetExperimentCaches(study.id);
      void deleteExecutorSandboxes(study.id, logger);
    }
  }

  const environments = await prisma.researchEnvironment.findMany({
    where: { ownerId: userId },
    select: { imageTag: true },
  });
  if (environments.length > 0) {
    const removed = await prisma.researchEnvironment.deleteMany({ where: { ownerId: userId } });
    report.environments += removed.count;
    for (const imageTag of new Set(environments.map((environment) => environment.imageTag).filter(Boolean))) {
      // Shared by identical requirements: released only when no environment row uses it any more.
      if (await releaseEnvironmentImage(imageTag, logger)) report.executorImagesReleased += 1;
    }
  }
  const algorithms = await prisma.publishedRecommenderAlgorithm.deleteMany({ where: { ownerId: userId } });
  report.publishedAlgorithms += algorithms.count;
}

// ---- platform activity -----------------------------------------------------------

/** The account's likes of comments; each liked comment counts one like less. */
function removeCommentLikeBatch(userId: string): Promise<number> {
  return countOf(prisma.$queryRaw<Array<{ count: number }>>`
    WITH gone AS (
      DELETE FROM "CommentLike" WHERE ("userId", "commentId") IN (
        SELECT "userId", "commentId" FROM "CommentLike" WHERE "userId" = ${userId} LIMIT ${ROW_BATCH})
      RETURNING "commentId"
    ), counted AS (
      UPDATE "Comment" AS comment SET "likeCount" = GREATEST(0, comment."likeCount" - 1)
      FROM gone WHERE comment."id" = gone."commentId"
      RETURNING 1
    )
    SELECT (SELECT COUNT(*) FROM gone)::int AS "count"`);
}

/** The account's likes and dislikes of videos; each video's counters move with them. */
function removeReactionBatch(userId: string): Promise<number> {
  return countOf(prisma.$queryRaw<Array<{ count: number }>>`
    WITH gone AS (
      DELETE FROM "VideoReaction" WHERE ("userId", "videoId") IN (
        SELECT "userId", "videoId" FROM "VideoReaction" WHERE "userId" = ${userId} LIMIT ${ROW_BATCH})
      RETURNING "videoId", "type"
    ), counted AS (
      UPDATE "Video" AS video
      SET "likeCount" = GREATEST(0, video."likeCount" - CASE WHEN gone."type" = 'like' THEN 1 ELSE 0 END),
          "dislikeCount" = GREATEST(0, video."dislikeCount" - CASE WHEN gone."type" = 'dislike' THEN 1 ELSE 0 END)
      FROM gone WHERE video."id" = gone."videoId"
      RETURNING 1
    )
    SELECT (SELECT COUNT(*) FROM gone)::int AS "count"`);
}

/** The channels the account subscribes to; each counts one subscriber less. */
function removeSubscriptionBatch(userId: string): Promise<number> {
  return countOf(prisma.$queryRaw<Array<{ count: number }>>`
    WITH gone AS (
      DELETE FROM "Subscription" WHERE ("subscriberId", "channelId") IN (
        SELECT "subscriberId", "channelId" FROM "Subscription" WHERE "subscriberId" = ${userId} LIMIT ${ROW_BATCH})
      RETURNING "channelId"
    ), counted AS (
      UPDATE "User" AS channel SET "subscriberCount" = GREATEST(0, channel."subscriberCount" - 1)
      FROM gone WHERE channel."id" = gone."channelId"
      RETURNING 1
    )
    SELECT (SELECT COUNT(*) FROM gone)::int AS "count"`);
}

/**
 * The account's replies on one video: their parents count fewer replies and
 * the video fewer comments (the order of a reply's own creation: comment rows,
 * then the video row).
 */
function removeRepliesOnVideo(userId: string, videoId: string): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const deleted = await countOf(tx.$queryRaw<Array<{ count: number }>>`
      WITH gone AS (
        DELETE FROM "Comment" WHERE "videoId" = ${videoId} AND "authorId" = ${userId} AND "parentId" IS NOT NULL
        RETURNING "parentId"
      ), parents AS (
        UPDATE "Comment" AS parent SET "replyCount" = GREATEST(0, parent."replyCount" - replies."count")
        FROM (SELECT "parentId", COUNT(*)::int AS "count" FROM gone GROUP BY "parentId") AS replies
        WHERE parent."id" = replies."parentId"
        RETURNING 1
      )
      SELECT (SELECT COUNT(*) FROM gone)::int AS "count"`);
    if (deleted > 0) {
      await tx.$executeRaw`
        UPDATE "Video" SET "commentCount" = GREATEST(0, "commentCount" - ${deleted}) WHERE "id" = ${videoId}`;
    }
    return deleted;
  }, ITEM_TRANSACTION);
}

/**
 * The account's top-level comments on one video, with the replies under them
 * (like `DELETE /comments/:id`): the video row is locked first and its
 * comment count recomputed from the surviving rows.
 */
function removeTopLevelCommentsOnVideo(userId: string, videoId: string): Promise<number> {
  return prisma.$transaction(async (tx) => {
    await lockRowForUpdate(tx, 'Video', videoId);
    const removed = await tx.comment.deleteMany({ where: { videoId, authorId: userId, parentId: null } });
    if (removed.count > 0) {
      await tx.$executeRaw`
        UPDATE "Video" SET "commentCount" = (SELECT COUNT(*) FROM "Comment" WHERE "videoId" = ${videoId})
        WHERE "id" = ${videoId}`;
    }
    return removed.count;
  }, ITEM_TRANSACTION);
}

async function removeComments(userId: string, report: AccountDeletionReport): Promise<void> {
  for (;;) {
    const videos = await prisma.$queryRaw<Array<{ videoId: string }>>`
      SELECT DISTINCT "videoId" FROM "Comment" WHERE "authorId" = ${userId} ORDER BY "videoId" LIMIT 50`;
    if (videos.length === 0) return;
    for (const { videoId } of videos) {
      report.comments += await withConflictRetry(() => removeRepliesOnVideo(userId, videoId));
      report.comments += await withConflictRetry(() => removeTopLevelCommentsOnVideo(userId, videoId));
    }
  }
}

async function removePlatformActivity(userId: string, report: AccountDeletionReport): Promise<void> {
  report.commentLikes += await drain(() => withConflictRetry(() => removeCommentLikeBatch(userId)));
  report.reactions += await drain(() => withConflictRetry(() => removeReactionBatch(userId)));
  report.subscriptions += await drain(() => withConflictRetry(() => removeSubscriptionBatch(userId)));
  await removeComments(userId, report);
  // The account's own channel: its subscribers' rows (the channel's counter goes with it).
  report.subscribers += await drain(() => prisma.$executeRaw`
    DELETE FROM "Subscription" WHERE ("subscriberId", "channelId") IN (
      SELECT "subscriberId", "channelId" FROM "Subscription" WHERE "channelId" = ${userId} LIMIT ${ROW_BATCH})`);
  report.watchHistory += await drain(() => prisma.$executeRaw`
    DELETE FROM "WatchHistory" WHERE ("userId", "videoId") IN (
      SELECT "userId", "videoId" FROM "WatchHistory" WHERE "userId" = ${userId} LIMIT ${ROW_BATCH})`);
  // View de-duplication keys naming the account (they expire within 24 h anyway).
  await prisma.$executeRaw`DELETE FROM "VideoView" WHERE "viewerKey" = ${`u:${userId}`}`;
}

/**
 * The account's uploads: each video row (with its comments, reactions, views
 * and history entries, by cascade) and its storage accounting in one
 * transaction, then its media files through the storage adapter (best
 * effort: a file that cannot be deleted is logged, never a dangling row).
 */
async function removeVideos(userId: string, report: AccountDeletionReport, logger?: FastifyBaseLogger): Promise<void> {
  for (;;) {
    const videos = await prisma.video.findMany({
      where: { ownerId: userId },
      select: { id: true, filePath: true, thumbPath: true, fileSize: true },
      orderBy: { id: 'asc' },
      take: 50,
    });
    if (videos.length === 0) return;
    for (const video of videos) {
      const deleted = await withConflictRetry(() => prisma.$transaction(async (tx) => {
        const removed = await tx.video.deleteMany({ where: { id: video.id, ownerId: userId } });
        if (removed.count === 0) return false;
        // Other studies that used the video keep their row, without its details.
        await syncPlatformVideoCopies(tx, { videoIds: [video.id] });
        await tx.$executeRaw`
          UPDATE "User"
          SET "storageUsedBytes" = CASE WHEN "storageUsedBytes" >= ${BigInt(video.fileSize)}
            THEN "storageUsedBytes" - ${BigInt(video.fileSize)} ELSE 0 END
          WHERE "id" = ${userId}`;
        return true;
      }, ITEM_TRANSACTION));
      if (!deleted) continue;
      report.videos += 1;
      report.videoBytes += video.fileSize;
      for (const key of [video.filePath, video.thumbPath]) {
        if (!key) continue;
        await storage.delete(key).catch((err: unknown) => {
          report.mediaFilesNotDeleted += 1;
          logger?.warn({ err }, 'account deletion: media file could not be deleted');
        });
      }
    }
  }
}

/**
 * Deletes the account row once nothing that must be counted or cleaned up
 * refers to it. The row is locked first: every insert that references an
 * account (a comment, a reaction, a join, an upload) takes a key-share lock on
 * it, so a request that was already past authentication when the deletion
 * started either committed before (and is found here: another pass) or waits
 * and then fails on the missing account. What remains cascades: sessions,
 * compute and email counters.
 */
async function deleteAccountRow(userId: string): Promise<'deleted' | 'gone' | 'busy'> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "User" WHERE "id" = ${userId} AND "deletionRequestedAt" IS NOT NULL FOR UPDATE`;
    if (locked.length === 0) return 'gone' as const;
    const [left] = await tx.$queryRaw<Array<{ left: boolean }>>`
      SELECT (
        EXISTS (SELECT 1 FROM "Video" WHERE "ownerId" = ${userId})
        OR EXISTS (SELECT 1 FROM "Comment" WHERE "authorId" = ${userId})
        OR EXISTS (SELECT 1 FROM "CommentLike" WHERE "userId" = ${userId})
        OR EXISTS (SELECT 1 FROM "VideoReaction" WHERE "userId" = ${userId})
        OR EXISTS (SELECT 1 FROM "Subscription" WHERE "subscriberId" = ${userId})
        OR EXISTS (SELECT 1 FROM "ResearchExperimentUser" WHERE "accountId" = ${userId})
        OR EXISTS (SELECT 1 FROM "ResearchExperiment" WHERE "ownerId" = ${userId})
        OR EXISTS (SELECT 1 FROM "ResearchEnvironment" WHERE "ownerId" = ${userId})
      ) AS "left"`;
    if (left?.left) return 'busy' as const;
    await tx.user.delete({ where: { id: userId } });
    return 'deleted' as const;
  }, SHORT_TRANSACTION);
}

/**
 * Removes a flagged account and its data (see the top of this file).
 * Idempotent: safe to run again after a failure, and concurrently. Returns
 * the report, or null when the account no longer exists. The audit log line
 * names no person: a random deletion id, the account type, the choice and the
 * counts.
 */
export async function purgeAccount(userId: string, logger?: FastifyBaseLogger): Promise<AccountDeletionReport | null> {
  const startedAt = Date.now();
  const deletionId = randomUUID();
  const report = emptyReport();
  for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, accountType: true, deletionRequestedAt: true, deletionChoice: true },
    });
    if (!user) return null;
    if (!user.deletionRequestedAt) throw new Error('Account deletion was not requested for this account');
    // Researchers have no participation of their own outside their studies
    // (deleted with them); a participant always chose.
    const choice: DeletionChoice = user.deletionChoice ?? 'withdraw';
    await removeOwnedResearch(user.id, report, logger);
    await removeParticipation(user.id, choice, report);
    await removeInvitations(user, report);
    await removePlatformActivity(user.id, report);
    await removeVideos(user.id, report, logger);
    const outcome = await deleteAccountRow(user.id);
    if (outcome === 'gone') return null;
    if (outcome === 'deleted') {
      logger?.info({
        event: 'account_deletion',
        deletionId,
        accountType: user.accountType,
        choice: user.accountType === 'participant' ? choice : null,
        durationMs: Date.now() - startedAt,
        ...report,
      }, 'account deleted');
      return report;
    }
  }
  throw new Error('Account deletion did not settle; it will be resumed');
}

// ---- preview -------------------------------------------------------------------

export interface AccountDeletionPreview {
  accountType: 'researcher' | 'participant';
  /** Studies the account took part in and what it produced there. */
  participation: { studies: number; interactions: number; questionnaireResponses: number };
  platform: {
    comments: number;
    commentLikes: number;
    reactions: number;
    subscriptions: number;
    watchHistory: number;
    videos: number;
    videoBytes: number;
  };
  /** Invitations addressed to the account's email. */
  invitations: number;
  /** A researcher's own research, deleted with the account (null for participants). */
  research: {
    studies: number;
    publishedStudies: number;
    sharedDatasets: number;
    participants: number;
    interactions: number;
    questionnaireResponses: number;
    activeSyntheticRuns: number;
    environments: number;
    publishedAlgorithms: number;
  } | null;
}

/** What `DELETE /account` would remove (researchers see it before they confirm). */
export async function accountDeletionPreview(userId: string): Promise<AccountDeletionPreview | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { accountType: true, email: true } });
  if (!user) return null;
  const count = (query: Promise<Array<{ count: number }>>) => countOf(query);
  const [
    studies, interactions, questionnaireResponses, comments, commentLikes, reactions, subscriptions, watchHistory, videos,
    invitations,
  ] = await Promise.all([
    prisma.researchExperimentUser.count({ where: { accountId: userId } }),
    count(prisma.$queryRaw`
      SELECT COUNT(*)::int AS "count" FROM "ResearchExperimentInteraction" AS interaction
      JOIN "ResearchExperimentUser" AS participant
        ON participant."experimentId" = interaction."experimentId" AND participant."participantId" = interaction."participantId"
      WHERE participant."accountId" = ${userId} AND interaction."source" <> 'imported'`),
    count(prisma.$queryRaw`
      SELECT COUNT(*)::int AS "count" FROM "ResearchExperimentQuestionnaireResponse" AS response
      JOIN "ResearchExperimentUser" AS participant
        ON participant."experimentId" = response."experimentId" AND participant."participantId" = response."participantId"
      WHERE participant."accountId" = ${userId}`),
    prisma.comment.count({ where: { authorId: userId } }),
    prisma.commentLike.count({ where: { userId } }),
    prisma.videoReaction.count({ where: { userId } }),
    prisma.subscription.count({ where: { subscriberId: userId } }),
    prisma.watchHistory.count({ where: { userId } }),
    prisma.video.aggregate({ where: { ownerId: userId }, _count: { _all: true }, _sum: { fileSize: true } }),
    prisma.researchExperimentInvitation.count({ where: { OR: [{ email: user.email.toLowerCase() }, { acceptedByUserId: userId }] } }),
  ]);
  let research: AccountDeletionPreview['research'] = null;
  if (user.accountType === 'researcher') {
    const [owned, ownedInteractions, ownedResponses, environments, publishedAlgorithms] = await Promise.all([
      prisma.$queryRaw<Array<{ studies: number; published: number; shared: number; participants: number; active: number }>>`
        SELECT COUNT(*)::int AS "studies",
          COUNT(*) FILTER (WHERE "status" = 'published')::int AS "published",
          COUNT(*) FILTER (WHERE "shareData")::int AS "shared",
          COALESCE(SUM("participantCount"), 0)::int AS "participants",
          COUNT(*) FILTER (WHERE "syntheticRunStatus" IN ('queued', 'running'))::int AS "active"
        FROM "ResearchExperiment" WHERE "ownerId" = ${userId}`,
      count(prisma.$queryRaw`
        SELECT COUNT(*)::int AS "count" FROM "ResearchExperimentInteraction" AS interaction
        JOIN "ResearchExperiment" AS experiment ON experiment."id" = interaction."experimentId"
        WHERE experiment."ownerId" = ${userId}`),
      count(prisma.$queryRaw`
        SELECT COUNT(*)::int AS "count" FROM "ResearchExperimentQuestionnaireResponse" AS response
        JOIN "ResearchExperiment" AS experiment ON experiment."id" = response."experimentId"
        WHERE experiment."ownerId" = ${userId}`),
      prisma.researchEnvironment.count({ where: { ownerId: userId } }),
      prisma.publishedRecommenderAlgorithm.count({ where: { ownerId: userId } }),
    ]);
    const summary = owned[0];
    research = {
      studies: summary?.studies ?? 0,
      publishedStudies: summary?.published ?? 0,
      sharedDatasets: summary?.shared ?? 0,
      participants: summary?.participants ?? 0,
      interactions: ownedInteractions,
      questionnaireResponses: ownedResponses,
      activeSyntheticRuns: summary?.active ?? 0,
      environments,
      publishedAlgorithms,
    };
  }
  return {
    accountType: user.accountType,
    participation: { studies, interactions, questionnaireResponses },
    platform: {
      comments,
      commentLikes,
      reactions,
      subscriptions,
      watchHistory,
      videos: videos._count._all,
      videoBytes: videos._sum.fileSize ?? 0,
    },
    invitations,
    research,
  };
}

// ---- supervisor -------------------------------------------------------------------

/**
 * Resumes deletions that were interrupted (a crash, a restart, a failed
 * step): at boot and periodically, every account flagged longer than
 * DELETION_RESUME_AFTER_MS ago is purged again. Safe on N replicas: purging
 * is idempotent.
 */
export async function resumeInterruptedDeletions(logger?: FastifyBaseLogger, now = new Date()): Promise<number> {
  const pending = await prisma.user.findMany({
    where: { deletionRequestedAt: { lt: new Date(now.getTime() - DELETION_RESUME_AFTER_MS) } },
    select: { id: true },
    orderBy: { deletionRequestedAt: 'asc' },
    take: 20,
  });
  let finished = 0;
  for (const { id } of pending) {
    try {
      await purgeAccount(id, logger);
      finished += 1;
    } catch (err) {
      logger?.warn({ err }, 'an interrupted account deletion could not finish yet; it is retried later');
    }
  }
  return finished;
}

export function startAccountDeletionSupervisor(logger: FastifyBaseLogger) {
  const sweep = async () => {
    try {
      await resumeInterruptedDeletions(logger);
    } catch (err) {
      logger.warn({ err }, 'account deletion sweep failed');
    }
  };
  void sweep();
  const interval = setInterval(() => {
    void sweep();
  }, DELETION_SWEEP_INTERVAL_MS);
  interval.unref();
  return { stop: () => clearInterval(interval), sweep };
}

