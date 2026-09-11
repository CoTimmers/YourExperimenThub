import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config, isTest } from '../../config.js';
import { requireParticipantOrOwner, requireResearcher } from '../../lib/authz.js';
import { isUniqueConstraintError, prisma } from '../../lib/prisma.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { enrichResearchExperimentVideos } from './enrichment.js';
import { createAndSendInvitations, invitationTokenHash } from './invitations.js';
import { runSyntheticParticipants } from './synthetic-runner.js';
import { validatePromptTemplate, type SyntheticPromptKind } from './synthetic-prompts.js';
import {
  MAX_EXPERIMENT_RANK_CANDIDATES,
  MAX_EXPERIMENT_RANK_INTERACTIONS,
  MAX_PYTHON_FILTER_CODE_LENGTH,
  PythonFilterValidationRequestSchema,
  PythonRecommenderClientError,
  rankExperimentWithPython,
  validatePythonFilter,
  type PythonExperimentCandidate,
  type PythonExperimentInteraction,
  type PythonFilterValidationResponse,
} from './python-filter-client.js';
import {
  fallbackExperimentRanking,
  intersectExperimentCandidateIds,
  sanitizePythonRanking,
} from './experiment-ranking.js';
import {
  PublishedAlgorithmSnapshotSchema,
  parsePublishedAlgorithmSnapshots,
  publishedAlgorithmArmId,
  resolvePublishedAlgorithmSnapshots,
  type PublishedAlgorithmSnapshot,
} from './published-algorithms.js';

const MAX_ROWS = 25_000;
export const BUILT_IN_EXPERIMENT_ALGORITHM_IDS = [
  'popularity',
  'recency',
  'content-tags',
  'item-knn',
  'epsilon-greedy',
  'python-http',
] as const;
const BUILT_IN_EXPERIMENT_ALGORITHM_ID_SET = new Set<string>(BUILT_IN_EXPERIMENT_ALGORITHM_IDS);
const pythonValidationLimit = isTest
  ? {}
  : { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
const participantRankingLimit = isTest
  ? {}
  : { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
const invitationSendLimit = isTest
  ? {}
  : { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } };
const syntheticStartLimit = isTest
  ? {}
  : { config: { rateLimit: { max: 3, timeWindow: '1 hour' } } };

function normalizeRecommendedVideoIds(value: string): string {
  return value
    .split('|')
    .map((videoId) => videoId.trim().replace(/^youtube:/i, ''))
    .filter(Boolean)
    .join('|');
}

const IdParam = z.object({ id: z.string().min(1).max(120) });
const CanonicalCodeSchema = z.string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9_-]+$/, 'Study codes may only contain letters, numbers, underscores, and hyphens')
  .transform((value) => value.toUpperCase());
const CodeParam = z.object({ code: CanonicalCodeSchema });
const InvitationTokenParam = z.object({ token: z.string().min(20).max(200) });

const ParticipantExperimentRankSchema = z.object({
  participantId: z.string().trim().min(1).max(500),
  algorithmId: z.string().trim().min(1).max(160),
  candidateIds: z.array(z.string().trim().min(1).max(500))
    .min(1)
    .max(MAX_EXPERIMENT_RANK_CANDIDATES),
  sourceVideoId: z.string().trim().min(1).max(500).optional(),
  limit: z.number().int().min(1).max(MAX_EXPERIMENT_RANK_CANDIDATES),
}).strict();

export const ExperimentDraftSchema = z.object({
  id: z.string().min(1).max(120),
  researcherId: z.string().optional(),
  code: CanonicalCodeSchema,
  name: z.string().min(1).max(200),
  status: z.enum(['draft', 'published', 'archived']),
  experimentPurpose: z.enum(['recommender', 'training']).default('recommender'),
  trainingVideoSelection: z.enum(['random', 'predefined']).default('random'),
  trainingVideoIds: z.string().max(100_000).default(''),
  participantInstructions: z.string().max(10_000).default(''),
  datasetMode: z.string().min(1).max(40),
  datasetName: z.string().max(300).default(''),
  videoIds: z.string().default(''),
  interactions: z.string().default(''),
  metadata: z.string().default(''),
  videoFormat: z.string().min(1).max(40),
  userIds: z.string().default(''),
  participantMode: z.enum(['openCode', 'emailInvites', 'synthetic']).default('openCode'),
  participantEmails: z.array(z.string().trim().toLowerCase().email().max(254)).max(250).default([]),
  syntheticUsers: z.boolean().default(false),
  openRouterModel: z.string().max(200).default(''),
  syntheticPersonas: z.array(z.object({
    id: z.string().min(1).max(120),
    name: z.string().min(1).max(160),
    description: z.string().min(1).max(5_000),
    runCount: z.number().int().min(1).max(100),
  })).max(50).default([]),
  syntheticSystemPrompt: z.string().max(20_000).default(''),
  syntheticChoicePrompt: z.string().max(20_000).default(''),
  syntheticDecisionPrompt: z.string().max(20_000).default(''),
  syntheticQuestionnairePrompt: z.string().max(20_000).default(''),
  syntheticPromptVersion: z.number().int().min(1).max(100).default(1),
  syntheticRunStatus: z.enum(['idle', 'queued', 'running', 'completed', 'failed']).default('idle'),
  syntheticRunCompleted: z.number().int().min(0).max(1_000_000).default(0),
  syntheticRunTotal: z.number().int().min(0).max(1_000_000).default(0),
  syntheticRunError: z.string().max(5_000).default(''),
  algorithms: z.array(z.string().max(160)).default([]),
  publishedAlgorithms: z.array(PublishedAlgorithmSnapshotSchema).max(20).default([]),
  algorithmAssignmentMode: z.enum(['roundRobin', 'manual']).default('roundRobin'),
  customAlgorithmName: z.string().max(160).default(''),
  customAlgorithmCode: z.string().max(MAX_PYTHON_FILTER_CODE_LENGTH).default(''),
  preFilterMethods: z.array(z.enum([
    'exclude-seen',
    'exclude-disliked',
    'recent-content',
    'minimum-engagement',
    'preferred-tags',
  ])).max(5).default([]),
  postFilterMethods: z.array(z.enum([
    'mmr-diversity',
    'novelty',
    'serendipity',
    'provider-fairness',
    'freshness',
  ])).max(5).default([]),
  customPreFilterName: z.string().max(160).default(''),
  customPreFilterCode: z.string().max(MAX_PYTHON_FILTER_CODE_LENGTH).default(''),
  customPostFilterName: z.string().max(160).default(''),
  customPostFilterCode: z.string().max(MAX_PYTHON_FILTER_CODE_LENGTH).default(''),
  shareAlgorithm: z.boolean().default(false),
  trainBeforeStart: z.boolean().default(false),
  warmupInteractions: z.number().int().min(0).max(1_000_000).default(0),
  warmupVideoIds: z.string().max(100_000).default(''),
  warmupMinWatchSeconds: z.number().int().min(1).max(3600).default(5),
  feedbackTypes: z.array(z.enum(['text', 'likeDislike', 'rating', 'implicit', 'clicks'])).default([]),
  interactionDepth: z.number().int().min(0).max(1_000_000).default(20),
  recommendationLimit: z.number().int().min(1).max(500).default(20),
  endFormEnabled: z.boolean().default(false),
  questions: z.array(z.object({
    id: z.string().min(1).max(120),
    text: z.string().max(2000),
    type: z.enum(['text', 'agreement', 'likert']),
  })).default([]),
  shareData: z.boolean().default(false),
  participantCount: z.number().int().min(0).max(1_000_000).default(0),
  syncVersion: z.number().int().min(0).max(1_000_000_000).default(0),
  createdAt: z.string().min(1).max(80),
  updatedAt: z.string().min(1).max(80),
}).superRefine((experiment, ctx) => {
  if (experiment.experimentPurpose === 'recommender') {
    const normalizedAlgorithmIds = experiment.algorithms.map((algorithmId) => algorithmId.trim().toLowerCase());
    if (new Set(normalizedAlgorithmIds).size !== normalizedAlgorithmIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['algorithms'],
        message: 'Configured built-in algorithm IDs must be unique.',
      });
    }
    experiment.algorithms.forEach((algorithmId, index) => {
      if (!BUILT_IN_EXPERIMENT_ALGORITHM_ID_SET.has(algorithmId.trim().toLowerCase())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['algorithms', index],
          message: 'Unknown built-in algorithm ID. Use the researcher-defined algorithm fields for custom Python.',
        });
      }
    });
    const configuredArmIds = [
      ...normalizedAlgorithmIds,
      ...experiment.publishedAlgorithms.map((algorithm) => publishedAlgorithmArmId(algorithm.publicationId).toLowerCase()),
      ...(experiment.customAlgorithmName.trim() ? [experiment.customAlgorithmName.trim().toLowerCase()] : []),
    ];
    if (new Set(configuredArmIds).size !== configuredArmIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['publishedAlgorithms'],
        message: 'Every configured recommendation arm must have a unique ID.',
      });
    }
    if (configuredArmIds.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['algorithms'],
        message: 'Configure at least one recommendation algorithm.',
      });
    }
  }
  const customAlgorithmName = experiment.customAlgorithmName.trim();
  const customAlgorithmCode = experiment.customAlgorithmCode.trim();
  if (Boolean(customAlgorithmName) !== Boolean(customAlgorithmCode)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [customAlgorithmName ? 'customAlgorithmCode' : 'customAlgorithmName'],
      message: 'A researcher-defined algorithm requires both a method name and implementation.',
    });
  }
  if (customAlgorithmName && BUILT_IN_EXPERIMENT_ALGORITHM_ID_SET.has(customAlgorithmName.toLowerCase())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['customAlgorithmName'],
      message: 'A researcher-defined algorithm name cannot match a built-in algorithm ID.',
    });
  }

  const customFilters = [
    ['customPreFilterName', experiment.customPreFilterName, 'customPreFilterCode', experiment.customPreFilterCode],
    ['customPostFilterName', experiment.customPostFilterName, 'customPostFilterCode', experiment.customPostFilterCode],
  ] as const;
  for (const [namePath, name, codePath, code] of customFilters) {
    if (Boolean(name.trim()) === Boolean(code.trim())) continue;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [name.trim() ? codePath : namePath],
      message: 'A researcher-defined filter requires both a method name and implementation.',
    });
  }
  if (experiment.participantMode !== 'synthetic' || experiment.syntheticPromptVersion < 2) return;
  const prompts: Array<[SyntheticPromptKind, string, boolean]> = [
    ['system', experiment.syntheticSystemPrompt, true],
    ['choice', experiment.syntheticChoicePrompt, experiment.experimentPurpose === 'recommender'],
    ['feedback', experiment.syntheticDecisionPrompt, true],
    ['questionnaire', experiment.syntheticQuestionnairePrompt, experiment.endFormEnabled && experiment.questions.length > 0],
  ];
  const pathByKind: Record<SyntheticPromptKind, string> = {
    system: 'syntheticSystemPrompt',
    choice: 'syntheticChoicePrompt',
    feedback: 'syntheticDecisionPrompt',
    questionnaire: 'syntheticQuestionnairePrompt',
  };
  for (const [kind, template, required] of prompts) {
    if (!required) continue;
    for (const message of validatePromptTemplate(kind, template)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [pathByKind[kind]], message });
    }
  }
});

