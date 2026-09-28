import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { PythonExperimentInteraction } from './python-filter-client.js';
import { parseStoredProjectFiles } from './project-files.js';
import { parsePublishedAlgorithmSnapshots } from './published-algorithms.js';
import { MAX_RANKING_EVENTS_IN_PAYLOAD, toRankingEventPayload, type RankingEventRow } from './ranking-events.js';
import { parseJsonArray } from './shared.js';
import type { VideoRowSchema } from './schemas.js';

// Row -> payload transformations. Owner payloads keep everything; participant
// and public payloads are explicit reductions of the owner shape.

export function normalizeRecommendedVideoIds(value: string): string {
  return value
    .split('|')
    .map((videoId) => videoId.trim().replace(/^youtube:/i, ''))
    .filter(Boolean)
    .join('|');
}

// Explicit primary-key order for every table: PostgreSQL returns rows without
// ORDER BY in no particular order (it changes as rows are updated), and the
// payload feeds researcher exports. Each order is served by the primary key
// index; toDatabase() re-sorts some tables by position/time on top of it.
export const includeDatabase = {
  videos: { orderBy: { videoId: 'asc' } },
  users: { orderBy: { participantId: 'asc' } },
  interactions: { orderBy: { interactionId: 'asc' } },
  algorithmRows: { orderBy: { algorithmId: 'asc' } },
  feedbackQuestions: { orderBy: { questionId: 'asc' } },
  questionnaireResponses: { orderBy: [{ participantId: 'asc' }, { questionId: 'asc' }] },
  syntheticLlmCalls: { orderBy: { callId: 'asc' } },
} satisfies Prisma.ResearchExperimentInclude;

// Owner payloads additionally carry the ranking audit (newest first, bounded;
// the id breaks createdAt ties so the bounded window is deterministic).
export const includeOwnerDatabase = {
  ...includeDatabase,
  rankingEvents: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: MAX_RANKING_EVENTS_IN_PAYLOAD },
} satisfies Prisma.ResearchExperimentInclude;

export type ResearchExperimentRow = Prisma.ResearchExperimentGetPayload<{}>;
export type ResearchExperimentWithDatabase = Prisma.ResearchExperimentGetPayload<{ include: typeof includeDatabase }>;
export type ResearchExperimentVideoRow = Prisma.ResearchExperimentVideoGetPayload<{}>;
export type ResearchExperimentInteractionRow = Prisma.ResearchExperimentInteractionGetPayload<{}>;
export type VideoRowInput = z.infer<typeof VideoRowSchema>;

