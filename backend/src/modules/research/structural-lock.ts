import { Prisma } from '@prisma/client';
import { AppError } from '../../lib/errors.js';
import { canonicalProjectJson, parseStoredProjectFiles } from './project-files.js';
import { parsePublishedAlgorithmSnapshots, publishedAlgorithmArmId, type PublishedAlgorithmSnapshot } from './published-algorithms.js';
import {
  RESEARCH_ERROR_CODES,
  type SyncInteractionRowInput,
  type SyncUserRowInput,
  type SyncVideoRowInput,
} from './schemas.js';
import { normalizeVideoIdList } from './video-ids.js';
import { jsonStrings } from './shared.js';

// Structural lock of `PUT …/database` (contract C14). Once data collection
// started — a participant joined, runtime/synthetic data or a ranking event
// exists — the parts of an experiment its data depends on can no longer
// change; everything else (texts, question wording, invitee list, …) still
// can. Locked parts: the videos, arms and ranking pipeline, participant and
// assignment modes, the imports, the completion rule's inputs (feedback
// types, warm-up list and watch time, videos per participant, training video
// selection — changing them would retroactively complete or un-complete
// participants' videos), the questionnaire's structure (whether it is
// shown, its question ids, types and order — answers are keyed by them; only
// the wording of a question may change) and the informed-consent text (the
// participants agreed to exactly that text). A queued or running synthetic run
// locks the whole experiment: it reads the configuration after its
// enrichment pass. Evaluated inside the saving transaction, after `SELECT …
// FOR UPDATE` on the experiment row, which joins also lock (see
// participant.routes.ts), so a join cannot slip between the check and the
// write.

export const LOCKED_MESSAGE_PREFIX =
  'Structural synchronization is locked after data collection starts. Use the safe experiment patch controls instead.';

/** Experiment columns the lock compares (no raw imports). */
export const structuralSelect = {
  syncVersion: true,
  ownerId: true,
  participantMode: true,
  algorithmAssignmentMode: true,
  experimentPurpose: true,
  algorithms: true,
  publishedAlgorithms: true,
  customAlgorithmName: true,
  customAlgorithmCode: true,
  customAlgorithmMode: true,
  customProjectFiles: true,
  customProjectEnvironmentId: true,
  preFilterMethods: true,
  postFilterMethods: true,
  customPreFilterName: true,
  customPreFilterCode: true,
  customPostFilterName: true,
  customPostFilterCode: true,
  feedbackTypes: true,
  warmupVideoIds: true,
  warmupMinWatchSeconds: true,
  interactionDepth: true,
  trainingVideoSelection: true,
  trainingVideoIds: true,
  endFormEnabled: true,
  questions: true,
  consentText: true,
  // Not structural: read so a save derives the arm rows' `shared` flag.
  shareAlgorithm: true,
  syntheticRunStatus: true,
  syntheticRunCompleted: true,
  syntheticRunTotal: true,
  syntheticRunError: true,
} satisfies Prisma.ResearchExperimentSelect;
export type StructuralRow = Prisma.ResearchExperimentGetPayload<{ select: typeof structuralSelect }>;

export interface DataCollectionState {
  participants: boolean;
  interactions: boolean;
  questionnaireResponses: boolean;
  syntheticLlmCalls: boolean;
  rankingEvents: boolean;
}

export async function dataCollectionState(tx: Prisma.TransactionClient, experimentId: string): Promise<DataCollectionState> {
  const [row] = await tx.$queryRaw<DataCollectionState[]>`
    SELECT
      EXISTS (SELECT 1 FROM "ResearchExperimentUser"
              WHERE "experimentId" = ${experimentId} AND ("accountId" IS NOT NULL OR "source" <> 'imported')) AS "participants",
      EXISTS (SELECT 1 FROM "ResearchExperimentInteraction"
              WHERE "experimentId" = ${experimentId} AND "source" <> 'imported') AS "interactions",
      EXISTS (SELECT 1 FROM "ResearchExperimentQuestionnaireResponse" WHERE "experimentId" = ${experimentId}) AS "questionnaireResponses",
      EXISTS (SELECT 1 FROM "ResearchExperimentSyntheticLlmCall" WHERE "experimentId" = ${experimentId}) AS "syntheticLlmCalls",
      EXISTS (SELECT 1 FROM "ResearchExperimentRankingEvent" WHERE "experimentId" = ${experimentId}) AS "rankingEvents"`;
  return row!;
}