const DatabaseExperimentSchema = z.object({
  id: z.string().min(1).max(120),
  code: z.string().min(1).max(80),
  name: z.string().min(1).max(200),
  researcherId: z.string().default(''),
  status: z.string().min(1).max(40),
  datasetMode: z.string().min(1).max(40),
  videoFormat: z.string().min(1).max(40),
  preFilterMethods: z.array(z.string().max(160)).max(5).default([]),
  postFilterMethods: z.array(z.string().max(160)).max(5).default([]),
  customPreFilterName: z.string().max(160).default(''),
  customPostFilterName: z.string().max(160).default(''),
  createdAt: z.string().min(1).max(80),
  updatedAt: z.string().min(1).max(80),
});

const VideoRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  videoId: z.string().min(1).max(500),
  source: z.string().min(1).max(80),
  sourceId: z.string().max(1000),
  title: z.string().max(1000),
  url: z.string().max(2000),
  providerUrl: z.string().max(2000).default(''),
  thumbnailUrl: z.string().max(2000),
  description: z.string().max(10000).default(''),
  channelTitle: z.string().max(1000).default(''),
  publishedAt: z.string().max(80).default(''),
  durationSeconds: z.number().int().min(0).max(1_000_000_000).default(0),
  viewCount: z.string().max(40).default(''),
  likeCount: z.string().max(40).default(''),
  commentCount: z.string().max(40).default(''),
  tags: z.string().max(10000).default(''),
  metadataJson: z.string().max(20000).default(''),
  enrichmentStatus: z.string().max(80).default('pending'),
  enrichedAt: z.string().max(80).default(''),
  enrichmentError: z.string().max(2000).default(''),
  datasetName: z.string().max(300),
  position: z.number().int().min(0).max(1_000_000),
  playable: z.boolean(),
});

const UserRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  userId: z.string().min(1).max(500),
  source: z.string().min(1).max(80),
  profile: z.string().max(5000),
  contactAgain: z.boolean(),
  algorithmId: z.string().max(160),
  assignmentSource: z.string().max(80),
  joinedAt: z.string().max(80),
});

const InteractionRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  interactionId: z.string().min(1).max(200),
  userId: z.string().max(500),
  videoId: z.string().max(500),
  eventType: z.string().max(120),
  rating: z.string().max(120),
  liked: z.string().max(120),
  watchTimeMs: z.string().max(120),
  algorithmId: z.string().max(160),
  rank: z.string().max(120),
  recommendationSetId: z.string().max(240),
  recommendedVideoIds: z.string().max(10000),
  recommendationLatencyMs: z.string().max(120),
  textFeedback: z.string().max(10000),
  createdAt: z.string().max(80),
  source: z.string().max(80),
  metadata: z.string().max(20000),
});

const AlgorithmRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  algorithmId: z.string().min(1).max(160),
  label: z.string().max(300),
  source: z.string().max(80),
  shared: z.boolean(),
  trainBeforeStart: z.boolean(),
  warmupInteractions: z.number().int().min(0).max(1_000_000),
});

const FeedbackQuestionRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  questionId: z.string().min(1).max(120),
  text: z.string().max(2000),
  type: z.string().max(80),
  position: z.number().int().min(0).max(10_000),
});

const QuestionnaireResponseRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  participantId: z.string().min(1).max(500),
  questionId: z.string().min(1).max(120),
  questionText: z.string().max(2000),
  questionType: z.string().max(80),
  answerText: z.string().max(10_000),
  answerValue: z.number().int().min(1).max(5).nullable(),
  submissionId: z.string().min(1).max(120),
  submittedAt: z.string().min(1).max(80),
});

const SyntheticLlmCallRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  callId: z.string().min(1).max(200),
  participantId: z.string().min(1).max(500),
  personaId: z.string().min(1).max(500),
  personaName: z.string().max(1000),
  personaRun: z.number().int().min(1).max(100),
  callType: z.enum(['video_feedback', 'recommendation_choice', 'questionnaire']),
  phase: z.enum(['training', 'warmup', 'recommendation', 'questionnaire']),
  sequence: z.number().int().min(1).max(1_000_000),
  attempt: z.number().int().min(1).max(10).default(1),
  videoId: z.string().max(500),
  recommendationSetId: z.string().max(240),
  model: z.string().max(500),
  systemPrompt: z.string().max(200_000),
  userPrompt: z.string().max(200_000),
  rawAnswer: z.string().max(200_000),
  parsedAnswer: z.string().max(200_000),
  status: z.enum(['running', 'completed', 'repaired', 'invalid', 'failed']),
  error: z.string().max(5_000),
  latencyMs: z.number().int().min(0).max(3_600_000),
  createdAt: z.string().min(1).max(80),
});

const DatabaseSchema = z.object({
  experiment: DatabaseExperimentSchema,
  videos: z.array(VideoRowSchema).max(MAX_ROWS),
  users: z.array(UserRowSchema).max(MAX_ROWS),
  interactions: z.array(InteractionRowSchema).max(MAX_ROWS),
  algorithms: z.array(AlgorithmRowSchema).max(200),
  feedbackQuestions: z.array(FeedbackQuestionRowSchema).max(1000),
  questionnaireResponses: z.array(QuestionnaireResponseRowSchema).max(MAX_ROWS).default([]),
  syntheticLlmCalls: z.array(SyntheticLlmCallRowSchema).max(MAX_ROWS).default([]),
});

const SyncSchema = z.object({
  experiment: ExperimentDraftSchema,
  database: DatabaseSchema,
});

type ExperimentDraftInput = z.infer<typeof ExperimentDraftSchema>;

function pythonServiceUnavailable(error: unknown, action: string): AppError {
  const reason = error instanceof PythonRecommenderClientError ? error.message : 'The Python service failed';
  return new AppError(
    503,
    'PYTHON_RECOMMENDER_UNAVAILABLE',
    `${action} could not be completed because the Python recommender service is unavailable. ${reason}`,
  );
}

async function validateExperimentPythonComponents(experiment: ExperimentDraftInput): Promise<void> {
  const components = [
    ['pre', 'customPreFilterCode', experiment.customPreFilterCode],
    ['post', 'customPostFilterCode', experiment.customPostFilterCode],
    ['algorithm', 'customAlgorithmCode', experiment.customAlgorithmCode],
  ] as const;
  const configured = components.filter(([, , source]) => source.trim());
  if (configured.length === 0) return;

  let responses: PythonFilterValidationResponse[];
  try {
    responses = await Promise.all(configured.map(([stage, , source]) =>
      validatePythonFilter({ stage, source, samples: [] }),
    ));
  } catch (error) {
    throw pythonServiceUnavailable(error, 'The experiment save');
  }

  for (let index = 0; index < configured.length; index += 1) {
    const [, field] = configured[index]!;
    const result = responses[index]!;
    if (!result.valid) throw badRequest(`${field}: ${result.error ?? 'Invalid Python implementation'}`);
  }
}

const ParticipantInteractionSchema = z.object({
  user: UserRowSchema,
  interaction: InteractionRowSchema.extend({
    eventType: z.enum([
      'impression',
      'video_unavailable',
      'watch_time',
      'like_dislike',
      'rating',
      'click',
      'text_feedback',
    ]),
  }),
}).strict();

const ParticipantAssignmentSchema = z.object({
  participantId: z.string().trim().min(1).max(500),
  profile: z.string().max(5_000).default(''),
  contactAgain: z.boolean().default(false),
}).strict();

const QuestionnaireSubmissionSchema = z.object({
  user: UserRowSchema,
  responses: z.array(z.object({
    questionId: z.string().min(1).max(120),
    answerText: z.string().max(10_000).default(''),
    answerValue: z.number().int().min(1).max(5).nullable().optional(),
  })).min(1).max(1000),
});

const PatchExperimentSchema = z.object({
  status: z.enum(['draft', 'published', 'archived']).optional(),
  shareData: z.boolean().optional(),
  shareAlgorithm: z.boolean().optional(),
  // Accepted for compatibility but ignored: this is a server-derived count.
  participantCount: z.number().int().min(0).max(1_000_000).optional(),
  // Accepted for compatibility; server time and syncVersion are authoritative.
  updatedAt: z.string().min(1).max(80).optional(),
}).strict();

const EnrichVideosSchema = z.object({
  force: z.boolean().default(true),
  limit: z.number().int().min(1).max(500).default(250),
  youtubeApiKey: z.string().trim().max(300).default(''),
});

const SendInvitationsSchema = z.object({
  // Kept optional for backwards-compatible clients; the server intentionally
  // ignores it and always uses the configured trusted public origin.
  appBaseUrl: z.string().url().max(2_000).optional(),
}).strict();

const StartSyntheticRunSchema = z.object({
  openRouterApiKey: z.string().trim().max(500).default(''),
  replaceExistingResults: z.boolean().default(false),
}).strict();

const MAX_SYNTHETIC_ESTIMATED_LLM_CALLS = 10_000;
const MAX_SYNTHETIC_INTERACTIONS_PER_PARTICIPANT = 100;

function configuredLineCount(value: string): number {
  return new Set(value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)).size;
}

function estimateSyntheticLlmCalls(experiment: {
  experimentPurpose: string;
  syntheticPersonas: string;
  interactionDepth: number;
  warmupVideoIds: string;
  endFormEnabled: boolean;
  questions: string;
  videoCount: number;
}): number {
  const personas = parseJsonArray(experiment.syntheticPersonas);
  const runs = personas.reduce<number>((total, raw) => {
    if (!raw || typeof raw !== 'object' || !('runCount' in raw)) return total;
    const count = Number(raw.runCount);
    return total + (Number.isInteger(count) && count > 0 ? Math.min(count, 100) : 0);
  }, 0);
  const depth = Math.min(Math.max(1, experiment.interactionDepth), experiment.videoCount);
  const questionnaire = experiment.endFormEnabled && parseJsonArray(experiment.questions).length > 0 ? 1 : 0;
  const callsPerRun = experiment.experimentPurpose === 'training'
    ? depth + questionnaire
    : configuredLineCount(experiment.warmupVideoIds) + (depth * 2) + 3 + questionnaire;
  return runs * callsPerRun;
}

const SyntheticActivityQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

const includeDatabase = {
  videos: true,
  users: true,
  interactions: true,
  algorithmRows: true,
  feedbackQuestions: true,
  questionnaireResponses: true,
  syntheticLlmCalls: true,
} as const;

type ResearchExperimentRow = Prisma.ResearchExperimentGetPayload<{}>;
type ResearchExperimentWithDatabase = Prisma.ResearchExperimentGetPayload<{ include: typeof includeDatabase }>;
type ResearchExperimentVideoRow = Prisma.ResearchExperimentVideoGetPayload<{}>;
type ResearchExperimentInteractionRow = Prisma.ResearchExperimentInteractionGetPayload<{}>;
type VideoRowInput = z.infer<typeof VideoRowSchema>;

const PYTHON_PRE_FILTER_METHODS = [
  'exclude-seen',
  'exclude-disliked',
  'recent-content',
  'minimum-engagement',
  'preferred-tags',
] as const;

const PYTHON_POST_FILTER_METHODS = [
  'mmr-diversity',
  'novelty',
  'serendipity',
  'provider-fairness',
  'freshness',
] as const;

function parseStoredMethods<T extends string>(raw: string, allowed: readonly T[]): T[] {
  const allowedSet = new Set<string>(allowed);
  return parseJsonArray(raw).filter((value): value is T =>
    typeof value === 'string' && allowedSet.has(value),
  );
}

