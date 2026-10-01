import { prisma } from '../../lib/prisma.js';
import { toInvitationSummary } from '../research/invitations.js';
import { jsonArrayChunks } from '../research/tables.js';
import { PERSONAL_DATA_EXPORT_FORMAT, PERSONAL_DATA_EXPORT_VERSION } from './schemas.js';

// Personal-data export (`GET /account/export`, API-CONTRACT.md "Account"):
// everything the platform holds about the signed-in account, as one JSON
// document streamed section by section. Every list is read in keyset batches
// of at most EXPORT_ROWS rows on an index, so memory stays bounded whatever
// the account holds. Secrets never appear (password and refresh-token hashes);
// other people's data neither (a subscription names the channel's handle, a
// study its name; no other account's email, comments or answers). A
// researcher's studies are listed with the owner export that holds their data
// (`GET /research/experiments/:id/export?format=json`) — not duplicated here.

/** Rows read per query. */
const EXPORT_ROWS = 500;

type Row = Record<string, unknown>;

const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null;

/** Batches of rows in keyset order: `fetch(after)` returns the rows after the last one of the previous batch. */
async function* keysetBatches<T>(fetch: (after: T | null) => Promise<T[]>, map: (row: T) => Row): AsyncGenerator<Row[]> {
  let after: T | null = null;
  for (;;) {
    const rows = await fetch(after);
    if (rows.length > 0) yield rows.map(map);
    if (rows.length < EXPORT_ROWS) return;
    after = rows.at(-1)!;
  }
}

/** `(timestamp, id)` keyset predicate: rows strictly after `after`. */
function afterTimeAndId<K extends string, I extends string>(time: K, id: I, after: Record<K, Date> & Record<I, string> | null) {
  if (!after) return {};
  return { OR: [{ [time]: { gt: after[time] } }, { [time]: after[time], [id]: { gt: after[id] } }] };
}