export function collectionStarted(state: DataCollectionState): boolean {
  return state.participants || state.interactions || state.questionnaireResponses || state.syntheticLlmCalls || state.rankingEvents;
}

export function experimentLocked(message: string): AppError {
  return new AppError(409, RESEARCH_ERROR_CODES.experimentLocked, message);
}

/** The incoming structural configuration of a save. */
export interface IncomingStructure {
  participantMode: string;
  algorithmAssignmentMode: string;
  experimentPurpose: string;
  /** Configured arm ids in assignment order. */
  arms: string[];
  publishedAlgorithms: PublishedAlgorithmSnapshot[];
  customAlgorithmName: string;
  customAlgorithmCode: string;
  customAlgorithmMode: string;
  customProjectFiles: Record<string, string>;
  customProjectEnvironmentId: string;
  preFilterMethods: string[];
  postFilterMethods: string[];
  customPreFilterName: string;
  customPreFilterCode: string;
  customPostFilterName: string;
  customPostFilterCode: string;
  feedbackTypes: readonly string[];
  warmupVideoIds: string;
  warmupMinWatchSeconds: number;
  interactionDepth: number;
  trainingVideoSelection: string;
  trainingVideoIds: string;
  endFormEnabled: boolean;
  questions: ReadonlyArray<{ id: string; type: string }>;
  consentText: string;
  /** Video rows in position order; null when the save keeps the stored videos. */
  videos: readonly SyncVideoRowInput[] | null;
  /** Imported participant rows; null when the save keeps the stored rows. */
  importedUsers: readonly SyncUserRowInput[] | null;
  /** Imported interaction rows; null when the save keeps the stored rows. */
  importedInteractions: readonly SyncInteractionRowInput[] | null;
  /** The raw import texts the save writes (a key left out keeps the stored text). */
  rawImports: Partial<Record<RawImportColumn, string>>;
}

/** Raw researcher import texts stored on the experiment row. */
export type RawImportColumn = 'videoIds' | 'importedInteractions' | 'metadata' | 'userIds';

/**
 * The entries of a researcher-typed video list as completion and training
 * read them (`configuredVideos`): one per line, only the first tab- or
 * comma-separated field (a label after it, blank lines and surrounding spaces
 * do not count).
 */
function videoListEntries(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.split(/[\t,]/, 1)[0]?.trim() ?? '')
    .filter(Boolean);
}

/** The questionnaire's structure: ids and types in order (the wording is free). */
function questionStructure(questions: ReadonlyArray<{ id: string; type: string }>): string[] {
  return questions.map((question) => `${question.id}\u0000${question.type}`);
}

function storedQuestions(value: Prisma.JsonValue): Array<{ id: string; type: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const { id, type } = item as Record<string, unknown>;
    return typeof id === 'string' && typeof type === 'string' ? [{ id, type }] : [];
  });
}

function storedArms(row: StructuralRow): string[] {
  const builtIns = jsonStrings(row.algorithms).map((value) => value.trim()).filter(Boolean);
  const published = parsePublishedAlgorithmSnapshots(row.publishedAlgorithms).map((snapshot) => publishedAlgorithmArmId(snapshot.publicationId));
  const custom = row.customAlgorithmName.trim();
  return [...builtIns, ...published, ...(custom ? [custom] : [])];
}

const sameList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index]);
const sortedCopy = (values: Iterable<string>) => [...values].sort();

/**
 * Names of the structural parts a save would change. Compared against the
 * stored rows, never against client copies of them.
 */