export function toPythonExperimentInteraction(
  interaction: ResearchExperimentInteractionRow,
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

export function hasEnrichment(video: VideoRowInput): boolean {
  return Boolean(
    video.enrichedAt ||
    video.enrichmentStatus === 'complete' ||
    video.enrichmentStatus === 'partial' ||
    video.viewCount ||
    video.channelTitle ||
    video.publishedAt ||
    video.durationSeconds > 0,
  );
}

export function preserveExistingEnrichment(video: VideoRowInput, existing: ResearchExperimentVideoRow | undefined): VideoRowInput {
  if (!existing || hasEnrichment(video)) return video;
  if (!hasEnrichment(existing as unknown as VideoRowInput)) return video;

  return {
    ...video,
    title: existing.title || video.title,
    providerUrl: existing.providerUrl || video.providerUrl,
    thumbnailUrl: existing.thumbnailUrl || video.thumbnailUrl,
    description: existing.description,
    channelTitle: existing.channelTitle,
    publishedAt: existing.publishedAt,
    durationSeconds: existing.durationSeconds,
    viewCount: existing.viewCount,
    likeCount: existing.likeCount,
    commentCount: existing.commentCount,
    tags: existing.tags,
    metadataJson: existing.metadataJson,
    enrichmentStatus: existing.enrichmentStatus,
    enrichedAt: existing.enrichedAt,
    enrichmentError: existing.enrichmentError,
    playable: existing.playable,
  };
}

export function toDraft(row: ResearchExperimentRow) {
  const stored = (field: string) => ({ experimentId: row.id, field });
  return {
    id: row.id,
    researcherId: row.ownerId,
    code: row.code,
    name: row.name,
    status: row.status,
    experimentPurpose: row.experimentPurpose === 'training' ? 'training' : 'recommender',
    trainingVideoSelection: row.trainingVideoSelection === 'predefined' ? 'predefined' : 'random',
    trainingVideoIds: row.trainingVideoIds,
    participantInstructions: row.participantInstructions,
    datasetMode: row.datasetMode,
    datasetName: row.datasetName,
    videoIds: row.videoIds,
    interactions: row.importedInteractions,
    metadata: row.metadata,
    videoFormat: row.videoFormat,
    userIds: row.userIds,
    participantMode: row.participantMode === 'emailInvites' || row.participantMode === 'synthetic'
      ? row.participantMode
      : 'openCode',
    participantEmails: parseJsonArray(row.participantEmails, stored('participantEmails')),
    syntheticUsers: row.syntheticUsers,
    openRouterModel: row.openRouterModel,
    syntheticPersonas: parseJsonArray(row.syntheticPersonas, stored('syntheticPersonas')),
    syntheticSystemPrompt: row.syntheticSystemPrompt,
    syntheticChoicePrompt: row.syntheticChoicePrompt,
    syntheticDecisionPrompt: row.syntheticDecisionPrompt,
    syntheticQuestionnairePrompt: row.syntheticQuestionnairePrompt,
    syntheticPromptVersion: row.syntheticPromptVersion,
    syntheticRunStatus: row.syntheticRunStatus,
    syntheticRunCompleted: row.syntheticRunCompleted,
    syntheticRunTotal: row.syntheticRunTotal,
    syntheticRunError: row.syntheticRunError,
    algorithms: parseJsonArray(row.algorithms, stored('algorithms')),
    publishedAlgorithms: parsePublishedAlgorithmSnapshots(row.publishedAlgorithms),
    algorithmAssignmentMode: row.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin',
    customAlgorithmName: row.customAlgorithmName,
    customAlgorithmCode: row.customAlgorithmCode,
    customAlgorithmMode: row.customAlgorithmMode === 'project' ? 'project' : 'function',
    customProjectFiles: parseStoredProjectFiles(row.customProjectFiles),
    customProjectEnvironmentId: row.customProjectEnvironmentId,
    preFilterMethods: parseJsonArray(row.preFilterMethods, stored('preFilterMethods')),
    postFilterMethods: parseJsonArray(row.postFilterMethods, stored('postFilterMethods')),
    customPreFilterName: row.customPreFilterName,
    customPreFilterCode: row.customPreFilterCode,
    customPostFilterName: row.customPostFilterName,
    customPostFilterCode: row.customPostFilterCode,
    shareAlgorithm: row.shareAlgorithm,
    trainBeforeStart: row.trainBeforeStart,
    warmupInteractions: row.warmupInteractions,
    warmupVideoIds: row.warmupVideoIds,
    warmupMinWatchSeconds: row.warmupMinWatchSeconds,
    feedbackTypes: parseJsonArray(row.feedbackTypes, stored('feedbackTypes')),
    interactionDepth: row.interactionDepth,
    recommendationLimit: row.recommendationLimit,
    endFormEnabled: row.endFormEnabled,
    questions: parseJsonArray(row.questions, stored('questions')),
    shareData: row.shareData,
    participantCount: row.participantCount,
    syncVersion: row.syncVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toDatabase(row: ResearchExperimentWithDatabase & { rankingEvents?: RankingEventRow[] }) {
  return {
    experiment: {
      id: row.id,
      code: row.code,
      name: row.name,
      researcherId: row.ownerId,
      status: row.status,
      datasetMode: row.datasetMode,
      videoFormat: row.videoFormat,
      preFilterMethods: parseJsonArray(row.preFilterMethods, { experimentId: row.id, field: 'preFilterMethods' }),
      postFilterMethods: parseJsonArray(row.postFilterMethods, { experimentId: row.id, field: 'postFilterMethods' }),
      customPreFilterName: row.customPreFilterName,
      customPostFilterName: row.customPostFilterName,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    },
    videos: row.videos
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((video) => ({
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
        metadataJson: video.metadataJson,
        enrichmentStatus: video.enrichmentStatus,
        enrichedAt: video.enrichedAt,
        enrichmentError: video.enrichmentError,
        datasetName: video.datasetName,
        position: video.position,
        playable: video.playable,
      })),
    users: row.users.map((user) => ({
      experimentId: user.experimentId,
      userId: user.participantId,
      source: user.source,
      profile: user.profile,
      contactAgain: user.contactAgain,
      algorithmId: user.algorithmId,
      assignmentSource: user.assignmentSource,
      joinedAt: user.joinedAt,
    })),
    interactions: row.interactions.map((interaction) => ({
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
      recommendedVideoIds: normalizeRecommendedVideoIds(interaction.recommendedVideoIds),
      recommendationLatencyMs: interaction.recommendationLatencyMs,
      textFeedback: interaction.textFeedback,
      createdAt: interaction.createdAt,
      source: interaction.source,
      metadata: interaction.metadata,
    })),
    algorithms: row.algorithmRows.map((algorithm) => ({
      experimentId: algorithm.experimentId,
      algorithmId: algorithm.algorithmId,
      label: algorithm.label,
      source: algorithm.source,
      shared: algorithm.shared,
      trainBeforeStart: algorithm.trainBeforeStart,
      warmupInteractions: algorithm.warmupInteractions,
    })),
    feedbackQuestions: row.feedbackQuestions
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((question) => ({
        experimentId: question.experimentId,
        questionId: question.questionId,
        text: question.text,
        type: question.type,
        position: question.position,
      })),
    questionnaireResponses: row.questionnaireResponses
      .slice()
      .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime())
      .map((response) => ({
        experimentId: response.experimentId,
        participantId: response.participantId,
        questionId: response.questionId,
        questionText: response.questionText,
        questionType: response.questionType,
        answerText: response.answerText,
        answerValue: response.answerValue,
        submissionId: response.submissionId,
        submittedAt: response.submittedAt.toISOString(),
      })),
    syntheticLlmCalls: row.syntheticLlmCalls
      .slice()
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((call) => ({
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
        parsedAnswer: call.parsedAnswer,
        status: call.status,
        error: call.error,
        latencyMs: call.latencyMs,
        resultStatus: call.resultStatus,
        createdAt: call.createdAt.toISOString(),
      })),
    rankingEvents: (row.rankingEvents ?? [])
      .slice()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(toRankingEventPayload),
  };
}

// Participant-facing and public payloads never carry the owner's account id.
export function withoutResearcherId<T extends { researcherId: string }>(value: T): Omit<T, 'researcherId'> {
  const { researcherId: _researcherId, ...rest } = value;
  return rest;
}

export function toParticipantDraft(row: ResearchExperimentWithDatabase) {
  const draft = withoutResearcherId(toDraft(row));
  return {
    ...draft,
    interactions: '',
    metadata: '',
    userIds: '',
    participantEmails: [],
    syntheticUsers: false,
    openRouterModel: '',
    syntheticPersonas: [],
    syntheticSystemPrompt: '',
    syntheticChoicePrompt: '',
    syntheticDecisionPrompt: '',
    syntheticQuestionnairePrompt: '',
    syntheticPromptVersion: 1,
    syntheticRunError: '',
    customAlgorithmCode: '',
    // Project files and the environment id are owner-only (contract P5); the
    // mode itself only tells the client how the arm is implemented.
    customProjectFiles: {},
    customProjectEnvironmentId: '',
    publishedAlgorithms: draft.publishedAlgorithms.map((algorithm) => ({
      ...algorithm,
      source: '',
    })),
    // Researcher source is executed only by the internal Python service. It is
    // never sent to participant browsers, even when the method name is public.
    customPreFilterCode: '',
    customPostFilterCode: '',
    shareData: false,
  };
}

export function toParticipantDatabase(row: ResearchExperimentWithDatabase) {
  // The ranking audit is owner-only and never part of participant payloads.
  const { rankingEvents: _rankingEvents, ...database } = toDatabase(row);
  return {
    ...database,
    experiment: withoutResearcherId(database.experiment),
    users: [],
    interactions: [],
    questionnaireResponses: [],
    syntheticLlmCalls: [],
  };
}

// Shared datasets deliberately expose the anonymized result tables, not the
// owner's editable experiment object. Keep this as an explicit allowlist-like
// transformation so newly added secrets do not become public by accident.
export function toPublicSharedExperiment(row: ResearchExperimentWithDatabase) {
  const participant = toParticipantDraft(row);
  if (!row.shareAlgorithm) {
    return {
      ...participant,
      algorithms: [],
      publishedAlgorithms: participant.publishedAlgorithms.map((algorithm) => ({
        ...algorithm,
        source: '',
      })),
      customAlgorithmName: '',
      customAlgorithmCode: '',
      preFilterMethods: [],
      postFilterMethods: [],
      customPreFilterName: '',
      customPreFilterCode: '',
      customPostFilterName: '',
      customPostFilterCode: '',
      shareAlgorithm: false,
      shareData: true,
    };
  }
  const owner = toDraft(row);
  return {
    ...participant,
    algorithms: owner.algorithms,
    publishedAlgorithms: owner.publishedAlgorithms,
    customAlgorithmName: owner.customAlgorithmName,
    // In project mode the quick-function source is a leftover the researcher
    // believes is ignored; it is never published.
    customAlgorithmCode: owner.customAlgorithmMode === 'project' ? '' : owner.customAlgorithmCode,
    preFilterMethods: owner.preFilterMethods,
    postFilterMethods: owner.postFilterMethods,
    customPreFilterName: owner.customPreFilterName,
    customPreFilterCode: owner.customPreFilterCode,
    customPostFilterName: owner.customPostFilterName,
    customPostFilterCode: owner.customPostFilterCode,
    // Sharing an algorithm shares the quick-function source, never the
    // sandbox project files or the environment id.
    customProjectFiles: {},
    customProjectEnvironmentId: '',
    shareAlgorithm: true,
    shareData: true,
  };
}

export function anonymizeDatabase(input: ReturnType<typeof toDatabase>) {
  const { rankingEvents: _rankingEvents, ...database } = input;
  const ids = new Map<string, string>();
  let index = 1;
  const anonymizedId = (value: string): string => {
    if (!value.trim()) return '';
    const existing = ids.get(value);
    if (existing) return existing;
    const next = `participant-${String(index).padStart(3, '0')}`;
    index += 1;
    ids.set(value, next);
    return next;
  };

  return {
    ...database,
    experiment: withoutResearcherId(database.experiment),
    users: database.users.map((user) => ({
      ...user,
      userId: anonymizedId(user.userId),
      profile: '',
      contactAgain: false,
      joinedAt: '',
    })),
    videos: database.videos.map((video) => ({
      ...video,
      metadataJson: '',
      enrichmentError: '',
    })),
    interactions: database.interactions.map((interaction) => ({
      ...interaction,
      userId: anonymizedId(interaction.userId),
      textFeedback: '',
      metadata: '',
    })),
    questionnaireResponses: database.questionnaireResponses.map((response) => ({
      ...response,
      participantId: anonymizedId(response.participantId),
      answerText: response.answerValue === null ? '' : response.answerText,
    })),
    // Full prompts may contain researcher instructions and persona details, so
    // the audit trail remains owner-only even when the result dataset is shared.
    syntheticLlmCalls: [],
  };
}
