import { z } from 'zod';
import { MAX_ENRICHMENT_BATCH_SIZE } from './enrichment.js';
import { MAX_EXPERIMENT_RANK_CANDIDATES, MAX_PYTHON_FILTER_CODE_LENGTH } from './python-filter-client.js';
import { ENVIRONMENT_LIMITS } from './environment-requirements.js';
import { CUSTOM_ALGORITHM_MODES, PROJECT_ENTRY_FILE, ProjectFilesSchema, hasProjectEntry } from './project-files.js';
import { PublishedAlgorithmSnapshotSchema, publishedAlgorithmArmId } from './published-algorithms.js';
import {
  MAX_SYNTHETIC_PERSONAS,
  MAX_SYNTHETIC_PERSONA_RUNS,
  MAX_SYNTHETIC_PERSONA_RUN_COUNT,
  totalPersonaRuns,
} from './synthetic-preconditions.js';
import { validatePromptTemplate, type SyntheticPromptKind } from './synthetic-prompts.js';
import { jsonTextSchema } from './shared.js';
import {
  MAX_RANKING_EVENT_WARNINGS_JSON_LENGTH,
  RANKING_EVENT_SOURCES,
  RANKING_FALLBACK_REASONS,
  RANKING_OUTCOMES,
} from './ranking-events.js';

// Request/row schemas of the research routes. Every numeric and string limit
// the frontend mirrors lives here.

export const MAX_ROWS = 25_000;
export const BUILT_IN_EXPERIMENT_ALGORITHM_IDS = [
  'popularity',
  'recency',
  'content-tags',
  'item-knn',
  'epsilon-greedy',
  'python-http',
] as const;
export const BUILT_IN_EXPERIMENT_ALGORITHM_ID_SET = new Set<string>(BUILT_IN_EXPERIMENT_ALGORITHM_IDS);


// Raw import blobs. Together they stay under the 5 MiB PUT body limit; the
// normalized tables carry the same data in structured form.
export const MAX_VIDEO_IDS_LENGTH = 1_000_000;
export const MAX_IMPORTED_INTERACTIONS_LENGTH = 2_000_000;
export const MAX_IMPORTED_METADATA_LENGTH = 1_500_000;
export const MAX_USER_IDS_LENGTH = 500_000;
export const MINE_PAGE_LIMIT = 50;

/** Error codes research clients branch on (mirrored by the frontend contract). */
export const RESEARCH_ERROR_CODES = {
  conflict: 'CONFLICT',
  codeTaken: 'CODE_TAKEN',
  experimentLocked: 'EXPERIMENT_LOCKED',
  syntheticResultsExist: 'SYNTHETIC_RESULTS_EXIST',
  validation: 'VALIDATION',
  notFound: 'NOT_FOUND',
  // Python projects (contract P5).
  environmentQuotaExceeded: 'ENVIRONMENT_QUOTA_EXCEEDED',
  environmentInUse: 'ENVIRONMENT_IN_USE',
  computeQuotaExceeded: 'COMPUTE_QUOTA_EXCEEDED',
} as const;

/** `customProjectEnvironmentId` holds an environment row id ('' = shared base image). */
export const MAX_ENVIRONMENT_ID_LENGTH = 120;

export const IdParam = z.object({ id: z.string().min(1).max(120) });
export const CanonicalCodeSchema = z.string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9_-]+$/, 'Study codes may only contain letters, numbers, underscores, and hyphens')
  .transform((value) => value.toUpperCase());
export const CodeParam = z.object({ code: CanonicalCodeSchema });
export const AcceptInvitationSchema = z.object({ token: z.string().min(20).max(200) }).strict();

export const ParticipantExperimentRankSchema = z.object({
  participantId: z.string().trim().min(1).max(500),
  algorithmId: z.string().trim().min(1).max(160),
  candidateIds: z.array(z.string().trim().min(1).max(500))
    .min(1)
    .max(MAX_EXPERIMENT_RANK_CANDIDATES),
  sourceVideoId: z.string().trim().min(1).max(500).optional(),
  limit: z.number().int().min(1).max(MAX_EXPERIMENT_RANK_CANDIDATES),
}).strict();

export const SyntheticPersonaSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(160),
  description: z.string().min(1).max(5_000),
  runCount: z.number().int().min(1).max(MAX_SYNTHETIC_PERSONA_RUN_COUNT),
});

