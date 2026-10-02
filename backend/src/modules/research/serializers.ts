import { createHmac } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { dataKey } from '../../lib/data-keys.js';
import { consentTextHash } from './consent.js';
import type { PythonExperimentInteraction } from './python-filter-client.js';
import { parseStoredProjectFiles } from './project-files.js';
import { parsePublishedAlgorithmSnapshots } from './published-algorithms.js';
import { jsonArray, jsonText } from './shared.js';

// Row -> payload transformations. Owner payloads keep everything; participant
// and shared (public) payloads are explicit allow-lists, so a column added to
// the schema never becomes public by accident. Video ids are served exactly as
// stored: they were checked when written (video-ids.ts).

/**
 * The experiment row's raw researcher imports (up to ~5 MB together). Only
 * the owner's full draft (`GET …/database`, exports) and the participant
 * draft (`videoIds`) read them; every other query omits them.
 */
export const omitRawImports = {
  videoIds: true,
  importedInteractions: true,
  metadata: true,
  userIds: true,
} satisfies Prisma.ResearchExperimentOmit;

export type ResearchExperimentRow = Prisma.ResearchExperimentGetPayload<{}>;
export type ExperimentSummaryRow = Prisma.ResearchExperimentGetPayload<{ omit: typeof omitRawImports }>;
export type ResearchExperimentVideoRow = Prisma.ResearchExperimentVideoGetPayload<{}>;
export type ResearchExperimentInteractionRow = Prisma.ResearchExperimentInteractionGetPayload<{}>;

export function toPythonExperimentInteraction(
  interaction: Pick<
    ResearchExperimentInteractionRow,
    'participantId' | 'videoId' | 'eventType' | 'rating' | 'liked' | 'watchTimeMs' | 'createdAt' | 'metadata'
  >,
): PythonExperimentInteraction {
  return {
    userId: interaction.participantId.slice(0, 500),
    videoId: interaction.videoId.slice(0, 500),
    eventType: interaction.eventType.slice(0, 120),
    rating: interaction.rating.slice(0, 120),
    liked: interaction.liked.slice(0, 120),
    watchTimeMs: interaction.watchTimeMs.slice(0, 120),
    createdAt: interaction.createdAt.slice(0, 80),
    metadata: interaction.metadata.slice(0, 10_000),
  };
}

// jsonb keeps object keys in its own order (shorter keys first). Draft objects
// are re-emitted in the key order of their Zod schemas (SyntheticPersonaSchema,
// ExperimentQuestionSchema — a test keeps these lists equal), which is the
// order they were written and served in before jsonb.
export const PERSONA_KEY_ORDER = ['id', 'name', 'description', 'runCount'] as const;
export const QUESTION_KEY_ORDER = ['id', 'text', 'type'] as const;

function inKeyOrder(value: Prisma.JsonValue, keys: readonly string[]): Prisma.JsonValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const ordered: Prisma.JsonObject = {};
  for (const key of keys) if (key in value) ordered[key] = value[key]!;
  for (const [key, item] of Object.entries(value)) if (!(key in ordered)) ordered[key] = item;
  return ordered;
}

type RawImports = Pick<ResearchExperimentRow, 'videoIds' | 'importedInteractions' | 'metadata' | 'userIds'>;

/**
 * The owner draft. With `raw` the four raw import fields are emitted in their
 * usual place; without it (listings, PATCH answers) they are left out.
 */
