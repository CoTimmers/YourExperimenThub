import { Prisma } from '@prisma/client';
import { publishedAlgorithmArmId, type PublishedAlgorithmSnapshot } from './published-algorithms.js';
import {
  BUILT_IN_ALGORITHM_LABELS,
  type SyncInteractionRowInput,
  type SyncUserRowInput,
  type SyncVideoRowInput,
} from './schemas.js';
import { normalizeVideoIdList } from './video-ids.js';

// The tables a save (`PUT …/database`) writes. Researcher imports (videos,
// imported participants and interactions) come from the body; the arm and
// questionnaire rows are derived from the draft — a client never sends them.

/** The imported tables of a save; `undefined` keeps the stored rows of an existing experiment. */
export interface ImportedTablesInput {
  videos?: readonly SyncVideoRowInput[] | undefined;
  users?: readonly SyncUserRowInput[] | undefined;
  interactions?: readonly SyncInteractionRowInput[] | undefined;
}

/**
 * Writes the provided imported tables of `experimentId` (inside the saving
 * transaction):
 * - videos: upserted by id. The researcher's identity fields (`source`,
 *   `sourceId`, `url`, `datasetName`, `position`, `inDataset`) are written, and `title`,
 *   `providerUrl` and `thumbnailUrl` while the row was never enriched; the
 *   server-owned fields of a video the experiment already has (`playable`,
 *   every enrichment field, those three once enrichment wrote them, and an
 *   enrichment claim in flight) are left exactly as stored, so a stale copy
 *   can never overwrite what the enrichment wrote — unless the save changes
 *   the video's identity (`source`, `sourceId` or `url`): that is a new video
 *   (REVIEW-1B B3), which takes `playable` and every metadata field from the
 *   save and starts enrichment over (`pending`, claim released). Videos no
 *   longer listed are deleted. Stored rows are never loaded into memory.
 * - users: imported participant rows are replaced, except rows bound to an
 *   account (a manual-mode claim), which are never deleted or rewritten.
 * - interactions: imported rows are replaced.
 */
export async function writeImportedTables(
  tx: Prisma.TransactionClient,
  experimentId: string,
  tables: ImportedTablesInput,
): Promise<void> {
  if (tables.videos) await upsertVideos(tx, experimentId, tables.videos);
  if (tables.users) {
    await tx.researchExperimentUser.deleteMany({ where: { experimentId, source: 'imported', accountId: null } });
    if (tables.users.length > 0) {
      await tx.researchExperimentUser.createMany({
        data: tables.users.map((user) => ({
          experimentId,
          participantId: user.userId,
          accountId: null,
          source: 'imported',
          profile: user.profile,
          contactAgain: false,
          algorithmId: user.algorithmId,
          assignmentSource: user.assignmentSource,
          joinedAt: user.joinedAt,
        })),
        // A bound imported row of the same id stays as it is.
        skipDuplicates: true,
      });
    }
  }
  if (tables.interactions) {
    await tx.researchExperimentInteraction.deleteMany({ where: { experimentId, source: 'imported' } });
    if (tables.interactions.length > 0) {
      await tx.researchExperimentInteraction.createMany({
        data: tables.interactions.map((interaction) => ({
          experimentId,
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
          recommendedVideoIds: normalizeVideoIdList(interaction.recommendedVideoIds),
          recommendationLatencyMs: interaction.recommendationLatencyMs,
          textFeedback: interaction.textFeedback,
          createdAt: interaction.createdAt,
          source: 'imported',
          metadata: interaction.metadata,
        })),
      });
    }
  }
}