export const ExperimentQuestionSchema = z.object({
  id: z.string().min(1).max(120),
  text: z.string().max(2000),
  type: z.enum(['text', 'agreement', 'likert']),
});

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
  videoIds: z.string().max(MAX_VIDEO_IDS_LENGTH).default(''),
  interactions: z.string().max(MAX_IMPORTED_INTERACTIONS_LENGTH).default(''),
  metadata: z.string().max(MAX_IMPORTED_METADATA_LENGTH).default(''),
  videoFormat: z.string().min(1).max(40),
  userIds: z.string().max(MAX_USER_IDS_LENGTH).default(''),
  participantMode: z.enum(['openCode', 'emailInvites', 'synthetic']).default('openCode'),
  participantEmails: z.array(z.string().trim().toLowerCase().email().max(254)).max(250).default([]),
  syntheticUsers: z.boolean().default(false),
  openRouterModel: z.string().max(200).default(''),
  syntheticPersonas: z.array(SyntheticPersonaSchema).max(MAX_SYNTHETIC_PERSONAS).default([]),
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
  // Python projects (contract P1/P5): in project mode the custom arm runs
  // `customProjectFiles` in a sandbox and `customAlgorithmCode` is ignored.
  customAlgorithmMode: z.enum(CUSTOM_ALGORITHM_MODES).default('function'),
  customProjectFiles: ProjectFilesSchema.default({}),
  customProjectEnvironmentId: z.string().max(MAX_ENVIRONMENT_ID_LENGTH).default(''),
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
  questions: z.array(ExperimentQuestionSchema).default([]),
  shareData: z.boolean().default(false),
  participantCount: z.number().int().min(0).max(1_000_000).default(0),
  syncVersion: z.number().int().min(0).max(1_000_000_000).default(0),
  createdAt: z.string().min(1).max(80),
  updatedAt: z.string().min(1).max(80),
}).superRefine((experiment, ctx) => {
  const personaRuns = totalPersonaRuns(experiment.syntheticPersonas);
  if (personaRuns > MAX_SYNTHETIC_PERSONA_RUNS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['syntheticPersonas'],
      message: `Synthetic experiments support at most ${MAX_SYNTHETIC_PERSONA_RUNS} total persona runs (configured: ${personaRuns}).`,
    });
  }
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
  if (experiment.customAlgorithmMode === 'project') {
    const hasEntry = hasProjectEntry(experiment.customProjectFiles);
    if (Boolean(customAlgorithmName) !== hasEntry) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [customAlgorithmName ? 'customProjectFiles' : 'customAlgorithmName'],
        message: `A Python project algorithm requires both a method name and a ${PROJECT_ENTRY_FILE} file defining class Recommender.`,
      });
    }
  } else {
    const customAlgorithmCode = experiment.customAlgorithmCode.trim();
    if (Boolean(customAlgorithmName) !== Boolean(customAlgorithmCode)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [customAlgorithmName ? 'customAlgorithmCode' : 'customAlgorithmName'],
        message: 'A researcher-defined algorithm requires both a method name and implementation.',
      });
    }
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

export const DatabaseExperimentSchema = z.object({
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

export const VideoRowSchema = z.object({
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
  // JSON text or "" (stored as jsonb; "" is NULL).
  metadataJson: jsonTextSchema(20000).default(''),
  enrichmentStatus: z.string().max(80).default('pending'),
  enrichedAt: z.string().max(80).default(''),
  enrichmentError: z.string().max(2000).default(''),
  datasetName: z.string().max(300),
  position: z.number().int().min(0).max(1_000_000),
  playable: z.boolean(),
});

export const UserRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  userId: z.string().min(1).max(500),
  source: z.string().min(1).max(80),
  profile: z.string().max(5000),
  contactAgain: z.boolean(),
  algorithmId: z.string().max(160),
  assignmentSource: z.string().max(80),
  joinedAt: z.string().max(80),
});

export const InteractionRowSchema = z.object({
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

export const AlgorithmRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  algorithmId: z.string().min(1).max(160),
  label: z.string().max(300),
  source: z.string().max(80),
  shared: z.boolean(),
  trainBeforeStart: z.boolean(),
  warmupInteractions: z.number().int().min(0).max(1_000_000),
});

export const FeedbackQuestionRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  questionId: z.string().min(1).max(120),
  text: z.string().max(2000),
  type: z.string().max(80),
  position: z.number().int().min(0).max(10_000),
});

