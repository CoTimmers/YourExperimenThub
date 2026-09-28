/**
 * Research experiment contract mirrored from the backend Zod schemas
 * (`backend/src/modules/research/routes.ts` and the modules it delegates to).
 *
 * This module is intentionally dependency-free (plain constants and types) so
 * a backend test can import it and assert that both sides agree. Every enum
 * value and numeric/string limit the client validates or renders must come
 * from here; do not re-declare them in pages.
 */

/* ---------- enumerations ---------- */

export const EXPERIMENT_STATUSES = ['draft', 'published', 'archived'] as const
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number]

export const EXPERIMENT_PURPOSES = ['recommender', 'training'] as const
export type ExperimentPurpose = (typeof EXPERIMENT_PURPOSES)[number]

export const TRAINING_VIDEO_SELECTIONS = ['random', 'predefined'] as const
export type TrainingVideoSelection = (typeof TRAINING_VIDEO_SELECTIONS)[number]

export const PARTICIPANT_MODES = ['openCode', 'emailInvites', 'synthetic'] as const
export type ParticipantMode = (typeof PARTICIPANT_MODES)[number]

export const ALGORITHM_ASSIGNMENT_MODES = ['roundRobin', 'manual'] as const
export type AlgorithmAssignmentMode = (typeof ALGORITHM_ASSIGNMENT_MODES)[number]

export const ALGORITHM_ASSIGNMENT_SOURCES = ['manual', 'roundRobin', 'single', 'fallback', 'unassigned'] as const
export type AlgorithmAssignmentSource = (typeof ALGORITHM_ASSIGNMENT_SOURCES)[number]

export const FEEDBACK_TYPES = ['text', 'likeDislike', 'rating', 'implicit', 'clicks'] as const
export type FeedbackType = (typeof FEEDBACK_TYPES)[number]

export const QUESTION_TYPES = ['text', 'agreement', 'likert'] as const
export type QuestionType = (typeof QUESTION_TYPES)[number]

export const PRE_FILTER_METHOD_IDS = [
  'exclude-seen',
  'exclude-disliked',
  'recent-content',
  'minimum-engagement',
  'preferred-tags',
] as const
export type PreFilterMethod = (typeof PRE_FILTER_METHOD_IDS)[number]

export const POST_FILTER_METHOD_IDS = [
  'mmr-diversity',
  'novelty',
  'serendipity',
  'provider-fairness',
  'freshness',
] as const
export type PostFilterMethod = (typeof POST_FILTER_METHOD_IDS)[number]

export const BUILT_IN_ALGORITHM_IDS = [
  'popularity',
  'recency',
  'content-tags',
  'item-knn',
  'epsilon-greedy',
  'python-http',
] as const
export type BuiltInAlgorithmId = (typeof BUILT_IN_ALGORITHM_IDS)[number]

export const SYNTHETIC_RUN_STATUSES = ['idle', 'queued', 'running', 'completed', 'failed'] as const
export type SyntheticRunStatus = (typeof SYNTHETIC_RUN_STATUSES)[number]

export const SYNTHETIC_CALL_TYPES = ['video_feedback', 'recommendation_choice', 'questionnaire'] as const
export const SYNTHETIC_CALL_PHASES = ['training', 'warmup', 'recommendation', 'questionnaire'] as const
export const SYNTHETIC_CALL_STATUSES = ['running', 'completed', 'repaired', 'invalid', 'failed'] as const
/** Whether a synthetic LLM call's outcome was kept or discarded (e.g. after an interrupted run). */
export const SYNTHETIC_CALL_RESULT_STATUSES = ['pending', 'persisted', 'discarded'] as const
export type SyntheticCallResultStatus = (typeof SYNTHETIC_CALL_RESULT_STATUSES)[number]

export const PARTICIPANT_INTERACTION_EVENT_TYPES = [
  'impression',
  'video_unavailable',
  'watch_time',
  'like_dislike',
  'rating',
  'click',
  'text_feedback',
] as const
export type ParticipantInteractionEventType = (typeof PARTICIPANT_INTERACTION_EVENT_TYPES)[number]

/** Which OpenRouter key a synthetic run used (contract C8; owner payloads only). */

/** Server-recorded outcome of every Python ranking attempt (contract C9). */
export const RANKING_OUTCOMES = ['python', 'fallback'] as const
export type RankingOutcome = (typeof RANKING_OUTCOMES)[number]
export const RANKING_REASONS = ['', 'unavailable', 'unusable_result', 'capacity', 'stage_errors'] as const
export type RankingReason = (typeof RANKING_REASONS)[number]
export const RANKING_EVENT_SOURCES = ['participant', 'synthetic'] as const
export type RankingEventSource = (typeof RANKING_EVENT_SOURCES)[number]
export const RANKING_EVENT_LIMITS = {
  warningsMax: 20,
  warningMaxLength: 500,
  /** Owner database payloads carry at most this many events, newest first. */
  ownerPayloadMax: 5_000,
} as const

/** Delivery states reported by the invitation endpoints (contract C4). */
export const INVITATION_STATUSES = ['queued', 'not_configured', 'sent', 'failed', 'accepted', 'expired'] as const
export type InvitationStatus = (typeof INVITATION_STATUSES)[number]

/* ---------- numeric and string limits ---------- */

/** Study codes: `^[A-Za-z0-9_-]+$`, 1..80 characters, canonicalised to upper case by the server. */
export const EXPERIMENT_CODE_PATTERN = /^[A-Za-z0-9_-]+$/
export const EXPERIMENT_CODE_MAX_LENGTH = 80