function nonNegativeCount(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function candidateTags(value: string): string[] {
  return Array.from(new Set(
    value
      .split(/[|,]/)
      .map((tag) => tag.trim())
      .filter(Boolean)
      .slice(0, 100)
      .map((tag) => tag.slice(0, 100)),
  ));
}

function toPythonExperimentCandidate(
  video: ResearchExperimentVideoRow,
  position: number,
): PythonExperimentCandidate {
  const hasEngagementData = Boolean(video.viewCount.trim() || video.likeCount.trim() || video.commentCount.trim());
  return {
    videoId: video.videoId,
    title: video.title.slice(0, 1_000),
    description: video.description.slice(0, 10_000),
    tags: candidateTags(video.tags),
    providerId: (video.channelTitle || video.source).slice(0, 1_000),
    publishedAt: video.publishedAt.slice(0, 80),
    viewCount: nonNegativeCount(video.viewCount),
    likeCount: nonNegativeCount(video.likeCount),
    dislikeCount: 0,
    commentCount: nonNegativeCount(video.commentCount),
    position,
    hasEngagementData,
  };
}

function toPythonExperimentInteraction(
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

function parseDate(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('Invalid timestamp');
  return date;
}

function stringify(value: unknown): string {
  return JSON.stringify(value);
}

async function invitedParticipantId(experimentId: string, accountId: string): Promise<string | null> {
  const invitation = await prisma.researchExperimentInvitation.findFirst({
    where: { experimentId, acceptedByUserId: accountId, acceptedAt: { not: null } },
    select: { participantId: true },
  });
  return invitation?.participantId ?? null;
}

async function assertParticipantAccess(
  experiment: { id: string; ownerId: string; status: string; participantMode: string },
  account: { id: string; accountType: 'researcher' | 'participant' },
  claimedParticipantId?: string,
): Promise<void> {
  if (experiment.status !== 'published' && experiment.ownerId !== account.id) {
    throw forbidden('This experiment is not open to participants');
  }
  if (experiment.ownerId !== account.id && account.accountType !== 'participant') {
    throw forbidden('A participant account is required');
  }
  if (experiment.ownerId === account.id) return;
  if (experiment.participantMode === 'synthetic') {
    throw forbidden('This study is run with synthetic participants');
  }
  if (experiment.participantMode !== 'emailInvites') return;
  const participantId = await invitedParticipantId(experiment.id, account.id);
  if (!participantId || (claimedParticipantId && claimedParticipantId !== participantId)) {
    throw forbidden('Use the unique invitation link sent to your email address');
  }
}

function configuredAlgorithmIds(experiment: {
  algorithms: string;
  customAlgorithmName: string;
  publishedAlgorithms: string;
}): string[] {
  const builtIns = parseJsonArray(experiment.algorithms)
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim());
  const published = parsePublishedAlgorithmSnapshots(experiment.publishedAlgorithms)
    .map((snapshot) => publishedAlgorithmArmId(snapshot.publicationId));
  const custom = experiment.customAlgorithmName.trim();
  return Array.from(new Set([...builtIns, ...published, ...(custom ? [custom] : [])]));
}

async function boundParticipant(
  experiment: { id: string; ownerId: string; status: string; participantMode: string },
  account: { id: string; accountType: 'researcher' | 'participant' },
  claimedParticipantId: string,
) {
  await assertParticipantAccess(experiment, account, claimedParticipantId);
  const assignment = await prisma.researchExperimentUser.findUnique({
    where: {
      experimentId_accountId: {
        experimentId: experiment.id,
        accountId: account.id,
      },
    },
  });
  if (!assignment) throw forbidden('Request a participant assignment before submitting study data');
  if (assignment.participantId !== claimedParticipantId) {
    throw forbidden('The participant identifier does not belong to this account');
  }
  return assignment;
}

function parseJsonArray(value: string): unknown[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function hasEnrichment(video: VideoRowInput): boolean {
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

function preserveExistingEnrichment(video: VideoRowInput, existing: ResearchExperimentVideoRow | undefined): VideoRowInput {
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

function toDraft(row: ResearchExperimentRow) {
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
    participantEmails: parseJsonArray(row.participantEmails),
    syntheticUsers: row.syntheticUsers,
    openRouterModel: row.openRouterModel,
    syntheticPersonas: parseJsonArray(row.syntheticPersonas),
    syntheticSystemPrompt: row.syntheticSystemPrompt,
    syntheticChoicePrompt: row.syntheticChoicePrompt,
    syntheticDecisionPrompt: row.syntheticDecisionPrompt,
    syntheticQuestionnairePrompt: row.syntheticQuestionnairePrompt,
    syntheticPromptVersion: row.syntheticPromptVersion,
    syntheticRunStatus: row.syntheticRunStatus,
    syntheticRunCompleted: row.syntheticRunCompleted,
    syntheticRunTotal: row.syntheticRunTotal,
    syntheticRunError: row.syntheticRunError,
    algorithms: parseJsonArray(row.algorithms),
    publishedAlgorithms: parsePublishedAlgorithmSnapshots(row.publishedAlgorithms),
    algorithmAssignmentMode: row.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin',
    customAlgorithmName: row.customAlgorithmName,
    customAlgorithmCode: row.customAlgorithmCode,
    preFilterMethods: parseJsonArray(row.preFilterMethods),
    postFilterMethods: parseJsonArray(row.postFilterMethods),
    customPreFilterName: row.customPreFilterName,
    customPreFilterCode: row.customPreFilterCode,
    customPostFilterName: row.customPostFilterName,
    customPostFilterCode: row.customPostFilterCode,
    shareAlgorithm: row.shareAlgorithm,
    trainBeforeStart: row.trainBeforeStart,
    warmupInteractions: row.warmupInteractions,
    warmupVideoIds: row.warmupVideoIds,
    warmupMinWatchSeconds: row.warmupMinWatchSeconds,
    feedbackTypes: parseJsonArray(row.feedbackTypes),
    interactionDepth: row.interactionDepth,
    recommendationLimit: row.recommendationLimit,
    endFormEnabled: row.endFormEnabled,
    questions: parseJsonArray(row.questions),
    shareData: row.shareData,
    participantCount: row.participantCount,
    syncVersion: row.syncVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toDatabase(row: ResearchExperimentWithDatabase) {
  return {
    experiment: {
      id: row.id,
      code: row.code,
      name: row.name,
      researcherId: row.ownerId,
      status: row.status,
      datasetMode: row.datasetMode,
      videoFormat: row.videoFormat,
      preFilterMethods: parseJsonArray(row.preFilterMethods),
      postFilterMethods: parseJsonArray(row.postFilterMethods),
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
        createdAt: call.createdAt.toISOString(),
      })),
  };
}

function toParticipantDraft(row: ResearchExperimentWithDatabase) {
  const draft = toDraft(row);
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

function toParticipantDatabase(row: ResearchExperimentWithDatabase) {
  const database = toDatabase(row);
  return {
    ...database,
    users: [],
    interactions: [],
    questionnaireResponses: [],
    syntheticLlmCalls: [],
  };
}

// Shared datasets deliberately expose the anonymized result tables, not the
// owner's editable experiment object. Keep this as an explicit allowlist-like
// transformation so newly added secrets do not become public by accident.
function toPublicSharedExperiment(row: ResearchExperimentWithDatabase) {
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
    customAlgorithmCode: owner.customAlgorithmCode,
    preFilterMethods: owner.preFilterMethods,
    postFilterMethods: owner.postFilterMethods,
    customPreFilterName: owner.customPreFilterName,
    customPreFilterCode: owner.customPreFilterCode,
    customPostFilterName: owner.customPostFilterName,
    customPostFilterCode: owner.customPostFilterCode,
    shareAlgorithm: true,
    shareData: true,
  };
}

function anonymizeDatabase(database: ReturnType<typeof toDatabase>) {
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
    experiment: {
      ...database.experiment,
      researcherId: '',
    },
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

export default async function researchRoutes(app: FastifyInstance) {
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
    const rows = await prisma.researchExperiment.findMany({
      where: { ownerId: req.user!.id },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
    return { items: rows.map(toDraft), nextCursor: null };
  });

  app.put(
    '/research/experiments/:id/database',
    { preHandler: [app.authenticate], bodyLimit: 5 * 1024 * 1024 },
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
        },
      });
      if (existing && existing.ownerId !== req.user!.id) throw forbidden('Only the owning researcher can update this experiment');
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
      if (codeOwner) throw conflict('That study code is already in use');

      if (existing) {
        const [runtimeInteractions, questionnaireResponses, syntheticCalls] = await Promise.all([
          prisma.researchExperimentInteraction.count({
            where: { experimentId: id, source: { not: 'imported' } },
          }),
          prisma.researchExperimentQuestionnaireResponse.count({ where: { experimentId: id } }),
          prisma.researchExperimentSyntheticLlmCall.count({ where: { experimentId: id } }),
        ]);
        if (runtimeInteractions > 0 || questionnaireResponses > 0 || syntheticCalls > 0) {
          throw conflict(
            'Structural synchronization is locked after data collection starts. Use the safe experiment patch controls instead.',
          );
        }
      }

      const publishedAlgorithms = await resolvePublishedAlgorithmSnapshots(
        body.experiment.publishedAlgorithms,
        existing?.publishedAlgorithms,
      );
      const experiment = { ...body.experiment, publishedAlgorithms };
      await validateExperimentPythonComponents(experiment);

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
        participantEmails: stringify(experiment.participantEmails),
        syntheticUsers: experiment.syntheticUsers,
        openRouterModel: experiment.openRouterModel,
        syntheticPersonas: stringify(experiment.syntheticPersonas),
        syntheticSystemPrompt: experiment.syntheticSystemPrompt,
        syntheticChoicePrompt: experiment.syntheticChoicePrompt,
        syntheticDecisionPrompt: experiment.syntheticDecisionPrompt,
        syntheticQuestionnairePrompt: experiment.syntheticQuestionnairePrompt,
        syntheticPromptVersion: experiment.syntheticPromptVersion,
        syntheticRunStatus: experiment.syntheticRunStatus,
        syntheticRunCompleted: experiment.syntheticRunCompleted,
        syntheticRunTotal: experiment.syntheticRunTotal,
        syntheticRunError: experiment.syntheticRunError,
        algorithms: stringify(experiment.algorithms),
        publishedAlgorithms: stringify(publishedAlgorithms),
        algorithmAssignmentMode: experiment.algorithmAssignmentMode,
        customAlgorithmName: experiment.customAlgorithmName,
        customAlgorithmCode: experiment.customAlgorithmCode,
        preFilterMethods: stringify(experiment.preFilterMethods),
        postFilterMethods: stringify(experiment.postFilterMethods),
        customPreFilterName: experiment.customPreFilterName,
        customPreFilterCode: experiment.customPreFilterCode,
        customPostFilterName: experiment.customPostFilterName,
        customPostFilterCode: experiment.customPostFilterCode,
        shareAlgorithm: experiment.shareAlgorithm,
        trainBeforeStart: experiment.trainBeforeStart,
        warmupInteractions: experiment.warmupInteractions,
        warmupVideoIds: experiment.warmupVideoIds,
        warmupMinWatchSeconds: experiment.warmupMinWatchSeconds,
        feedbackTypes: stringify(experiment.feedbackTypes),
        interactionDepth: experiment.interactionDepth,
        recommendationLimit: experiment.recommendationLimit,
        endFormEnabled: experiment.endFormEnabled,
        questions: stringify(experiment.questions),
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
              data: videoRows.map((video) => ({ ...video, experimentId: id })),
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
                createdAt: parseDate(call.createdAt),
              })),
            });
          }
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (isUniqueConstraintError(error)) throw conflict('Experiment code or imported row identifier is already in use');
        throw error;
      }

      void enrichResearchExperimentVideos(id, { force: false, logger: app.log }).catch((err) => {
        app.log.warn({ err, experimentId: id }, 'scheduled video enrichment failed');
      });

      return reply.status(200).send({ syncVersion: nextSyncVersion });
    },
  );

  app.get('/research/experiments/:id/database', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const row = await prisma.researchExperiment.findFirst({
      where: { id, ownerId: req.user!.id },
      include: includeDatabase,
    });
    if (!row) throw notFound('Experiment database not found');
    return { experiment: toDraft(row), database: toDatabase(row) };
  });

  app.get('/research/experiments/code/:code', { preHandler: [app.optionalAuth] }, async (req) => {
    const { code } = CodeParam.parse(req.params);
    const row = await prisma.researchExperiment.findFirst({
      where: { code: code.toUpperCase(), status: 'published' },
      include: includeDatabase,
    });
    if (!row) throw notFound('Experiment not found');
    if (row.participantMode !== 'openCode') {
      if (!req.user) throw forbidden('This study requires a unique invitation link');
      await assertParticipantAccess(row, req.user);
    }
    return { experiment: toParticipantDraft(row), database: toParticipantDatabase(row) };
  });

  app.post(
    '/research/experiments/:id/assignment',
    { preHandler: [app.authenticate], bodyLimit: 64 * 1024 },
    async (req) => {
      const { id } = IdParam.parse(req.params);
      const body = ParticipantAssignmentSchema.parse(req.body);
      const experiment = await prisma.researchExperiment.findUnique({
        where: { id },
        select: {
          id: true,
          ownerId: true,
          status: true,
          participantMode: true,
          experimentPurpose: true,
          algorithms: true,
          publishedAlgorithms: true,
          customAlgorithmName: true,
          algorithmAssignmentMode: true,
        },
      });
      if (!experiment) throw notFound('Experiment not found');
      requireParticipantOrOwner(req, experiment.ownerId);
      await assertParticipantAccess(experiment, req.user!, body.participantId);

      const algorithmIds = experiment.experimentPurpose === 'training'
        ? ['data-collection']
        : configuredAlgorithmIds(experiment);
      if (algorithmIds.length === 0) throw badRequest('This experiment has no configured algorithm arms');

      const assign = async () => prisma.$transaction(async (tx) => {
        const alreadyBound = await tx.researchExperimentUser.findUnique({
          where: {
            experimentId_accountId: {
              experimentId: id,
              accountId: req.user!.id,
            },
          },
        });
        if (alreadyBound) {
          if (alreadyBound.participantId !== body.participantId) {
            throw forbidden('This account is already bound to a different participant identifier');
          }
          const updated = await tx.researchExperimentUser.update({
            where: {
              experimentId_participantId: {
                experimentId: id,
                participantId: alreadyBound.participantId,
              },
            },
            data: { profile: body.profile, contactAgain: body.contactAgain },
          });
          return updated;
        }

        const claimed = await tx.researchExperimentUser.findUnique({
          where: {
            experimentId_participantId: {
              experimentId: id,
              participantId: body.participantId,
            },
          },
        });
        if (claimed?.accountId && claimed.accountId !== req.user!.id) {
          throw conflict('That participant identifier is already bound to another account');
        }

        let algorithmId: string;
        let assignmentSource: string;
        if (experiment.algorithmAssignmentMode === 'manual') {
          if (!claimed?.algorithmId || !algorithmIds.includes(claimed.algorithmId)) {
            throw badRequest('No valid manual algorithm assignment exists for this participant');
          }
          algorithmId = claimed.algorithmId;
          assignmentSource = 'manual';
        } else if (algorithmIds.length === 1) {
          algorithmId = algorithmIds[0]!;
          assignmentSource = 'single';
        } else {
          const counter = await tx.researchExperiment.update({
            where: { id },
            data: { nextAssignmentIndex: { increment: 1 } },
            select: { nextAssignmentIndex: true },
          });
          algorithmId = algorithmIds[(counter.nextAssignmentIndex - 1) % algorithmIds.length]!;
          assignmentSource = 'roundRobin';
        }

        const joinedAt = new Date().toISOString();
        const assignment = claimed
          ? await tx.researchExperimentUser.update({
              where: {
                experimentId_participantId: {
                  experimentId: id,
                  participantId: body.participantId,
                },
              },
              data: {
                accountId: req.user!.id,
                profile: body.profile,
                contactAgain: body.contactAgain,
                algorithmId,
                assignmentSource,
                joinedAt: claimed.joinedAt || joinedAt,
              },
            })
          : await tx.researchExperimentUser.create({
              data: {
                experimentId: id,
                participantId: body.participantId,
                accountId: req.user!.id,
                source: 'open',
                profile: body.profile,
                contactAgain: body.contactAgain,
                algorithmId,
                assignmentSource,
                joinedAt,
              },
            });
        const participantCount = await tx.researchExperimentUser.count({
          where: {
            experimentId: id,
            accountId: { not: null },
            NOT: { accountId: experiment.ownerId },
          },
        });
        await tx.researchExperiment.update({ where: { id }, data: { participantCount } });
        return assignment;
      });

      let assignment;
      try {
        assignment = await assign();
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        assignment = await prisma.researchExperimentUser.findUnique({
          where: {
            experimentId_accountId: {
              experimentId: id,
              accountId: req.user!.id,
            },
          },
        });
        if (!assignment || assignment.participantId !== body.participantId) {
          throw conflict('Participant assignment was claimed concurrently; retry with a fresh study session');
        }
      }
      return {
        participantId: assignment.participantId,
        algorithmId: assignment.algorithmId,
        assignmentSource: assignment.assignmentSource,
      };
    },
  );

  app.post(
    '/research/experiments/code/:code/rank',
    { ...participantRankingLimit, preHandler: [app.authenticate], bodyLimit: 512 * 1024 },
    async (req) => {
      const { code } = CodeParam.parse(req.params);
      const body = ParticipantExperimentRankSchema.parse(req.body);
      const experiment = await prisma.researchExperiment.findFirst({
        where: {
          code: code.toUpperCase(),
          OR: [{ status: 'published' }, { ownerId: req.user!.id }],
        },
        select: {
          id: true,
          ownerId: true,
          status: true,
          participantMode: true,
          experimentPurpose: true,
          algorithms: true,
          publishedAlgorithms: true,
          customAlgorithmName: true,
          customAlgorithmCode: true,
          preFilterMethods: true,
          postFilterMethods: true,
          customPreFilterName: true,
          customPreFilterCode: true,
          customPostFilterName: true,
          customPostFilterCode: true,
        },
      });
      if (!experiment) throw notFound('Experiment not found');
      requireParticipantOrOwner(req, experiment.ownerId);
      const assignment = await boundParticipant(experiment, req.user!, body.participantId);
      if (experiment.experimentPurpose !== 'recommender') {
        throw badRequest('This experiment does not use recommendation ranking');
      }

      const algorithmIds = configuredAlgorithmIds(experiment);
      if (!new Set(algorithmIds).has(body.algorithmId)) {
        throw badRequest('The selected algorithm is not configured for this experiment');
      }
      if (assignment.algorithmId !== body.algorithmId) {
        throw forbidden('The selected algorithm does not match this participant assignment');
      }

      const requestedLookupIds = Array.from(new Set([
        ...body.candidateIds.map((videoId) => videoId.trim()),
        ...(body.sourceVideoId ? [body.sourceVideoId] : []),
      ]));
      const [videoRows, interactionRows] = await Promise.all([
        prisma.researchExperimentVideo.findMany({
          where: { experimentId: experiment.id, videoId: { in: requestedLookupIds } },
        }),
        prisma.researchExperimentInteraction.findMany({
          where: {
            experimentId: experiment.id,
            OR: [
              { source: 'imported' },
              { participantId: assignment.participantId },
            ],
          },
          orderBy: [{ createdAt: 'desc' }, { interactionId: 'desc' }],
          take: MAX_EXPERIMENT_RANK_INTERACTIONS,
        }),
      ]);
      const videoById = new Map(videoRows.map((video) => [video.videoId, video]));
      const unavailableId = requestedLookupIds.find((videoId) => {
        const video = videoById.get(videoId);
        return !video || !video.playable;
      });
      if (unavailableId) {
        throw badRequest('Every requested video must be a playable member of this experiment');
      }
      if (body.sourceVideoId && !videoById.has(body.sourceVideoId)) {
        throw badRequest('The source video is not available to this experiment');
      }
      const availableCandidateIds = new Set(requestedLookupIds);
      const candidateIds = intersectExperimentCandidateIds(
        body.candidateIds.filter((videoId) => videoId !== body.sourceVideoId),
        availableCandidateIds,
      );
      if (candidateIds.length === 0) {
        throw badRequest('No requested candidates are available in this experiment');
      }
      const candidates = candidateIds.map((videoId, index) =>
        toPythonExperimentCandidate(videoById.get(videoId)!, index + 1));
      const limit = Math.min(body.limit, candidates.length);
      const fallbackItems = fallbackExperimentRanking(candidateIds, limit);
      const publishedSnapshot = parsePublishedAlgorithmSnapshots(experiment.publishedAlgorithms)
        .find((snapshot) => publishedAlgorithmArmId(snapshot.publicationId) === body.algorithmId);

      try {
        const ranked = await rankExperimentWithPython({
          experimentId: experiment.id,
          participantId: body.participantId,
          algorithmId: body.algorithmId,
          ...(body.sourceVideoId ? { sourceVideoId: body.sourceVideoId } : {}),
          limit,
          preFilterMethods: parseStoredMethods(experiment.preFilterMethods, PYTHON_PRE_FILTER_METHODS),
          postFilterMethods: parseStoredMethods(experiment.postFilterMethods, PYTHON_POST_FILTER_METHODS),
          customAlgorithm: publishedSnapshot
            ? { name: body.algorithmId, source: publishedSnapshot.source }
            : body.algorithmId === experiment.customAlgorithmName.trim()
              && experiment.customAlgorithmCode.trim()
              ? { name: experiment.customAlgorithmName.trim(), source: experiment.customAlgorithmCode }
              : null,
          customPreFilter: experiment.customPreFilterName.trim() && experiment.customPreFilterCode.trim()
            ? { name: experiment.customPreFilterName.trim(), source: experiment.customPreFilterCode }
            : null,
          customPostFilter: experiment.customPostFilterName.trim() && experiment.customPostFilterCode.trim()
            ? { name: experiment.customPostFilterName.trim(), source: experiment.customPostFilterCode }
            : null,
          candidates,
          interactions: interactionRows.reverse().map(toPythonExperimentInteraction),
        });
        const items = sanitizePythonRanking(ranked.items, new Set(candidateIds), limit);
        if (ranked.items.length > 0 && items.length === 0) {
          app.log.warn({ experimentId: experiment.id }, 'Python ranking returned no eligible candidate IDs');
          return {
            items: fallbackItems,
            fallback: true,
            warnings: ['Python ranking returned an unusable result; the dataset order was used.'],
          };
        }
        const removedCount = ranked.items.length - items.length;
        return {
          items,
          fallback: false,
          warnings: [
            ...(ranked.warnings?.length ? ['One or more Python ranking steps used a safe fallback.'] : []),
            ...(removedCount > 0 ? ['Unrecognized or duplicate recommendation IDs were removed.'] : []),
          ].slice(0, 20),
        };
      } catch (error) {
        app.log.warn({ err: error, experimentId: experiment.id }, 'Python experiment ranking failed');
        return {
          items: fallbackItems,
          fallback: true,
          warnings: ['Python ranking was unavailable; the dataset order was used.'],
        };
      }
    },
  );

  app.post(
    '/research/experiments/:id/invitations/send',
    { ...invitationSendLimit, preHandler: [app.authenticate], bodyLimit: 128 * 1024 },
    async (req) => {
      requireResearcher(req);
      const { id } = IdParam.parse(req.params);
      SendInvitationsSchema.parse(req.body);
      const experiment = await prisma.researchExperiment.findFirst({
        where: { id, ownerId: req.user!.id },
        select: { id: true, participantMode: true },
      });
      if (!experiment) throw notFound('Experiment not found');
      if (experiment.participantMode !== 'emailInvites') {
        throw badRequest('This experiment is not configured for email invitations');
      }
      return createAndSendInvitations(id);
    },
  );

  app.post(
    '/research/invitations/:token/accept',
    { preHandler: [app.authenticate] },
    async (req) => {
      if (req.user!.accountType !== 'participant') {
        throw forbidden('A participant account is required to accept an invitation');
      }
      const { token } = InvitationTokenParam.parse(req.params);
      const invitation = await prisma.researchExperimentInvitation.findUnique({
        where: { tokenHash: invitationTokenHash(token) },
        include: { experiment: true },
      });
      if (!invitation || invitation.experiment.status !== 'published') {
        throw notFound('Invitation not found or no longer active');
      }
      const account = await prisma.user.findUnique({
        where: { id: req.user!.id },
        select: { email: true },
      });
      if (!account || account.email.toLowerCase() !== invitation.email.toLowerCase()) {
        throw forbidden(`Sign in with ${invitation.email} to accept this invitation`);
      }
      await prisma.researchExperimentInvitation.update({
        where: { id: invitation.id },
        data: {
          acceptedAt: invitation.acceptedAt ?? new Date(),
          acceptedByUserId: req.user!.id,
        },
      });
      return {
        experimentId: invitation.experimentId,
        participantId: invitation.participantId,
        code: invitation.experiment.code,
        studyName: invitation.experiment.name,
      };
    },
  );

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
            orderBy: { createdAt: 'desc' },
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
          parsedAnswer: preview(call.parsedAnswer),
          status: call.status,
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
          participantMode: true,
          syntheticRunStatus: true,
          updatedAt: true,
          experimentPurpose: true,
          syntheticPersonas: true,
          interactionDepth: true,
          warmupVideoIds: true,
          endFormEnabled: true,
          questions: true,
          _count: { select: { videos: true } },
        },
      });
      if (!experiment) throw notFound('Experiment not found');
      if (experiment.participantMode !== 'synthetic') {
        throw badRequest('This experiment is not configured for synthetic participants');
      }
      if (!body.openRouterApiKey && !config.OPENROUTER_API_KEY) {
        throw badRequest('Enter an OpenRouter API key or configure OPENROUTER_API_KEY on the server');
      }
      if (experiment.interactionDepth > MAX_SYNTHETIC_INTERACTIONS_PER_PARTICIPANT) {
        throw badRequest(
          `Synthetic runs support at most ${MAX_SYNTHETIC_INTERACTIONS_PER_PARTICIPANT} interactions per participant`,
        );
      }
      const estimatedCalls = estimateSyntheticLlmCalls({
        ...experiment,
        videoCount: experiment._count.videos,
      });
      if (estimatedCalls > MAX_SYNTHETIC_ESTIMATED_LLM_CALLS) {
        throw badRequest(
          `This run is estimated to require ${estimatedCalls.toLocaleString()} LLM calls; the safety limit is ${MAX_SYNTHETIC_ESTIMATED_LLM_CALLS.toLocaleString()}`,
        );
      }
      const existingSyntheticRows = await prisma.researchExperimentInteraction.count({
        where: { experimentId: id, participantId: { startsWith: 'synthetic-' } },
      });
      if (existingSyntheticRows > 0 && !body.replaceExistingResults) {
        throw conflict('Synthetic results already exist. Confirm replacement explicitly before starting a destructive rerun.');
      }
      const staleBefore = new Date(Date.now() - 60 * 60 * 1000);
      const claimed = await prisma.researchExperiment.updateMany({
        where: {
          id,
          ownerId: req.user!.id,
          OR: [
            { syntheticRunStatus: { notIn: ['queued', 'running'] } },
            { updatedAt: { lt: staleBefore } },
          ],
        },
        data: {
          syntheticRunStatus: 'queued',
          syntheticRunCompleted: 0,
          syntheticRunError: '',
          updatedAt: new Date(),
        },
      });
      if (claimed.count !== 1) throw conflict('Synthetic participants are already running');
      void runSyntheticParticipants(id, body.openRouterApiKey, app.log).catch(() => {
        /* The runner persists its failure status for the researcher dashboard. */
      });
      return reply.status(202).send({ status: 'queued', estimatedCalls });
    },
  );

  app.post('/research/experiments/:id/videos/enrich', { preHandler: [app.authenticate] }, async (req) => {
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
      include: includeDatabase,
    });
    if (!row) throw notFound('Experiment database not found');
    return { summary, database: toDatabase(row) };
  });

  app.patch('/research/experiments/:id', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const body = PatchExperimentSchema.parse(req.body);
    const existing = await prisma.researchExperiment.findFirst({
      where: { id, ownerId: req.user!.id },
      select: { status: true, shareData: true },
    });
    if (!existing) throw notFound('Experiment not found');
    const resultingStatus = body.status ?? existing.status;
    const resultingShareData = body.shareData ?? existing.shareData;
    if (resultingShareData && resultingStatus !== 'published') {
      throw badRequest('Only published experiments can share a public dataset');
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
    return { experiment: toDraft(updated) };
  });

  app.post(
    '/research/experiments/:id/interactions',
    { preHandler: [app.authenticate], bodyLimit: 512 * 1024 },
    async (req) => {
      const { id } = IdParam.parse(req.params);
      const body = ParticipantInteractionSchema.parse(req.body);
      if (body.user.experimentId !== id || body.interaction.experimentId !== id) {
        throw badRequest('Experiment id mismatch');
      }
      if (body.user.userId !== body.interaction.userId) {
        throw badRequest('The interaction participant must match the submitted participant profile');
      }
      const experiment = await prisma.researchExperiment.findUnique({
        where: { id },
        select: {
          id: true,
          ownerId: true,
          status: true,
          participantMode: true,
          interactionDepth: true,
        },
      });
      if (!experiment) throw notFound('Experiment not found');
      requireParticipantOrOwner(req, experiment.ownerId);
      const assignment = await boundParticipant(experiment, req.user!, body.user.userId);

      const user = body.user;
      const interaction = body.interaction;
      if (interaction.algorithmId.trim() && interaction.algorithmId.trim() !== assignment.algorithmId) {
        throw forbidden('The interaction algorithm does not match this participant assignment');
      }
      const recommendedVideoIds = normalizeRecommendedVideoIds(interaction.recommendedVideoIds);
      const referencedVideoIds = Array.from(new Set([
        ...(interaction.videoId.trim() ? [interaction.videoId.trim().replace(/^youtube:/i, '')] : []),
        ...recommendedVideoIds.split('|').filter(Boolean),
      ]));
      if (referencedVideoIds.length > 0) {
        const memberRows = await prisma.researchExperimentVideo.findMany({
          where: { experimentId: id, videoId: { in: referencedVideoIds } },
          select: { videoId: true },
        });
        const members = new Set(memberRows.map((row) => row.videoId));
        if (referencedVideoIds.some((videoId) => !members.has(videoId))) {
          throw badRequest('Interactions may only reference videos that belong to this experiment');
        }
      }

      try {
        await prisma.$transaction(async (tx) => {
        await tx.researchExperimentUser.update({
          where: { experimentId_participantId: { experimentId: id, participantId: assignment.participantId } },
          data: { profile: user.profile, contactAgain: user.contactAgain },
        });
        const existingInteraction = await tx.researchExperimentInteraction.findUnique({
          where: { experimentId_interactionId: { experimentId: id, interactionId: interaction.interactionId } },
          select: { participantId: true },
        });
        if (existingInteraction && existingInteraction.participantId !== assignment.participantId) {
          throw conflict('That interaction identifier belongs to another participant');
        }
        if (!existingInteraction) {
          await tx.researchExperimentInteraction.create({
            data: {
            experimentId: id,
            interactionId: interaction.interactionId,
            participantId: assignment.participantId,
            videoId: interaction.videoId.trim().replace(/^youtube:/i, ''),
            eventType: interaction.eventType,
            rating: interaction.rating,
            liked: interaction.liked,
            watchTimeMs: interaction.watchTimeMs,
            algorithmId: assignment.algorithmId,
            rank: interaction.rank,
            recommendationSetId: interaction.recommendationSetId,
            recommendedVideoIds,
            recommendationLatencyMs: interaction.recommendationLatencyMs,
            textFeedback: interaction.textFeedback,
            createdAt: interaction.createdAt,
            source: 'runtime',
            metadata: interaction.metadata,
            },
          });
        }
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        const raced = await prisma.researchExperimentInteraction.findUnique({
          where: { experimentId_interactionId: { experimentId: id, interactionId: interaction.interactionId } },
          select: { participantId: true },
        });
        if (!raced || raced.participantId !== assignment.participantId) {
          throw conflict('That interaction identifier belongs to another participant');
        }
        // Same participant + same id is an idempotent retry. The first append
        // remains authoritative and is never overwritten.
      }

      const completedVideos = await prisma.researchExperimentInteraction.findMany({
        where: {
          experimentId: id,
          participantId: assignment.participantId,
          videoId: { not: '' },
          eventType: { notIn: ['impression', 'video_unavailable'] },
        },
        distinct: ['videoId'],
        select: { videoId: true },
      });
      const completedVideoCount = completedVideos.length;
      return {
        saved: true,
        interactionId: interaction.interactionId,
        completedVideoCount,
        videoPhaseComplete: completedVideoCount >= Math.max(1, experiment.interactionDepth),
      };
    },
  );

  app.post(
    '/research/experiments/:id/questionnaire-responses',
    { preHandler: [app.authenticate], bodyLimit: 512 * 1024 },
    async (req) => {
      const { id } = IdParam.parse(req.params);
      const body = QuestionnaireSubmissionSchema.parse(req.body);
      if (body.user.experimentId !== id) throw badRequest('Experiment id mismatch');

      const experiment = await prisma.researchExperiment.findUnique({
        where: { id },
        include: { feedbackQuestions: { orderBy: { position: 'asc' } } },
      });
      if (!experiment) throw notFound('Experiment not found');
      requireParticipantOrOwner(req, experiment.ownerId);
      const assignment = await boundParticipant(experiment, req.user!, body.user.userId);
      if (!experiment.endFormEnabled || experiment.feedbackQuestions.length === 0) {
        throw badRequest('This experiment does not have a final questionnaire');
      }

      const answersByQuestion = new Map<string, z.infer<typeof QuestionnaireSubmissionSchema>['responses'][number]>();
      for (const response of body.responses) {
        if (answersByQuestion.has(response.questionId)) throw badRequest('Each questionnaire question can only be answered once');
        answersByQuestion.set(response.questionId, response);
      }
      if (
        answersByQuestion.size !== experiment.feedbackQuestions.length
        || experiment.feedbackQuestions.some((question) => !answersByQuestion.has(question.questionId))
      ) {
        throw badRequest('Answer every questionnaire question before submitting');
      }

      const submissionId = `questionnaire-${randomUUID()}`;
      const submittedAt = new Date();
      const responseRows = experiment.feedbackQuestions.map((question) => {
        const answer = answersByQuestion.get(question.questionId)!;
        const isScale = question.type === 'agreement' || question.type === 'likert';
        if (isScale && answer.answerValue == null) {
          throw badRequest(`Choose a scale value for "${question.text}"`);
        }
        if (!isScale && !answer.answerText.trim()) {
          throw badRequest(`Enter an answer for "${question.text}"`);
        }
        const numericAnswer = answer.answerValue ?? 0;
        const answerValue = isScale ? numericAnswer : null;
        const agreementLabels = ['', 'Strongly disagree', 'Disagree', 'Neither agree nor disagree', 'Agree', 'Strongly agree'];
        const answerText = isScale
          ? question.type === 'agreement' ? agreementLabels[numericAnswer]! : String(numericAnswer)
          : answer.answerText.trim();
        return {
          experimentId: id,
          participantId: assignment.participantId,
          questionId: question.questionId,
          questionText: question.text,
          questionType: question.type,
          answerText,
          answerValue,
          submissionId,
          submittedAt,
        };
      });

      await prisma.$transaction(async (tx) => {
        const user = body.user;
        await tx.researchExperimentUser.update({
          where: { experimentId_participantId: { experimentId: id, participantId: assignment.participantId } },
          data: { profile: user.profile, contactAgain: user.contactAgain },
        });
        for (const response of responseRows) {
          await tx.researchExperimentQuestionnaireResponse.upsert({
            where: {
              experimentId_participantId_questionId: {
                experimentId: id,
                participantId: response.participantId,
                questionId: response.questionId,
              },
            },
            create: response,
            update: {
              questionText: response.questionText,
              questionType: response.questionType,
              answerText: response.answerText,
              answerValue: response.answerValue,
              submissionId: response.submissionId,
              submittedAt: response.submittedAt,
            },
          });
        }
      });

      return {
        responses: responseRows.map((response) => ({
          ...response,
          submittedAt: response.submittedAt.toISOString(),
        })),
      };
    },
  );

  app.delete('/research/experiments/:id', { preHandler: [app.authenticate] }, async (req, reply) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const removed = await prisma.researchExperiment.deleteMany({ where: { id, ownerId: req.user!.id } });
    if (removed.count === 0) throw notFound('Experiment not found');
    return reply.status(204).send();
  });

  app.get('/research/shared-datasets', async () => {
    const rows = await prisma.researchExperiment.findMany({
      where: { shareData: true, status: 'published' },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      include: {
        owner: { select: { displayName: true } },
        _count: { select: { videos: true, users: true, interactions: true, algorithmRows: true } },
      },
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        ownerDisplayName: row.owner.displayName,
        datasetName: row.datasetName,
        videoFormat: row.videoFormat,
        participantCount: row.participantCount,
        videoCount: row._count.videos,
        userCount: row._count.users,
        interactionCount: row._count.interactions,
        algorithmCount: row._count.algorithmRows,
        updatedAt: row.updatedAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: null,
    };
  });

  app.get('/research/shared-datasets/:id/database', async (req) => {
    const { id } = IdParam.parse(req.params);
    const row = await prisma.researchExperiment.findFirst({
      where: { id, shareData: true, status: 'published' },
      include: includeDatabase,
    });
    if (!row) throw notFound('Shared dataset not found');
    return { experiment: toPublicSharedExperiment(row), database: anonymizeDatabase(toDatabase(row)) };
  });
}