export const QuestionnaireResponseRowSchema = z.object({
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

export const SyntheticLlmCallRowSchema = z.object({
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
  // JSON text or "" (stored as jsonb; "" is NULL).
  parsedAnswer: jsonTextSchema(200_000),
  status: z.enum(['running', 'completed', 'repaired', 'invalid', 'failed']),
  error: z.string().max(5_000),
  latencyMs: z.number().int().min(0).max(3_600_000),
  resultStatus: z.enum(['pending', 'persisted', 'discarded']).default('pending'),
  createdAt: z.string().min(1).max(80),
});

export const RankingEventRowSchema = z.object({
  id: z.string().min(1).max(200),
  experimentId: z.string().min(1).max(120),
  participantId: z.string().min(1).max(500),
  algorithmId: z.string().min(1).max(160),
  outcome: z.enum(RANKING_OUTCOMES),
  reason: z.enum(RANKING_FALLBACK_REASONS).default(''),
  // JSON-encoded string array (<= 20 entries of <= 500 characters).
  warnings: z.string().max(MAX_RANKING_EVENT_WARNINGS_JSON_LENGTH).default('[]'),
  candidateCount: z.number().int().min(0).max(1_000_000),
  returnedCount: z.number().int().min(0).max(1_000_000),
  latencyMs: z.number().int().min(0).max(3_600_000),
  source: z.enum(RANKING_EVENT_SOURCES),
  createdAt: z.string().min(1).max(80),
});

export const DatabaseSchema = z.object({
  experiment: DatabaseExperimentSchema,
  videos: z.array(VideoRowSchema).max(MAX_ROWS),
  users: z.array(UserRowSchema).max(MAX_ROWS),
  interactions: z.array(InteractionRowSchema).max(MAX_ROWS),
  algorithms: z.array(AlgorithmRowSchema).max(200),
  feedbackQuestions: z.array(FeedbackQuestionRowSchema).max(1000),
  questionnaireResponses: z.array(QuestionnaireResponseRowSchema).max(MAX_ROWS).default([]),
  syntheticLlmCalls: z.array(SyntheticLlmCallRowSchema).max(MAX_ROWS).default([]),
  rankingEvents: z.array(RankingEventRowSchema).max(MAX_ROWS).default([]),
});

export const SyncSchema = z.object({
  experiment: ExperimentDraftSchema,
  database: DatabaseSchema,
});

export type ExperimentDraftInput = z.infer<typeof ExperimentDraftSchema>;

export const ParticipantInteractionSchema = z.object({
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

export const ParticipantAssignmentSchema = z.object({
  participantId: z.string().trim().min(1).max(500),
  profile: z.string().max(5_000).default(''),
  contactAgain: z.boolean().default(false),
}).strict();

export const QuestionnaireSubmissionSchema = z.object({
  user: UserRowSchema,
  responses: z.array(z.object({
    questionId: z.string().min(1).max(120),
    answerText: z.string().max(10_000).default(''),
    answerValue: z.number().int().min(1).max(5).nullable().optional(),
  })).min(1).max(1000),
});

export const PatchExperimentSchema = z.object({
  status: z.enum(['draft', 'published', 'archived']).optional(),
  shareData: z.boolean().optional(),
  shareAlgorithm: z.boolean().optional(),
  // Accepted for compatibility but ignored: this is a server-derived count.
  participantCount: z.number().int().min(0).max(1_000_000).optional(),
  // Accepted for compatibility; server time and syncVersion are authoritative.
  updatedAt: z.string().min(1).max(80).optional(),
}).strict();

export const EnrichVideosSchema = z.object({
  force: z.boolean().default(false),
  limit: z.number().int().min(1).max(MAX_ENRICHMENT_BATCH_SIZE).default(MAX_ENRICHMENT_BATCH_SIZE),
  youtubeApiKey: z.string().trim().max(300).default(''),
});

export const SendInvitationsSchema = z.object({
  // Kept optional for backwards-compatible clients; the server intentionally
  // ignores it and always uses the configured trusted public origin.
  appBaseUrl: z.string().url().max(2_000).optional(),
  resendPending: z.boolean().default(false),
}).strict();

export const StartSyntheticRunSchema = z.object({
  openRouterApiKey: z.string().trim().max(500).default(''),
  replaceExistingResults: z.boolean().default(false),
}).strict();

export const SyntheticActivityQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(MINE_PAGE_LIMIT).default(MINE_PAGE_LIMIT),
  cursor: z.string().max(500).optional(),
});

// Python projects and environments (contract P5).
export const CreateEnvironmentSchema = z.object({
  name: z.string().trim().min(ENVIRONMENT_LIMITS.nameMinLength).max(ENVIRONMENT_LIMITS.nameMaxLength),
  baseId: z.string().trim().min(1).max(120),
  requirements: z.string().max(ENVIRONMENT_LIMITS.requirementsMaxChars),
}).strict();

export const ValidateProjectSchema = z.object({
  files: ProjectFilesSchema,
  // '' = the shared base image.
  environmentId: z.string().max(MAX_ENVIRONMENT_ID_LENGTH).default(''),
  // Owned experiment whose videos and imported interactions form the sample.
  experimentId: z.string().min(1).max(120).optional(),
}).strict().superRefine((body, ctx) => {
  if (!hasProjectEntry(body.files)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['files'],
      message: `A project needs a ${PROJECT_ENTRY_FILE} file defining class Recommender`,
    });
  }
});