export const EXPERIMENT_LIMITS = {
  idMaxLength: 120,
  nameMaxLength: 200,
  datasetNameMaxLength: 300,
  participantInstructionsMaxLength: 10_000,
  /** Raw import blobs (`MAX_*_LENGTH` in the backend schemas); together they stay under the 5 MiB PUT body limit. */
  videoIdsMaxLength: 1_000_000,
  importedInteractionsMaxLength: 2_000_000,
  importedMetadataMaxLength: 1_500_000,
  userIdsMaxLength: 500_000,
  trainingVideoIdsMaxLength: 100_000,
  warmupVideoIdsMaxLength: 100_000,
  warmupMinWatchSeconds: { min: 1, max: 3_600 },
  warmupInteractions: { min: 0, max: 1_000_000 },
  interactionDepth: { min: 0, max: 1_000_000 },
  recommendationLimit: { min: 1, max: 500 },
  participantEmailsMax: 250,
  participantEmailMaxLength: 254,
  openRouterModelMaxLength: 200,
  syntheticPersonasMax: 50,
  syntheticPersonaNameMaxLength: 160,
  syntheticPersonaDescriptionMaxLength: 5_000,
  syntheticPersonaRunCount: { min: 1, max: 100 },
  syntheticPromptMaxLength: 20_000,
  syntheticPromptVersion: { min: 1, max: 100 },
  algorithmIdMaxLength: 160,
  publishedAlgorithmsMax: 20,
  customAlgorithmNameMaxLength: 160,
  customFilterNameMaxLength: 160,
  /** `MAX_PYTHON_FILTER_CODE_LENGTH` in `python-filter-client.ts`. */
  pythonCodeMaxLength: 50_000,
  filterMethodsMax: 5,
  questionIdMaxLength: 120,
  questionTextMaxLength: 2_000,
  participantCount: { min: 0, max: 1_000_000 },
  syncVersion: { min: 0, max: 1_000_000_000 },
  timestampMaxLength: 80,
} as const

/** Row caps enforced by `DatabaseSchema` on `PUT /research/experiments/:id/database`. */
export const DATABASE_LIMITS = {
  maxRowsPerTable: 25_000,
  algorithmsMax: 200,
  feedbackQuestionsMax: 1_000,
  videoIdMaxLength: 500,
  videoTitleMaxLength: 1_000,
  videoUrlMaxLength: 2_000,
  videoDescriptionMaxLength: 10_000,
  videoTagsMaxLength: 10_000,
  videoMetadataJsonMaxLength: 20_000,
  userIdMaxLength: 500,
  userProfileMaxLength: 5_000,
  interactionIdMaxLength: 200,
  interactionTextFeedbackMaxLength: 10_000,
  interactionMetadataMaxLength: 20_000,
  recommendedVideoIdsMaxLength: 10_000,
  recommendationSetIdMaxLength: 240,
} as const

/** Participant-side payload limits (assignment, questionnaire). */
export const PARTICIPANT_LIMITS = {
  participantIdMaxLength: 500,
  profileMaxLength: 5_000,
  questionnaireAnswerTextMaxLength: 10_000,
  questionnaireAnswerValue: { min: 1, max: 5 },
  questionnaireResponsesMax: 1_000,
} as const

/** Synthetic-participant preconditions validated before a run is claimed (contract C3). */
export const SYNTHETIC_LIMITS = {
  maxEstimatedLlmCalls: 10_000,
  maxInteractionsPerParticipant: 100,
  maxTotalPersonaRuns: 500,
  openRouterApiKeyMaxLength: 500,
  activityLimit: { min: 1, max: 100, default: 40 },
} as const

/** `POST /research/experiments/:id/videos/enrich` (contract C5). */
export const ENRICHMENT_LIMITS = {
  batchLimit: { min: 1, max: 25, default: 25 },
  youtubeApiKeyMaxLength: 300,
} as const

/** `GET /research/experiments/mine?limit&cursor` (contract C2). */
export const MY_EXPERIMENTS_PAGE_LIMIT = { min: 1, max: 50, default: 50 } as const

/** Participant ranking request caps (`ParticipantExperimentRankSchema`). */
export const RANKING_LIMITS = {
  maxCandidates: 500,
  maxInteractions: 25_000,
} as const

/** Invitation tokens accepted by `POST /research/invitations/accept`. */
export const INVITATION_TOKEN_LENGTH = { min: 20, max: 200 } as const

/* ---------- error codes the client branches on ---------- */

export const RESEARCH_ERROR_CODES = {
  /** 409 on `PUT …/database`: syncVersion mismatch (contract C11). */
  conflict: 'CONFLICT',
  /** 409 on `PUT …/database`: the study code belongs to another experiment (contract C11). */
  codeTaken: 'CODE_TAKEN',
  /** 409 on `PUT …/database`: structural change refused after data collection started (contract C11). */
  experimentLocked: 'EXPERIMENT_LOCKED',
  syntheticResultsExist: 'SYNTHETIC_RESULTS_EXIST',
  validation: 'VALIDATION',
  notFound: 'NOT_FOUND',
} as const

/* ---------- helpers ---------- */

export function isExperimentStatus(value: unknown): value is ExperimentStatus {
  return typeof value === 'string' && (EXPERIMENT_STATUSES as readonly string[]).includes(value)
}

export function isInvitationStatus(value: unknown): value is InvitationStatus {
  return typeof value === 'string' && (INVITATION_STATUSES as readonly string[]).includes(value)
}

export function isSyntheticRunStatus(value: unknown): value is SyntheticRunStatus {
  return typeof value === 'string' && (SYNTHETIC_RUN_STATUSES as readonly string[]).includes(value)
}