async function* participationChunks(userId: string): AsyncGenerator<string> {
  yield '[';
  let first = true;
  const participations = keysetBatches(
    (after: { experimentId: string; participantId: string } | null) => prisma.researchExperimentUser.findMany({
      where: {
        accountId: userId,
        ...(after
          ? {
              OR: [
                { experimentId: { gt: after.experimentId } },
                { experimentId: after.experimentId, participantId: { gt: after.participantId } },
              ],
            }
          : {}),
      },
      orderBy: [{ experimentId: 'asc' }, { participantId: 'asc' }],
      take: EXPORT_ROWS,
      include: { experiment: { select: { name: true, participantLanguage: true } } },
    }),
    (row) => ({
      experimentId: row.experimentId,
      studyName: row.experiment.name,
      participantId: row.participantId,
      externalId: row.externalId,
      source: row.source,
      profile: row.profile,
      algorithmId: row.algorithmId,
      assignmentSource: row.assignmentSource,
      joinedAt: row.joinedAt,
      consentedAt: iso(row.consentedAt),
      consentTextHash: row.consentTextHash,
      contactAgain: row.contactAgain,
    }),
  );
  for await (const batch of participations) {
    for (const head of batch) {
      const experimentId = head.experimentId as string;
      const participantId = head.participantId as string;
      const opening = JSON.stringify(head);
      yield `${first ? '' : ','}${opening.slice(0, -1)},"interactions":`;
      first = false;
      yield* jsonArrayChunks(keysetBatches(
        (after: { createdAt: string; interactionId: string } | null) => prisma.researchExperimentInteraction.findMany({
          where: {
            experimentId,
            participantId,
            ...(after
              ? {
                  OR: [
                    { createdAt: { gt: after.createdAt } },
                    { createdAt: after.createdAt, interactionId: { gt: after.interactionId } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'asc' }, { interactionId: 'asc' }],
          take: EXPORT_ROWS,
        }),
        (interaction) => ({
          interactionId: interaction.interactionId,
          videoId: interaction.videoId,
          eventType: interaction.eventType,
          rating: interaction.rating,
          liked: interaction.liked,
          watchTimeMs: interaction.watchTimeMs,
          algorithmId: interaction.algorithmId,
          rank: interaction.rank,
          recommendationSetId: interaction.recommendationSetId,
          recommendedVideoIds: interaction.recommendedVideoIds,
          textFeedback: interaction.textFeedback,
          createdAt: interaction.createdAt,
          source: interaction.source,
          metadata: interaction.metadata,
        }),
      ));
      yield ',"questionnaireResponses":';
      yield* jsonArrayChunks(keysetBatches(
        (after: { questionId: string } | null) => prisma.researchExperimentQuestionnaireResponse.findMany({
          where: { experimentId, participantId, ...(after ? { questionId: { gt: after.questionId } } : {}) },
          orderBy: { questionId: 'asc' },
          take: EXPORT_ROWS,
        }),
        (response) => ({
          questionId: response.questionId,
          questionText: response.questionText,
          questionType: response.questionType,
          answerText: response.answerText,
          answerValue: response.answerValue,
          submittedAt: response.submittedAt.toISOString(),
        }),
      ));
      // The recommendation lists the study showed this participant (slate id,
      // arm, size); the researcher's diagnostics (fallback reasons, warnings)
      // are not about the participant and stay out.
      yield ',"recommendationSlates":';
      yield* jsonArrayChunks(keysetBatches(
        (after: { createdAt: Date; id: string } | null) => prisma.researchExperimentRankingEvent.findMany({
          where: { experimentId, participantId, source: 'participant', ...afterTimeAndId('createdAt', 'id', after) },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: EXPORT_ROWS,
          select: { id: true, slateId: true, algorithmId: true, candidateCount: true, returnedCount: true, createdAt: true },
        }),
        (event) => ({
          slateId: event.slateId,
          algorithmId: event.algorithmId,
          candidateCount: event.candidateCount,
          returnedCount: event.returnedCount,
          createdAt: event.createdAt.toISOString(),
        }),
      ));
      yield '}';
    }
  }
  yield ']';
}

/** The whole export, as JSON text chunks. */
export async function* personalDataChunks(userId: string, now = new Date()): AsyncGenerator<string> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const researcher = user.accountType === 'researcher';
  const head = {
    format: PERSONAL_DATA_EXPORT_FORMAT,
    version: PERSONAL_DATA_EXPORT_VERSION,
    exportedAt: now.toISOString(),
    account: {
      id: user.id,
      email: user.email,
      handle: user.handle,
      displayName: user.displayName,
      description: user.description,
      avatarColor: user.avatarColor,
      accountType: user.accountType,
      createdAt: user.createdAt.toISOString(),
      emailVerifiedAt: iso(user.emailVerifiedAt),
      isAdmin: user.isAdmin,
      subscriberCount: user.subscriberCount,
      storageUsedBytes: user.storageUsedBytes.toString(),
    },
    consents: {
      contactAgain: user.contactAgain,
      contactAgainUpdatedAt: iso(user.contactAgainUpdatedAt),
      privacyNoticeAcknowledgedAt: iso(user.privacyNoticeAcknowledgedAt),
      // The Terms of Use accepted ("" = none) and when.
      termsVersion: user.termsVersion,
      termsAcceptedAt: iso(user.termsAcceptedAt),
    },
  };
  yield JSON.stringify(head).slice(0, -1);

  // Sessions: when each sign-in token was issued, expires or was replaced; never the token or its hash.
  yield ',"sessions":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { createdAt: Date; id: string } | null) => prisma.refreshToken.findMany({
      where: { userId, ...afterTimeAndId('createdAt', 'id', after) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: EXPORT_ROWS,
      select: { id: true, createdAt: true, expiresAt: true, revokedAt: true },
    }),
    (token) => ({ createdAt: token.createdAt.toISOString(), expiresAt: token.expiresAt.toISOString(), replacedAt: iso(token.revokedAt) }),
  ));

  // Links emailed to the account (password reset, email confirmation): what
  // each was for, when it was sent, expires or stopped working; never the token or its hash.
  yield ',"emailLinks":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { createdAt: Date; id: string } | null) => prisma.accountToken.findMany({
      where: { userId, ...afterTimeAndId('createdAt', 'id', after) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: EXPORT_ROWS,
      select: { id: true, purpose: true, createdAt: true, expiresAt: true, consumedAt: true },
    }),
    (link) => ({
      purpose: link.purpose,
      sentAt: link.createdAt.toISOString(),
      expiresAt: link.expiresAt.toISOString(),
      usedOrReplacedAt: iso(link.consumedAt),
    }),
  ));

  yield ',"videos":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { id: string } | null) => prisma.video.findMany({
      where: { ownerId: userId, ...(after ? { id: { gt: after.id } } : {}) },
      orderBy: { id: 'asc' },
      take: EXPORT_ROWS,
    }),
    (video) => ({
      id: video.id,
      title: video.title,
      description: video.description,
      tags: video.tags,
      visibility: video.visibility,
      mimeType: video.mimeType,
      fileSize: video.fileSize,
      durationSec: video.durationSec,
      viewCount: video.viewCount,
      likeCount: video.likeCount,
      dislikeCount: video.dislikeCount,
      commentCount: video.commentCount,
      publishedAt: video.publishedAt.toISOString(),
      createdAt: video.createdAt.toISOString(),
    }),
  ));

  yield ',"comments":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { createdAt: Date; id: string } | null) => prisma.comment.findMany({
      where: { authorId: userId, ...afterTimeAndId('createdAt', 'id', after) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: EXPORT_ROWS,
    }),
    (comment) => ({
      id: comment.id,
      videoId: comment.videoId,
      parentId: comment.parentId,
      text: comment.text,
      likeCount: comment.likeCount,
      replyCount: comment.replyCount,
      edited: comment.edited,
      createdAt: comment.createdAt.toISOString(),
    }),
  ));

  yield ',"commentLikes":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { commentId: string } | null) => prisma.commentLike.findMany({
      where: { userId, ...(after ? { commentId: { gt: after.commentId } } : {}) },
      orderBy: { commentId: 'asc' },
      take: EXPORT_ROWS,
    }),
    (like) => ({ commentId: like.commentId, createdAt: like.createdAt.toISOString() }),
  ));

  yield ',"videoReactions":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { videoId: string } | null) => prisma.videoReaction.findMany({
      where: { userId, ...(after ? { videoId: { gt: after.videoId } } : {}) },
      orderBy: { videoId: 'asc' },
      take: EXPORT_ROWS,
    }),
    (reaction) => ({ videoId: reaction.videoId, type: reaction.type, createdAt: reaction.createdAt.toISOString() }),
  ));

  yield ',"subscriptions":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { channelId: string } | null) => prisma.subscription.findMany({
      where: { subscriberId: userId, ...(after ? { channelId: { gt: after.channelId } } : {}) },
      orderBy: { channelId: 'asc' },
      take: EXPORT_ROWS,
      select: { channelId: true, createdAt: true, channel: { select: { handle: true } } },
    }),
    (subscription) => ({
      channelId: subscription.channelId,
      channelHandle: subscription.channel.handle,
      createdAt: subscription.createdAt.toISOString(),
    }),
  ));

  yield ',"watchHistory":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { videoId: string } | null) => prisma.watchHistory.findMany({
      where: { userId, ...(after ? { videoId: { gt: after.videoId } } : {}) },
      orderBy: { videoId: 'asc' },
      take: EXPORT_ROWS,
    }),
    (entry) => ({ videoId: entry.videoId, watchedAt: entry.watchedAt.toISOString() }),
  ));

  // View de-duplication keys naming the account (`u:<id>`, kept at most 24 h):
  // which videos it viewed recently, and when.
  yield ',"viewDeduplication":';
  const viewerKey = `u:${userId}`;
  yield* jsonArrayChunks(keysetBatches(
    (after: { videoId: string; bucket: number } | null) => prisma.videoView.findMany({
      where: {
        viewerKey,
        ...(after ? { OR: [{ videoId: { gt: after.videoId } }, { videoId: after.videoId, bucket: { gt: after.bucket } }] } : {}),
      },
      orderBy: [{ videoId: 'asc' }, { bucket: 'asc' }],
      take: EXPORT_ROWS,
    }),
    (view) => ({ videoId: view.videoId, viewedAt: view.createdAt.toISOString() }),
  ));

  yield ',"research":{"participations":';
  yield* participationChunks(userId);

  // Invitations addressed to the account's email (or accepted with it): which
  // study, when it was sent and accepted. The invitation token is never kept in clear.
  yield ',"invitations":';
  const email = user.email.toLowerCase();
  yield* jsonArrayChunks(keysetBatches(
    (after: { id: string } | null) => prisma.researchExperimentInvitation.findMany({
      where: { OR: [{ email }, { acceptedByUserId: userId }], ...(after ? { id: { gt: after.id } } : {}) },
      orderBy: { id: 'asc' },
      take: EXPORT_ROWS,
      include: { experiment: { select: { name: true } } },
    }),
    (invitation) => {
      const summary = toInvitationSummary(invitation, now);
      return {
        experimentId: invitation.experimentId,
        studyName: invitation.experiment.name,
        email: summary.email,
        status: summary.status,
        sentAt: summary.sentAt,
        acceptedAt: summary.acceptedAt,
        expiresAt: summary.expiresAt,
      };
    },
  ));

  // A researcher's own research: what exists, and where each study's data is
  // exported (the study export holds its participants' data too).
  yield ',"ownedStudies":';
  yield* jsonArrayChunks(researcher
    ? keysetBatches(
        (after: { id: string } | null) => prisma.researchExperiment.findMany({
          where: { ownerId: userId, ...(after ? { id: { gt: after.id } } : {}) },
          orderBy: { id: 'asc' },
          take: EXPORT_ROWS,
          select: {
            id: true, code: true, name: true, status: true, participantMode: true, participantCount: true, shareData: true,
            createdAt: true, updatedAt: true,
          },
        }),
        (study) => ({
          id: study.id,
          code: study.code,
          name: study.name,
          status: study.status,
          participantMode: study.participantMode,
          participantCount: study.participantCount,
          sharedDataset: study.shareData,
          createdAt: study.createdAt.toISOString(),
          updatedAt: study.updatedAt.toISOString(),
          dataExport: `/api/v1/research/experiments/${encodeURIComponent(study.id)}/export?format=json`,
        }),
      )
    : emptyBatches());

  yield ',"environments":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { id: string } | null) => prisma.researchEnvironment.findMany({
      where: { ownerId: userId, ...(after ? { id: { gt: after.id } } : {}) },
      orderBy: { id: 'asc' },
      take: EXPORT_ROWS,
      select: { id: true, name: true, baseId: true, requirements: true, status: true, sizeBytes: true, createdAt: true },
    }),
    (environment) => ({
      id: environment.id,
      name: environment.name,
      baseId: environment.baseId,
      requirements: environment.requirements,
      status: environment.status,
      sizeBytes: environment.sizeBytes.toString(),
      createdAt: environment.createdAt.toISOString(),
    }),
  ));

  yield ',"publishedAlgorithms":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { id: string } | null) => prisma.publishedRecommenderAlgorithm.findMany({
      where: { ownerId: userId, ...(after ? { id: { gt: after.id } } : {}) },
      orderBy: { id: 'asc' },
      take: EXPORT_ROWS,
      select: { id: true, name: true, description: true, latestVersion: true, published: true, createdAt: true },
    }),
    (algorithm) => ({ ...algorithm, createdAt: algorithm.createdAt.toISOString() }),
  ));

  yield ',"computeUsage":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { day: string } | null) => prisma.researchComputeUsage.findMany({
      where: { ownerId: userId, ...(after ? { day: { gt: after.day } } : {}) },
      orderBy: { day: 'asc' },
      take: EXPORT_ROWS,
      select: { day: true, cpuMs: true },
    }),
    (usage) => ({ day: usage.day, cpuMs: usage.cpuMs }),
  ));

  yield ',"invitationEmailUsage":';
  yield* jsonArrayChunks(keysetBatches(
    (after: { day: string } | null) => prisma.researchInvitationUsage.findMany({
      where: { ownerId: userId, ...(after ? { day: { gt: after.day } } : {}) },
      orderBy: { day: 'asc' },
      take: EXPORT_ROWS,
      select: { day: true, emailCount: true },
    }),
    (usage) => ({ day: usage.day, emailCount: usage.emailCount }),
  ));
  // The last member: a file without it was cut short (a failure mid-stream
  // cannot change the 200 already sent) and must be downloaded again.
  yield '},"complete":true}';
}

async function* emptyBatches(): AsyncGenerator<Row[]> {
  // Nothing to list.
}