async function upsertVideos(tx: Prisma.TransactionClient, experimentId: string, videos: readonly SyncVideoRowInput[]): Promise<void> {
  const ids = videos.map((video) => video.videoId);
  await tx.$executeRaw`
    DELETE FROM "ResearchExperimentVideo"
    WHERE "experimentId" = ${experimentId} AND NOT ("videoId" = ANY(${ids}::text[]))`;
  if (videos.length === 0) return;
  const column = <K extends keyof SyncVideoRowInput>(key: K) => videos.map((video) => video[key]);
  // One statement for any number of rows: every column is one array parameter.
  await tx.$executeRaw`
    INSERT INTO "ResearchExperimentVideo" (
      "experimentId", "videoId", "source", "sourceId", "title", "url", "providerUrl", "thumbnailUrl",
      "description", "channelTitle", "publishedAt", "durationSeconds", "viewCount", "likeCount", "commentCount",
      "tags", "metadataJson", "enrichmentStatus", "enrichedAt", "enrichmentError", "datasetName", "position", "playable",
      "inDataset"
    )
    SELECT ${experimentId}, v."videoId", v."source", v."sourceId", v."title", v."url", v."providerUrl", v."thumbnailUrl",
      v."description", v."channelTitle", v."publishedAt", v."durationSeconds", v."viewCount", v."likeCount", v."commentCount",
      v."tags", CASE WHEN v."metadataJson" = '' THEN NULL ELSE v."metadataJson"::jsonb END,
      v."enrichmentStatus", v."enrichedAt", v."enrichmentError", v."datasetName", v."position", v."playable", v."inDataset"
    FROM unnest(
      ${ids}::text[], ${column('source')}::text[], ${column('sourceId')}::text[], ${column('title')}::text[],
      ${column('url')}::text[], ${column('providerUrl')}::text[], ${column('thumbnailUrl')}::text[],
      ${column('description')}::text[], ${column('channelTitle')}::text[], ${column('publishedAt')}::text[],
      ${column('durationSeconds')}::int[], ${column('viewCount')}::text[], ${column('likeCount')}::text[],
      ${column('commentCount')}::text[], ${column('tags')}::text[],
      ${videos.map((video) => (video.metadataJson === null ? '' : JSON.stringify(video.metadataJson)))}::text[],
      ${column('enrichmentStatus')}::text[], ${column('enrichedAt')}::text[], ${column('enrichmentError')}::text[],
      ${column('datasetName')}::text[], ${column('position')}::int[], ${column('playable')}::boolean[],
      ${column('inDataset')}::boolean[]
    ) AS v(
      "videoId", "source", "sourceId", "title", "url", "providerUrl", "thumbnailUrl", "description", "channelTitle",
      "publishedAt", "durationSeconds", "viewCount", "likeCount", "commentCount", "tags", "metadataJson",
      "enrichmentStatus", "enrichedAt", "enrichmentError", "datasetName", "position", "playable", "inDataset"
    )
    ON CONFLICT ("experimentId", "videoId") DO UPDATE SET
      "source" = EXCLUDED."source",
      "sourceId" = EXCLUDED."sourceId",
      "url" = EXCLUDED."url",
      "datasetName" = EXCLUDED."datasetName",
      "position" = EXCLUDED."position",
      "inDataset" = EXCLUDED."inDataset",
      -- Enrichment and playability are server-owned for an existing video
      -- (a stale builder copy never overwrites them) — unless the save changes
      -- the video's identity (source, sourceId, url): then it is a new video
      -- (REVIEW-1B B3): the save's playable flag and metadata are taken and
      -- enrichment starts over (pending, claim released).
      "title" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") OR "ResearchExperimentVideo"."enrichedAt" = '' THEN EXCLUDED."title" ELSE "ResearchExperimentVideo"."title" END,
      "providerUrl" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") OR "ResearchExperimentVideo"."enrichedAt" = '' THEN EXCLUDED."providerUrl" ELSE "ResearchExperimentVideo"."providerUrl" END,
      "thumbnailUrl" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") OR "ResearchExperimentVideo"."enrichedAt" = '' THEN EXCLUDED."thumbnailUrl" ELSE "ResearchExperimentVideo"."thumbnailUrl" END,
      "description" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."description" ELSE "ResearchExperimentVideo"."description" END,
      "channelTitle" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."channelTitle" ELSE "ResearchExperimentVideo"."channelTitle" END,
      "publishedAt" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."publishedAt" ELSE "ResearchExperimentVideo"."publishedAt" END,
      "durationSeconds" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."durationSeconds" ELSE "ResearchExperimentVideo"."durationSeconds" END,
      "viewCount" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."viewCount" ELSE "ResearchExperimentVideo"."viewCount" END,
      "likeCount" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."likeCount" ELSE "ResearchExperimentVideo"."likeCount" END,
      "commentCount" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."commentCount" ELSE "ResearchExperimentVideo"."commentCount" END,
      "tags" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."tags" ELSE "ResearchExperimentVideo"."tags" END,
      "metadataJson" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."metadataJson" ELSE "ResearchExperimentVideo"."metadataJson" END,
      "playable" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN EXCLUDED."playable" ELSE "ResearchExperimentVideo"."playable" END,
      "enrichmentStatus" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN 'pending' ELSE "ResearchExperimentVideo"."enrichmentStatus" END,
      "enrichedAt" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN '' ELSE "ResearchExperimentVideo"."enrichedAt" END,
      "enrichmentError" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN '' ELSE "ResearchExperimentVideo"."enrichmentError" END,
      "enrichmentClaimId" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN '' ELSE "ResearchExperimentVideo"."enrichmentClaimId" END,
      "enrichmentClaimedAt" = CASE WHEN ("ResearchExperimentVideo"."source", "ResearchExperimentVideo"."sourceId", "ResearchExperimentVideo"."url") IS DISTINCT FROM (EXCLUDED."source", EXCLUDED."sourceId", EXCLUDED."url") THEN NULL ELSE "ResearchExperimentVideo"."enrichmentClaimedAt" END`;
}