function draftOf(row: ExperimentSummaryRow, raw: RawImports | null) {
  return {
    id: row.id,
    researcherId: row.ownerId,
    code: row.code,
    name: row.name,
    status: row.status,
    experimentPurpose: row.experimentPurpose,
    trainingVideoSelection: row.trainingVideoSelection,
    trainingVideoIds: row.trainingVideoIds,
    participantInstructions: row.participantInstructions,
    consentText: row.consentText,
    // Read-only: the SHA-256 of `consentText` a first join sends back as the participant's agreement.
    consentTextHash: consentTextHash(row.consentText),
    completionUrl: row.completionUrl,
    datasetMode: row.datasetMode,
    datasetName: row.datasetName,
    ...(raw ? { videoIds: raw.videoIds, interactions: raw.importedInteractions, metadata: raw.metadata } : {}),
    videoFormat: row.videoFormat,
    ...(raw ? { userIds: raw.userIds } : {}),
    participantMode: row.participantMode,
    participantEmails: jsonArray(row.participantEmails),
    openRouterModel: row.openRouterModel,
    syntheticPersonas: jsonArray(row.syntheticPersonas).map((persona) => inKeyOrder(persona, PERSONA_KEY_ORDER)),
    syntheticSystemPrompt: row.syntheticSystemPrompt,
    syntheticChoicePrompt: row.syntheticChoicePrompt,
    syntheticDecisionPrompt: row.syntheticDecisionPrompt,
    syntheticQuestionnairePrompt: row.syntheticQuestionnairePrompt,
    syntheticRunStatus: row.syntheticRunStatus,
    syntheticRunCompleted: row.syntheticRunCompleted,
    syntheticRunTotal: row.syntheticRunTotal,
    syntheticRunError: row.syntheticRunError,
    algorithms: jsonArray(row.algorithms),
    publishedAlgorithms: parsePublishedAlgorithmSnapshots(row.publishedAlgorithms),
    algorithmAssignmentMode: row.algorithmAssignmentMode,
    customAlgorithmName: row.customAlgorithmName,
    customAlgorithmCode: row.customAlgorithmCode,
    customAlgorithmMode: row.customAlgorithmMode,
    customProjectFiles: parseStoredProjectFiles(row.customProjectFiles),
    customProjectEnvironmentId: row.customProjectEnvironmentId,
    participantLanguage: row.participantLanguage,
    preFilterMethods: jsonArray(row.preFilterMethods),
    postFilterMethods: jsonArray(row.postFilterMethods),
    customPreFilterName: row.customPreFilterName,
    customPreFilterCode: row.customPreFilterCode,
    customPostFilterName: row.customPostFilterName,
    customPostFilterCode: row.customPostFilterCode,
    shareAlgorithm: row.shareAlgorithm,
    trainBeforeStart: row.trainBeforeStart,
    warmupInteractions: row.warmupInteractions,
    warmupVideoIds: row.warmupVideoIds,
    warmupMinWatchSeconds: row.warmupMinWatchSeconds,
    feedbackTypes: jsonArray(row.feedbackTypes),
    interactionDepth: row.interactionDepth,
    recommendationLimit: row.recommendationLimit,
    endFormEnabled: row.endFormEnabled,
    questions: jsonArray(row.questions).map((question) => inKeyOrder(question, QUESTION_KEY_ORDER)),
    shareData: row.shareData,
    shareDataOnPublish: row.shareDataOnPublish,
    participantCount: row.participantCount,
    syncVersion: row.syncVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The complete owner draft (`GET …/database`, whole-study export). */
export function toDraft(row: ResearchExperimentRow) {
  return draftOf(row, row) as ReturnType<typeof draftOf> & {
    videoIds: string;
    interactions: string;
    metadata: string;
    userIds: string;
  };
}

/** The owner draft without the raw import fields (`mine`, PATCH answers). */
export function toDraftSummary(row: ExperimentSummaryRow) {
  return draftOf(row, null);
}

/** `database.experiment` of owner, participant and shared payloads (owner shape). */
export function databaseExperimentPayload(row: Pick<
  ExperimentSummaryRow,
  'id' | 'code' | 'name' | 'ownerId' | 'status' | 'datasetMode' | 'videoFormat' | 'preFilterMethods'
  | 'postFilterMethods' | 'customPreFilterName' | 'customPostFilterName' | 'createdAt' | 'updatedAt'
>) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    researcherId: row.ownerId,
    status: row.status,
    datasetMode: row.datasetMode,
    videoFormat: row.videoFormat,
    preFilterMethods: jsonArray(row.preFilterMethods),
    postFilterMethods: jsonArray(row.postFilterMethods),
    customPreFilterName: row.customPreFilterName,
    customPostFilterName: row.customPostFilterName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---- table rows (owner shapes; the tables endpoint and exports) -------------

/** Video columns every payload reads; `metadataJson` only where a full row is served. */
export const videoSummarySelect = {
  experimentId: true,
  videoId: true,
  source: true,
  sourceId: true,
  title: true,
  url: true,
  providerUrl: true,
  thumbnailUrl: true,
  description: true,
  channelTitle: true,
  publishedAt: true,
  durationSeconds: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  tags: true,
  enrichmentStatus: true,
  enrichedAt: true,
  enrichmentError: true,
  datasetName: true,
  position: true,
  playable: true,
  inDataset: true,
} satisfies Prisma.ResearchExperimentVideoSelect;
export type VideoSummaryRow = Prisma.ResearchExperimentVideoGetPayload<{ select: typeof videoSummarySelect }>;

/** A video without `metadataJson` (owner and shared summaries; participants get `participantVideoPayload`). */
export function videoSummaryPayload(video: VideoSummaryRow) {
  return {
    experimentId: video.experimentId,
    videoId: video.videoId,
    source: video.source,
    sourceId: video.sourceId,
    title: video.title,
    url: video.url,
    providerUrl: video.providerUrl,
    thumbnailUrl: video.thumbnailUrl,
    description: video.description,
    channelTitle: video.channelTitle,
    publishedAt: video.publishedAt,
    durationSeconds: video.durationSeconds,
    viewCount: video.viewCount,
    likeCount: video.likeCount,
    commentCount: video.commentCount,
    tags: video.tags,
    enrichmentStatus: video.enrichmentStatus,
    enrichedAt: video.enrichedAt,
    enrichmentError: video.enrichmentError,
    datasetName: video.datasetName,
    position: video.position,
    playable: video.playable,
    inDataset: video.inDataset,
  };
}

/** The full video row (tables endpoint, exports, enrichment answers). */
export function videoRowPayload(video: ResearchExperimentVideoRow) {
  const { enrichmentStatus, enrichedAt, enrichmentError, datasetName, position, playable, inDataset, ...head } = videoSummaryPayload(video);
  return {
    ...head,
    metadataJson: jsonText(video.metadataJson),
    enrichmentStatus,
    enrichedAt,
    enrichmentError,
    datasetName,
    position,
    playable,
    inDataset,
  };
}

export function userRowPayload(user: Prisma.ResearchExperimentUserGetPayload<{}> & { skippedVideoCount?: number }) {
  return {
    experimentId: user.experimentId,
    userId: user.participantId,
    // Recruitment-platform id supplied at join time (contract C12), owner-only.
    externalId: user.externalId,
    source: user.source,
    profile: user.profile,
    contactAgain: user.contactAgain,
    algorithmId: user.algorithmId,
    assignmentSource: user.assignmentSource,
    joinedAt: user.joinedAt,
    // When the participant agreed to the study's consent text and which text
    // (its SHA-256, the draft's `consentTextHash`); "" without consent.
    consentedAt: user.consentedAt?.toISOString() ?? '',
    consentTextHash: user.consentTextHash,
    // Distinct study videos the participant reported unavailable (REVIEW-1B B2).
    skippedVideoCount: user.skippedVideoCount ?? 0,
  };
}

export function interactionRowPayload(interaction: ResearchExperimentInteractionRow) {
  return {
    experimentId: interaction.experimentId,
    interactionId: interaction.interactionId,
    userId: interaction.participantId,
    videoId: interaction.videoId,
    eventType: interaction.eventType,
    rating: interaction.rating,
    liked: interaction.liked,
    watchTimeMs: interaction.watchTimeMs,
    algorithmId: interaction.algorithmId,
    rank: interaction.rank,
    recommendationSetId: interaction.recommendationSetId,
    recommendedVideoIds: interaction.recommendedVideoIds,
    recommendationLatencyMs: interaction.recommendationLatencyMs,
    textFeedback: interaction.textFeedback,
    createdAt: interaction.createdAt,
    source: interaction.source,
    metadata: interaction.metadata,
  };
}

export function algorithmRowPayload(algorithm: Prisma.ResearchExperimentAlgorithmGetPayload<{}>) {
  return {
    experimentId: algorithm.experimentId,
    algorithmId: algorithm.algorithmId,
    label: algorithm.label,
    source: algorithm.source,
    shared: algorithm.shared,
    trainBeforeStart: algorithm.trainBeforeStart,
    warmupInteractions: algorithm.warmupInteractions,
  };
}

export function feedbackQuestionPayload(question: Prisma.ResearchExperimentFeedbackQuestionGetPayload<{}>) {
  return {
    experimentId: question.experimentId,
    questionId: question.questionId,
    text: question.text,
    type: question.type,
    position: question.position,
  };
}

export function questionnaireResponsePayload(response: Prisma.ResearchExperimentQuestionnaireResponseGetPayload<{}>) {
  return {
    experimentId: response.experimentId,
    participantId: response.participantId,
    questionId: response.questionId,
    questionText: response.questionText,
    questionType: response.questionType,
    answerText: response.answerText,
    answerValue: response.answerValue,
    submissionId: response.submissionId,
    submittedAt: response.submittedAt.toISOString(),
  };
}

export function syntheticLlmCallPayload(call: Prisma.ResearchExperimentSyntheticLlmCallGetPayload<{}>) {
  return {
    experimentId: call.experimentId,
    callId: call.callId,
    participantId: call.participantId,
    personaId: call.personaId,
    personaName: call.personaName,
    personaRun: call.personaRun,
    callType: call.callType,
    phase: call.phase,
    sequence: call.sequence,
    attempt: call.attempt,
    videoId: call.videoId,
    recommendationSetId: call.recommendationSetId,
    model: call.model,
    systemPrompt: call.systemPrompt,
    userPrompt: call.userPrompt,
    rawAnswer: call.rawAnswer,
    parsedAnswer: jsonText(call.parsedAnswer),
    status: call.status,
    error: call.error,
    latencyMs: call.latencyMs,
    resultStatus: call.resultStatus,
    createdAt: call.createdAt.toISOString(),
  };
}

// ---- participant payloads ---------------------------------------------------

// Participant-facing and public payloads never carry the owner's account id.

/**
 * The study as a participant sees it — an explicit allow-list (a column added
 * to the schema never reaches participants by accident). Owner-only content
 * is carried as empty values so the draft keeps one shape: no owner id,
 * emails, personas, prompts, Python source, project files or raw imports
 * other than `videoIds` (the player still resolves external ids from it).
 * Researcher diagnostics (synthetic run state, counters) are left out; they
 * also change without a new syncVersion, and the cached, ETag-validated
 * participant payload must not depend on them.
 */
export function toParticipantDraft(row: ExperimentSummaryRow & Pick<ResearchExperimentRow, 'videoIds'>) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status,
    experimentPurpose: row.experimentPurpose,
    trainingVideoSelection: row.trainingVideoSelection,
    trainingVideoIds: row.trainingVideoIds,
    participantInstructions: row.participantInstructions,
    consentText: row.consentText,
    // Read-only: the SHA-256 of `consentText` a first join sends back as the participant's agreement.
    consentTextHash: consentTextHash(row.consentText),
    // The completion URL usually carries the recruitment platform's
    // completion code: participants only learn whether there is one. Their
    // own link comes with the progress, once the server counts the study as
    // completed (completion-url.ts `participantCompletionUrl`).
    completionUrl: '',
    hasCompletionUrl: row.completionUrl !== '',
    datasetMode: row.datasetMode,
    datasetName: row.datasetName,
    videoIds: row.videoIds,
    interactions: '',
    metadata: '',
    videoFormat: row.videoFormat,
    userIds: '',
    participantMode: row.participantMode,
    participantEmails: [],
    openRouterModel: '',
    syntheticPersonas: [],
    syntheticSystemPrompt: '',
    syntheticChoicePrompt: '',
    syntheticDecisionPrompt: '',
    syntheticQuestionnairePrompt: '',
    algorithms: jsonArray(row.algorithms),
    // Researcher source is executed only by the internal services; it never
    // reaches participant browsers, even when a method name is public.
    publishedAlgorithms: parsePublishedAlgorithmSnapshots(row.publishedAlgorithms).map((algorithm) => ({ ...algorithm, source: '' })),
    algorithmAssignmentMode: row.algorithmAssignmentMode,
    customAlgorithmName: row.customAlgorithmName,
    customAlgorithmCode: '',
    // Project files and the environment id are owner-only (contract P5); the
    // mode itself only tells the client how the arm is implemented.
    customAlgorithmMode: row.customAlgorithmMode,
    customProjectFiles: {},
    customProjectEnvironmentId: '',
    participantLanguage: row.participantLanguage,
    preFilterMethods: jsonArray(row.preFilterMethods),
    postFilterMethods: jsonArray(row.postFilterMethods),
    customPreFilterName: row.customPreFilterName,
    customPreFilterCode: '',
    customPostFilterName: row.customPostFilterName,
    customPostFilterCode: '',
    shareAlgorithm: row.shareAlgorithm,
    trainBeforeStart: row.trainBeforeStart,
    warmupInteractions: row.warmupInteractions,
    warmupVideoIds: row.warmupVideoIds,
    warmupMinWatchSeconds: row.warmupMinWatchSeconds,
    feedbackTypes: jsonArray(row.feedbackTypes),
    interactionDepth: row.interactionDepth,
    recommendationLimit: row.recommendationLimit,
    endFormEnabled: row.endFormEnabled,
    questions: jsonArray(row.questions).map((question) => inKeyOrder(question, QUESTION_KEY_ORDER)),
    shareData: false,
    shareDataOnPublish: false,
    syncVersion: row.syncVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * A video of the participant payload: the summary without the enrichment
 * diagnostics (`enrichmentStatus`, `enrichedAt`, `enrichmentError` are
 * researcher-facing; the error text can name API keys or quota problems).
 */
export function participantVideoPayload(video: VideoSummaryRow) {
  return {
    experimentId: video.experimentId,
    videoId: video.videoId,
    source: video.source,
    sourceId: video.sourceId,
    title: video.title,
    url: video.url,
    providerUrl: video.providerUrl,
    thumbnailUrl: video.thumbnailUrl,
    description: video.description,
    channelTitle: video.channelTitle,
    publishedAt: video.publishedAt,
    durationSeconds: video.durationSeconds,
    viewCount: video.viewCount,
    likeCount: video.likeCount,
    commentCount: video.commentCount,
    tags: video.tags,
    datasetName: video.datasetName,
    position: video.position,
    playable: video.playable,
  };
}

/** `database.experiment` of participant and shared payloads: no owner id and no study code where the code is not the caller's. */
export function publicDatabaseExperimentPayload(
  row: Parameters<typeof databaseExperimentPayload>[0],
  options: { includeCode: boolean },
) {
  const { researcherId: _researcherId, code, ...rest } = databaseExperimentPayload(row);
  return { ...rest, code: options.includeCode ? code : '' };
}

// ---- shared (public) datasets -----------------------------------------------

/**
 * The experiment of a shared dataset: an explicit allow-list. Algorithm
 * settings (quick-function source included, never project files) only when
 * the owner shares the algorithm. The study code is a participant credential
 * (enough to join an open study): it is never shared (`code: ''`).
 */
export function toSharedExperiment(row: ExperimentSummaryRow & Pick<ResearchExperimentRow, 'videoIds'>) {
  const algorithmShared = row.shareAlgorithm;
  const snapshots = parsePublishedAlgorithmSnapshots(row.publishedAlgorithms);
  return {
    id: row.id,
    code: '',
    name: row.name,
    status: row.status,
    experimentPurpose: row.experimentPurpose,
    trainingVideoSelection: row.trainingVideoSelection,
    trainingVideoIds: row.trainingVideoIds,
    participantInstructions: row.participantInstructions,
    consentText: row.consentText,
    // Read-only: the SHA-256 of `consentText` a first join sends back as the participant's agreement.
    consentTextHash: consentTextHash(row.consentText),
    // The study's own recruitment link (a completion code): never shared.
    completionUrl: '',
    datasetMode: row.datasetMode,
    datasetName: row.datasetName,
    videoIds: row.videoIds,
    interactions: '',
    metadata: '',
    videoFormat: row.videoFormat,
    userIds: '',
    participantMode: row.participantMode,
    participantEmails: [],
    openRouterModel: '',
    syntheticPersonas: [],
    syntheticSystemPrompt: '',
    syntheticChoicePrompt: '',
    syntheticDecisionPrompt: '',
    syntheticQuestionnairePrompt: '',
    syntheticRunStatus: row.syntheticRunStatus,
    syntheticRunCompleted: row.syntheticRunCompleted,
    syntheticRunTotal: row.syntheticRunTotal,
    syntheticRunError: '',
    algorithms: algorithmShared ? jsonArray(row.algorithms) : [],
    publishedAlgorithms: snapshots.map((snapshot) => ({ ...snapshot, source: algorithmShared ? snapshot.source : '' })),
    algorithmAssignmentMode: row.algorithmAssignmentMode,
    customAlgorithmName: algorithmShared ? row.customAlgorithmName : '',
    // In project mode the quick-function source is a leftover the researcher
    // believes is ignored; it is never published.
    customAlgorithmCode: algorithmShared && row.customAlgorithmMode !== 'project' ? row.customAlgorithmCode : '',
    customAlgorithmMode: row.customAlgorithmMode,
    // Sharing an algorithm shares the quick-function source, never the
    // sandbox project files or the environment id.
    customProjectFiles: {},
    customProjectEnvironmentId: '',
    participantLanguage: row.participantLanguage,
    preFilterMethods: algorithmShared ? jsonArray(row.preFilterMethods) : [],
    postFilterMethods: algorithmShared ? jsonArray(row.postFilterMethods) : [],
    customPreFilterName: algorithmShared ? row.customPreFilterName : '',
    customPreFilterCode: algorithmShared ? row.customPreFilterCode : '',
    customPostFilterName: algorithmShared ? row.customPostFilterName : '',
    customPostFilterCode: algorithmShared ? row.customPostFilterCode : '',
    shareAlgorithm: algorithmShared,
    trainBeforeStart: row.trainBeforeStart,
    warmupInteractions: row.warmupInteractions,
    warmupVideoIds: row.warmupVideoIds,
    warmupMinWatchSeconds: row.warmupMinWatchSeconds,
    feedbackTypes: jsonArray(row.feedbackTypes),
    interactionDepth: row.interactionDepth,
    recommendationLimit: row.recommendationLimit,
    endFormEnabled: row.endFormEnabled,
    questions: jsonArray(row.questions).map((question) => inKeyOrder(question, QUESTION_KEY_ORDER)),
    shareData: true,
    shareDataOnPublish: true,
    participantCount: row.participantCount,
    syncVersion: row.syncVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Stable pseudonyms for identifiers in shared datasets. Keyed (HMAC with a
 * key derived from DATA_KEY_SECRET) and per experiment incarnation, so the
 * same participant keeps its pseudonym on every page and export while the raw
 * id (often guessable: imported ids, recruitment ids) cannot be recovered by
 * hashing candidates. The incarnation (`dataEpoch`) is part of the key: a
 * researcher who recreates a deleted experiment id with guessed participant
 * ids and shares it gets different pseudonyms than the original dataset had.
 */
export function sharedPseudonymizer(experiment: { id: string; dataEpoch: string }) {
  const key = dataKey('research-shared-dataset-pseudonyms-v2');
  const cache = new Map<string, string>();
  return (kind: 'participant' | 'interaction' | 'slate' | 'submission', value: string): string => {
    if (!value.trim()) return '';
    const cacheKey = `${kind}\u0000${value}`;
    const known = cache.get(cacheKey);
    if (known) return known;
    const digest = createHmac('sha256', key)
      .update(`${experiment.id}\u0000${experiment.dataEpoch}\u0000${kind}\u0000${value}`)
      .digest('hex')
      .slice(0, 16);
    const pseudonym = `${kind}-${digest}`;
    if (cache.size < 100_000) cache.set(cacheKey, pseudonym);
    return pseudonym;
  };
}
export type SharedPseudonymizer = ReturnType<typeof sharedPseudonymizer>;

/** A shared video in the dataset summary (no `metadataJson`, no enrichment error text). */
export function sharedVideoSummary(video: VideoSummaryRow) {
  return {
    ...videoSummaryPayload(video),
    enrichmentError: '',
  };
}

/** A shared video table row: the owner row shape with provider metadata and errors blanked. */
export function sharedVideoRow(video: ResearchExperimentVideoRow) {
  return {
    ...videoRowPayload(video),
    metadataJson: '',
    enrichmentError: '',
  };
}

export function sharedUserRow(
  user: Prisma.ResearchExperimentUserGetPayload<{}> & { skippedVideoCount?: number },
  pseudonym: SharedPseudonymizer,
) {
  return {
    experimentId: user.experimentId,
    userId: pseudonym('participant', user.participantId),
    source: user.source,
    profile: '',
    contactAgain: false,
    algorithmId: user.algorithmId,
    assignmentSource: user.assignmentSource,
    joinedAt: '',
    // The consent time is blanked like the join time; which text was agreed to
    // (the shared experiment carries it) says nothing about the person.
    consentedAt: '',
    consentTextHash: user.consentTextHash,
    skippedVideoCount: user.skippedVideoCount ?? 0,
  };
}

export function sharedInteractionRow(interaction: ResearchExperimentInteractionRow, pseudonym: SharedPseudonymizer) {
  return {
    experimentId: interaction.experimentId,
    interactionId: pseudonym('interaction', interaction.interactionId),
    userId: pseudonym('participant', interaction.participantId),
    videoId: interaction.videoId,
    eventType: interaction.eventType,
    rating: interaction.rating,
    liked: interaction.liked,
    watchTimeMs: interaction.watchTimeMs,
    algorithmId: interaction.algorithmId,
    rank: interaction.rank,
    recommendationSetId: pseudonym('slate', interaction.recommendationSetId),
    recommendedVideoIds: interaction.recommendedVideoIds,
    recommendationLatencyMs: interaction.recommendationLatencyMs,
    textFeedback: '',
    createdAt: interaction.createdAt,
    source: interaction.source,
    metadata: '',
  };
}

export function sharedQuestionnaireRow(
  response: Prisma.ResearchExperimentQuestionnaireResponseGetPayload<{}>,
  pseudonym: SharedPseudonymizer,
) {
  return {
    experimentId: response.experimentId,
    participantId: pseudonym('participant', response.participantId),
    questionId: response.questionId,
    questionText: response.questionText,
    questionType: response.questionType,
    // Free-text answers may identify the participant; scale answers are kept.
    answerText: response.answerValue === null ? '' : response.answerText,
    answerValue: response.answerValue,
    submissionId: pseudonym('submission', response.submissionId),
    submittedAt: response.submittedAt.toISOString(),
  };
}