export async function structuralChanges(
  tx: Prisma.TransactionClient,
  experimentId: string,
  stored: StructuralRow,
  incoming: IncomingStructure,
): Promise<string[]> {
  const changes: string[] = [];
  if (stored.participantMode !== incoming.participantMode) changes.push('participant mode');
  if (stored.algorithmAssignmentMode !== incoming.algorithmAssignmentMode) changes.push('algorithm assignment mode');
  if (stored.experimentPurpose !== incoming.experimentPurpose) changes.push('experiment purpose');
  if (!sameList(storedArms(stored), incoming.arms)) changes.push('algorithm arms');
  const snapshotKey = (snapshots: PublishedAlgorithmSnapshot[]) => snapshots.map((snapshot) => `${snapshot.publicationId}@${snapshot.version}`);
  const implementationChanged =
    !sameList(snapshotKey(parsePublishedAlgorithmSnapshots(stored.publishedAlgorithms)), snapshotKey(incoming.publishedAlgorithms))
    || stored.customAlgorithmCode !== incoming.customAlgorithmCode
    || stored.customAlgorithmMode !== incoming.customAlgorithmMode
    || canonicalProjectJson(parseStoredProjectFiles(stored.customProjectFiles)) !== canonicalProjectJson(incoming.customProjectFiles)
    || stored.customProjectEnvironmentId !== incoming.customProjectEnvironmentId
    || !sameList(jsonStrings(stored.preFilterMethods), incoming.preFilterMethods)
    || !sameList(jsonStrings(stored.postFilterMethods), incoming.postFilterMethods)
    || stored.customPreFilterName !== incoming.customPreFilterName
    || stored.customPreFilterCode !== incoming.customPreFilterCode
    || stored.customPostFilterName !== incoming.customPostFilterName
    || stored.customPostFilterCode !== incoming.customPostFilterCode;
  if (implementationChanged) changes.push('ranking pipeline (algorithm or filter code)');

  const completionChanged =
    !sameList(sortedCopy(new Set(jsonStrings(stored.feedbackTypes))), sortedCopy(new Set(incoming.feedbackTypes)))
    || !sameList(videoListEntries(stored.warmupVideoIds), videoListEntries(incoming.warmupVideoIds))
    || stored.warmupMinWatchSeconds !== incoming.warmupMinWatchSeconds
    || stored.interactionDepth !== incoming.interactionDepth
    || stored.trainingVideoSelection !== incoming.trainingVideoSelection
    || !sameList(videoListEntries(stored.trainingVideoIds), videoListEntries(incoming.trainingVideoIds));
  if (completionChanged) {
    changes.push('completion rule (feedback types, warm-up videos or watch time, videos per participant, training videos)');
  }
  if (
    stored.endFormEnabled !== incoming.endFormEnabled
    || !sameList(questionStructure(storedQuestions(stored.questions)), questionStructure(incoming.questions))
  ) {
    changes.push('questionnaire structure (questions added, removed, reordered or retyped; only the wording may change)');
  }
  // Participants agreed to this exact text: an edit would leave consents that
  // name another text (API-CONTRACT.md "Informed consent").
  if (stored.consentText !== incoming.consentText) changes.push('informed consent text (participants agreed to it)');

  // The imports: after collection started their rows and raw texts must stay
  // exactly as stored (a content edit would otherwise be dropped while the
  // draft kept it: REVIEW-1B risk 3). Compared on what a save would write.
  const rawColumns = Object.keys(incoming.rawImports) as RawImportColumn[];
  const [videos, users, interactions, raw] = await Promise.all([
    incoming.videos === null ? null : tx.researchExperimentVideo.findMany({
      where: { experimentId },
      orderBy: [{ position: 'asc' }, { videoId: 'asc' }],
      select: {
        videoId: true, source: true, sourceId: true, url: true, datasetName: true, position: true, inDataset: true,
        title: true, providerUrl: true, thumbnailUrl: true, enrichedAt: true,
      },
    }),
    incoming.importedUsers === null ? null : tx.researchExperimentUser.findMany({
      where: { experimentId, source: 'imported' },
      select: { participantId: true, algorithmId: true, accountId: true, profile: true, assignmentSource: true, joinedAt: true },
    }),
    incoming.importedInteractions === null ? null : tx.researchExperimentInteraction.findMany({
      where: { experimentId, source: 'imported' },
      select: {
        interactionId: true, participantId: true, videoId: true, eventType: true, rating: true, liked: true, watchTimeMs: true,
        algorithmId: true, rank: true, recommendationSetId: true, recommendedVideoIds: true, recommendationLatencyMs: true,
        textFeedback: true, createdAt: true, metadata: true,
      },
    }),
    rawColumns.length === 0 ? null : tx.researchExperiment.findUnique({
      where: { id: experimentId },
      select: Object.fromEntries(rawColumns.map((column) => [column, true])) as Record<RawImportColumn, true>,
    }),
  ]);
  if (videos && incoming.videos) {
    const sameIds = sameList(videos.map((video) => video.videoId), incoming.videos.map((video) => video.videoId));
    if (!sameIds) changes.push('videos');
    else {
      const edited = incoming.videos.some((video, index) => {
        const row = videos[index]!;
        const researcherOwned = row.source !== video.source || row.sourceId !== video.sourceId || row.url !== video.url
          || row.datasetName !== video.datasetName || row.position !== video.position || row.inDataset !== video.inDataset;
        // Title and links are the researcher's until enrichment wrote its own (imported-tables.ts).
        const unenriched = row.enrichedAt === ''
          && (row.title !== video.title || row.providerUrl !== video.providerUrl || row.thumbnailUrl !== video.thumbnailUrl);
        return researcherOwned || unenriched;
      });
      if (edited) changes.push('video rows (source, id, URL, dataset, dataset membership, position or title)');
    }
  }
  if (users && incoming.importedUsers) {
    const identity = (id: string, algorithmId: string) => `${id}\u0000${algorithmId}`;
    if (!sameList(
      sortedCopy(users.map((user) => identity(user.participantId, user.algorithmId))),
      sortedCopy(incoming.importedUsers.map((user) => identity(user.userId, user.algorithmId))),
    )) {
      changes.push('imported participants');
    } else {
      // A row bound to an account (a manual claim) is the participant's now: only its identity is compared.
      const unbound = new Map(users.filter((user) => user.accountId === null).map((user) => [user.participantId, user]));
      const edited = incoming.importedUsers.some((user) => {
        const row = unbound.get(user.userId);
        return row !== undefined
          && (row.profile !== user.profile || row.assignmentSource !== user.assignmentSource || row.joinedAt !== user.joinedAt);
      });
      if (edited) changes.push('imported participant rows (profile, assignment source or join time)');
    }
  }
  if (interactions && incoming.importedInteractions) {
    if (!sameList(
      sortedCopy(interactions.map((row) => row.interactionId)),
      sortedCopy(incoming.importedInteractions.map((row) => row.interactionId)),
    )) {
      changes.push('imported interactions');
    } else {
      const byId = new Map(interactions.map((row) => [row.interactionId, row]));
      const edited = incoming.importedInteractions.some((row) => {
        const stored = byId.get(row.interactionId)!;
        return stored.participantId !== row.userId || stored.videoId !== row.videoId || stored.eventType !== row.eventType
          || stored.rating !== row.rating || stored.liked !== row.liked || stored.watchTimeMs !== row.watchTimeMs
          || stored.algorithmId !== row.algorithmId || stored.rank !== row.rank
          || stored.recommendationSetId !== row.recommendationSetId
          || stored.recommendedVideoIds !== normalizeVideoIdList(row.recommendedVideoIds)
          || stored.recommendationLatencyMs !== row.recommendationLatencyMs || stored.textFeedback !== row.textFeedback
          || stored.createdAt !== row.createdAt || stored.metadata !== row.metadata;
      });
      if (edited) changes.push('imported interaction rows');
    }
  }
  if (raw && rawColumns.some((column) => raw[column] !== incoming.rawImports[column])) {
    changes.push('raw imports (video list, interactions, metadata or participant ids text)');
  }
  return changes;
}