/** The arm row fields a save derives (contract C14: the arms are the configured ones, nothing else). */
export interface DerivedArm {
  algorithmId: string;
  label: string;
  source: 'baseline' | 'published' | 'custom';
  shared: boolean;
  trainBeforeStart: boolean;
  warmupInteractions: number;
}

/**
 * Arm rows of a draft, in assignment order: built-in arms (the catalog
 * label), published snapshots (`<name> v<version>`, always shared) and the
 * researcher's arm. `shared` of the built-in and researcher arms is the
 * stored `shareAlgorithm` flag (PATCH only).
 */
export function derivedAlgorithmRows(draft: {
  algorithms: readonly string[];
  publishedAlgorithms: readonly PublishedAlgorithmSnapshot[];
  customAlgorithmName: string;
  trainBeforeStart: boolean;
  warmupInteractions: number;
}, shareAlgorithm: boolean): DerivedArm[] {
  const common = { trainBeforeStart: draft.trainBeforeStart, warmupInteractions: draft.warmupInteractions };
  const rows: DerivedArm[] = [];
  const seen = new Set<string>();
  const push = (row: DerivedArm) => {
    if (!row.algorithmId || seen.has(row.algorithmId)) return;
    seen.add(row.algorithmId);
    rows.push(row);
  };
  for (const raw of draft.algorithms) {
    const algorithmId = raw.trim();
    const label = (BUILT_IN_ALGORITHM_LABELS as Record<string, string>)[algorithmId] ?? algorithmId;
    push({ algorithmId, label, source: 'baseline', shared: shareAlgorithm, ...common });
  }
  for (const snapshot of draft.publishedAlgorithms) {
    push({
      algorithmId: publishedAlgorithmArmId(snapshot.publicationId),
      label: `${snapshot.name} v${snapshot.version}`,
      source: 'published',
      shared: true,
      ...common,
    });
  }
  const custom = draft.customAlgorithmName.trim();
  if (custom) push({ algorithmId: custom, label: custom, source: 'custom', shared: shareAlgorithm, ...common });
  return rows;
}

/** Questionnaire rows of a draft: one per question, positions from 1. */
export function derivedQuestionRows(questions: ReadonlyArray<{ id: string; text: string; type: string }>) {
  return questions.map((question, index) => ({
    questionId: question.id,
    text: question.text,
    type: question.type,
    position: index + 1,
  }));
}

/** Re-derives the stored arm rows' `shared` flag after a PATCH of `shareAlgorithm`. */
export async function applyShareAlgorithm(
  tx: Prisma.TransactionClient,
  experimentId: string,
  shareAlgorithm: boolean,
): Promise<void> {
  await tx.researchExperimentAlgorithm.updateMany({
    where: { experimentId, source: { in: ['baseline', 'custom'] } },
    data: { shared: shareAlgorithm },
  });
}
