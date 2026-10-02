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

/**
 * Where a study's videos come from: `existing` a copy of a shared dataset
 * (its rows are the study's imports), `videoIds` imported video ids or URLs,
 * `interactions` an imported interaction log, `platform` videos hosted on this
 * platform (their ids listed in the draft's `videoIds`). The API refuses any
 * other value (400).
 */
export const DATASET_MODES = ['existing', 'videoIds', 'interactions', 'platform'] as const
export type DatasetMode = (typeof DATASET_MODES)[number]

export const VIDEO_FORMATS = ['long', 'short'] as const
export type VideoFormat = (typeof VIDEO_FORMATS)[number]

export const PARTICIPANT_MODES = ['openCode', 'emailInvites', 'synthetic'] as const
export type ParticipantMode = (typeof PARTICIPANT_MODES)[number]

export const ALGORITHM_ASSIGNMENT_MODES = ['roundRobin', 'manual'] as const
export type AlgorithmAssignmentMode = (typeof ALGORITHM_ASSIGNMENT_MODES)[number]

export const ALGORITHM_ASSIGNMENT_SOURCES = ['manual', 'roundRobin', 'single', 'fallback', 'unassigned'] as const
export type AlgorithmAssignmentSource = (typeof ALGORITHM_ASSIGNMENT_SOURCES)[number]

/**
 * `source` of participant rows the server writes (contract C12): `open` joined
 * with the study code, `invited` through an email invitation, `owner` is the
 * researcher's own session outside preview, `imported` came with the dataset
 * (manual assignment binds it without changing it), `synthetic` a persona run,
 * `anonymized` the contributions a participant kept when deleting their
 * account (unlinked from it; never claimable again).
 */
export const PARTICIPANT_SOURCES = ['imported', 'open', 'invited', 'owner', 'synthetic', 'anonymized'] as const
export type ParticipantSource = (typeof PARTICIPANT_SOURCES)[number]

/**
 * `user` of `POST …/interactions` and `POST …/questionnaire-responses`: the
 * study and the participant id the assignment returned, nothing else. The
 * participant row's fields (`profile`, `contactAgain`, arm, source) are set
 * by `POST …/assignment` only; the server refuses them here (400).
 */
export const PARTICIPANT_REFERENCE_FIELDS = ['experimentId', 'userId'] as const
export type ParticipantReference = Record<(typeof PARTICIPANT_REFERENCE_FIELDS)[number], string>

/**
 * `source` of interaction rows: `imported` came with the dataset, `runtime`
 * is a participant's event, `synthetic` a persona run. The interactions table
 * and its exports take `?source=` to read one of them.
 */
export const INTERACTION_SOURCES = ['imported', 'runtime', 'synthetic'] as const
export type InteractionSource = (typeof INTERACTION_SOURCES)[number]

/**
 * Video ids are the study's video ids (API-CONTRACT.md "Video ids"): a
 * YouTube video is its bare 11-character id, never `youtube:<id>` (the API
 * refuses that form with 400).
 */
export const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/

/** Language of the participant-facing interface (contract C20; draft field `participantLanguage`). */
export const PARTICIPANT_LANGUAGES = ['en', 'fr', 'nl', 'de'] as const
export type ParticipantLanguage = (typeof PARTICIPANT_LANGUAGES)[number]
export const DEFAULT_PARTICIPANT_LANGUAGE: ParticipantLanguage = 'en'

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

/**
 * When a study video counts as completed for a participant (API-CONTRACT.md
 * "Completion", contract C12). The server applies this one rule to progress,
 * `completedVideoCount`, the "every video done" state and the ranking
 * candidates; the participant pages require the same steps before moving on.
 * The required step of a video:
 * - a warm-up video (recommender studies): every configured feedback type plus
 *   a watch requirement of `warmupMinWatchSeconds` — or of
 *   `implicitWatchThresholdMs` when the study also configures `implicit` and
 *   that is longer (`warmupWatchRequirementMs`);
 * - any other video: every configured feedback type (`implicit` being a watch
 *   requirement of `implicitWatchThresholdMs`) — or, when the study configures
 *   no feedback type at all, that watch requirement alone.
 * Feedback steps are met by one event of the participant for the video:
 * `rating` with a rating 1–5, `like_dislike` with `liked` true/false,
 * `text_feedback` with non-blank text, `click`. A watch requirement is met by
 * one `watch_time` event whose `watchTimeMs` reaches it once capped by the
 * video duration: at most max(`durationCapRatio` × duration, duration −
 * `durationCapSlackMs`), never below `minimumWatchThresholdMs`. The duration is
 * the study video row's `durationSeconds` when it is set, and only otherwise
 * the one the player reported in the event's metadata
 * (`mediaDurationMetadataKey`, milliseconds) — `watchRequirementDurationMs`.
 * Impressions never complete a video; researcher-imported interactions never
 * count.
 *
 * Skipped videos: a video the participant reported with `skipEventType`
 * (`video_unavailable`) and did not complete is resolved as skipped — never
 * offered again (`progress.skippedVideoIds`). A report does not lower the
 * target by itself: the video phase is complete once the participant resolved
 * at least one video and completed max(1, interactionDepth) videos, a target
 * lowered only when no other completable video remains for them — to
 * completed + remaining + the reported skips beyond the allowance
 * (`studyMaxCountedSkips` = max(1, floor(depth / 4)) skips count toward
 * completion). `remaining` and the counted skips only concern videos the
 * server considers playable; a video the server knows is unplayable is never
 * in the pool (`studyVideoPhaseComplete`).
 */
export const STUDY_COMPLETION = {
  implicitWatchThresholdMs: 1_500,
  minimumWatchThresholdMs: 250,
  durationCapRatio: 0.9,
  durationCapSlackMs: 1_000,
  mediaDurationMetadataKey: 'mediaDurationMs',
  skipEventType: 'video_unavailable',
} as const

/** The duration (ms) that caps a watch requirement: the dataset duration when set, else the player's (null when neither). */
export function watchRequirementDurationMs(datasetDurationSeconds: number, playerDurationMs: number | null | undefined): number | null {
  if (Number.isFinite(datasetDurationSeconds) && datasetDurationSeconds > 0) return datasetDurationSeconds * 1000
  if (playerDurationMs !== null && playerDurationMs !== undefined && Number.isFinite(playerDurationMs) && playerDurationMs > 0) {
    return playerDurationMs
  }
  return null
}

/** The watch requirement (ms, before the duration cap) of a warm-up video. */
export function warmupWatchRequirementMs(warmupMinWatchSeconds: number, feedbackTypes: readonly string[]): number {
  const warmup = Math.max(0, warmupMinWatchSeconds) * 1000
  return feedbackTypes.includes('implicit') ? Math.max(warmup, STUDY_COMPLETION.implicitWatchThresholdMs) : warmup
}

/** Participant-reported skips that can count toward completion: max(1, floor(depth / 4)). */
export function studyMaxCountedSkips(interactionDepth: number): number {
  return Math.max(1, Math.floor(Math.max(1, interactionDepth) / 4))
}

/**
 * Whether the video phase is complete (see STUDY_COMPLETION):
 * `skippedVideoCount` counts the server-playable videos reported unavailable,
 * `remainingVideoCount` the server-playable videos neither completed nor skipped.
 */
export function studyVideoPhaseComplete(input: {
  completedVideoCount: number
  skippedVideoCount: number
  interactionDepth: number
  remainingVideoCount: number
}): boolean {
  const completed = Math.max(0, input.completedVideoCount)
  const skipped = Math.max(0, input.skippedVideoCount)
  if (completed + skipped === 0) return false
  const uncounted = Math.max(0, skipped - studyMaxCountedSkips(input.interactionDepth))
  const target = Math.min(Math.max(1, input.interactionDepth), completed + Math.max(0, input.remainingVideoCount) + uncounted)
  return completed >= target
}

/**
 * The participant warning of a ranking that had nothing left to rank (the
 * participant completed or skipped every video): `warnings` of
 * `POST …/rank` contains exactly this text (with `fallback: true`, no items).
 */
export const RANKING_NO_CANDIDATES_WARNING = 'No eligible videos remain for this participant.'

/** Server-recorded outcome of every Python ranking attempt (contract C9). */
export const RANKING_OUTCOMES = ['python', 'fallback'] as const
export type RankingOutcome = (typeof RANKING_OUTCOMES)[number]
/**
 * Why a ranking attempt fell back. `project_error` (contract P5) means the
 * researcher's Python project raised or returned an invalid mapping;
 * `no_candidates` (contract C13) that nothing eligible was left to rank.
 */
export const RANKING_REASONS = ['', 'unavailable', 'unusable_result', 'capacity', 'stage_errors', 'project_error', 'no_candidates'] as const
export type RankingReason = (typeof RANKING_REASONS)[number]

/* ---------- Python projects in sandboxes (contract P1, P3, P5) ---------- */

/** How the researcher-defined algorithm arm is implemented. */
export const CUSTOM_ALGORITHM_MODES = ['function', 'project'] as const
export type CustomAlgorithmMode = (typeof CUSTOM_ALGORITHM_MODES)[number]

/** Lifecycle of a researcher environment (`GET /research/environments`). */
export const ENVIRONMENT_STATUSES = ['building', 'ready', 'failed'] as const
export type EnvironmentStatus = (typeof ENVIRONMENT_STATUSES)[number]

/** Stage at which `POST /research/projects/validate` stopped (contract P4). */
export const PROJECT_VALIDATION_STAGES = ['load', 'init', 'fit', 'rank', 'output'] as const
export type ProjectValidationStage = (typeof PROJECT_VALIDATION_STAGES)[number]

/** The shared read-only base image every environment extends (contract P3). */
export const DEFAULT_ENVIRONMENT_BASE_ID = 'scientific-cpu-1'

/** Entry module and class every project must define (contract P1). */
export const PROJECT_ENTRY_FILE = 'recommender.py'
export const PROJECT_ENTRY_CLASS = 'Recommender'

/**
 * Project file paths: relative, no `..`, at most three directories plus the
 * file name, text extensions only (contract P1).
 */
export const PROJECT_FILE_PATH_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]*(\/[A-Za-z0-9_][A-Za-z0-9_-]*){0,3}\.(py|json|txt|csv|md)$/

export const PROJECT_LIMITS = {
  filesMax: 20,
  fileMaxChars: 200_000,
  totalMaxChars: 500_000,
  /** Directories + file name in one path (`a/b/c/file.py`). */
  pathSegmentsMax: 4,
  /** Characters in one path. */
  pathMaxLength: 200,
  /** Captured print()/stderr output shown during validation. */
  outputMaxBytes: 16_384,
} as const

/** `POST /research/environments` body rules (contract P3/P5). */
export const ENVIRONMENT_LIMITS = {
  nameMinLength: 1,
  nameMaxLength: 80,
  requirementLinesMax: 40,
  requirementsMaxChars: 4_000,
} as const

/**
 * Package names refused because they only ship GPU builds (contract P3).
 * `jaxlib`/`jax` CUDA variants are matched by their `cuda` extras or version.
 */
export const GPU_PACKAGE_PREFIXES = ['nvidia-', 'cupy', 'tensorflow-gpu', 'jax-cuda'] as const

/** CPU wheels that are far larger than the default per-environment size cap; allowed but warned about. */
export const LARGE_PACKAGE_NAMES = ['torch', 'torchvision', 'torchaudio', 'tensorflow', 'tensorflow-cpu'] as const
export const RANKING_EVENT_SOURCES = ['participant', 'synthetic'] as const
export type RankingEventSource = (typeof RANKING_EVENT_SOURCES)[number]
export const RANKING_EVENT_LIMITS = {
  warningsMax: 20,
  warningMaxLength: 500,
} as const

/**
 * Result tables of `GET /research/experiments/:id/tables/:table` and exports
 * (contract C15). Shared datasets expose only `SHARED_RESEARCH_TABLES`.
 */
export const RESEARCH_TABLES = [
  'videos',
  'users',
  'interactions',
  'questionnaireResponses',
  'syntheticLlmCalls',
  'rankingEvents',
  'algorithms',
  'feedbackQuestions',
] as const
export type ResearchTableName = (typeof RESEARCH_TABLES)[number]
export const SHARED_RESEARCH_TABLES = [
  'videos',
  'users',
  'interactions',
  'questionnaireResponses',
  'algorithms',
  'feedbackQuestions',
] as const
export type SharedResearchTableName = (typeof SHARED_RESEARCH_TABLES)[number]
/** `?limit=` of the tables endpoints. */
export const TABLE_PAGE_LIMIT = { min: 1, max: 500, default: 100 } as const
export const EXPORT_FORMATS = ['csv', 'json'] as const
export type ExportFormat = (typeof EXPORT_FORMATS)[number]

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
  /** `consentText`: the study's informed-consent text (plain text; empty = no consent step). */
  consentTextMaxLength: 20_000,
  /** `completionUrl`: where a participant who finished is sent (`lib/completionUrl.ts`; empty = nowhere). */
  completionUrlMaxLength: 2_000,
  /** Raw import blobs (`MAX_*_LENGTH` in the backend schemas), 5 000 000 characters together. */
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
  algorithmIdMaxLength: 160,
  publishedAlgorithmsMax: 20,
  customAlgorithmNameMaxLength: 160,
  customFilterNameMaxLength: 160,
  /** `MAX_PYTHON_FILTER_CODE_LENGTH` in `python-filter-client.ts`. */
  pythonCodeMaxLength: 50_000,
  filterMethodsMax: 5,
  questionIdMaxLength: 120,
  questionTextMaxLength: 2_000,
  syncVersion: { min: 0, max: 1_000_000_000 },
} as const

/** `POST /research/published-algorithms` (catalog publications). */
export const PUBLISHED_ALGORITHM_LIMITS = {
  nameMaxLength: 160,
  descriptionMaxLength: 5_000,
} as const

/**
 * `PUT /research/experiments/:id/database` (API-CONTRACT.md "Saving a study"):
 * the body limit — check the serialized size before sending — and the row
 * caps of `database.videos|users|interactions` (the save's row shapes;
 * `SyncVideoRowSchema` & co. in the backend).
 */
export const SYNC_LIMITS = {
  maxBodyBytes: 32 * 1024 * 1024,
} as const

/**
 * The fields of `experiment` in `PUT …/database`, and nothing else: the
 * schema is strict (an unknown field is a 400). Server-owned draft fields —
 * `researcherId`, `syntheticRun*`, `participantCount`, `createdAt`,
 * `updatedAt`, and the sharing flags `shareData`/`shareAlgorithm` (PATCH only)
 * — are never sent. `status` only matters when the study is created.
 * `shareDataOnPublish` is the draft's "Share data" choice: the server applies
 * it to `shareData` when the study is published (from any client).
 */
export const EXPERIMENT_SAVE_FIELDS = [
  'id', 'code', 'name', 'status', 'experimentPurpose', 'trainingVideoSelection', 'trainingVideoIds',
  'participantInstructions', 'consentText', 'completionUrl', 'datasetMode', 'datasetName', 'videoIds', 'interactions', 'metadata', 'videoFormat',
  'userIds', 'participantMode', 'participantEmails', 'openRouterModel', 'syntheticPersonas', 'syntheticSystemPrompt',
  'syntheticChoicePrompt', 'syntheticDecisionPrompt', 'syntheticQuestionnairePrompt', 'algorithms',
  'publishedAlgorithms', 'algorithmAssignmentMode', 'customAlgorithmName', 'customAlgorithmCode',
  'customAlgorithmMode', 'customProjectFiles', 'customProjectEnvironmentId', 'participantLanguage',
  'preFilterMethods', 'postFilterMethods', 'customPreFilterName', 'customPreFilterCode', 'customPostFilterName',
  'customPostFilterCode', 'trainBeforeStart', 'warmupInteractions', 'warmupVideoIds', 'warmupMinWatchSeconds',
  'feedbackTypes', 'interactionDepth', 'recommendationLimit', 'endFormEnabled', 'questions', 'shareDataOnPublish',
  'syncVersion',
] as const
export type ExperimentSaveField = (typeof EXPERIMENT_SAVE_FIELDS)[number]

/** Row caps of the imported tables of a save and of the rows the tables endpoint serves. */
export const DATABASE_LIMITS = {
  maxRowsPerTable: 25_000,
  /** `experiment.questions` (one questionnaire row each). */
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

/** Participant-side payload limits (assignment, ranking, questionnaire). */
export const PARTICIPANT_LIMITS = {
  /** `participantId` of ranking requests (the id the assignment returned). */
  participantIdMaxLength: 500,
  /**
   * `externalId` of `POST …/assignment` (recruitment id, or the imported id in
   * manual mode): trimmed, like imported participant ids at most 500
   * characters (imported ids may not start or end with whitespace).
   */
  externalIdMaxLength: 500,
  /** Client-generated questionnaire `submissionId` (idempotency key). */
  submissionIdMaxLength: 120,
  profileMaxLength: 5_000,
  /** `interaction.interactionId` (client idempotency id of an event). */
  interactionIdMaxLength: 200,
  /** `interaction.textFeedback` (free-text feedback on a video). */
  textFeedbackMaxLength: 10_000,
  /** `interaction.metadata` of a participant event (JSON text); bounds what a participant's own history adds to a ranking. */
  interactionMetadataMaxLength: 4_000,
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

/**
 * `POST /research/youtube/playlist-items`: a YouTube playlist read with the
 * researcher's own YouTube Data API key (sent with that request only, never
 * stored). At most one study's worth of videos (`maxItems`) comes back.
 */
export const PLAYLIST_IMPORT_LIMITS = {
  maxItems: 25_000,
  playlistMaxLength: 2_000,
  youtubeApiKeyMaxLength: 300,
} as const

/** `GET /research/experiments/mine?limit&cursor` (contract C2). */
export const MY_EXPERIMENTS_PAGE_LIMIT = { min: 1, max: 50, default: 50 } as const

/** Participant ranking request caps (`ParticipantExperimentRankSchema`, contract C13). */
export const RANKING_LIMITS = {
  /** Candidates ranked per call (and the maximum `limit`); larger pools are sampled. */
  maxCandidates: 500,
  /** Candidate ids a client may propose in one call. */
  maxCandidateIds: 5_000,
  maxInteractions: 25_000,
  /** Rankings one participant may start per minute (one in flight at a time). */
  requestsPerMinute: 30,
} as const

/** Invitation tokens accepted by `POST /research/invitations/accept`. */
export const INVITATION_TOKEN_LENGTH = { min: 20, max: 200 } as const

/* ---------- error codes the client branches on ---------- */

export const RESEARCH_ERROR_CODES = {
  /** 409 on `PUT …/database`: syncVersion mismatch (contract C11). */
  conflict: 'CONFLICT',
  /** 409 on `PUT …/database`: the study code belongs to another experiment (contract C11). */
  codeTaken: 'CODE_TAKEN',
  /** 409 on `PUT …/database`: structural change refused after data collection started, or while a synthetic run is queued/running (contract C14). */
  experimentLocked: 'EXPERIMENT_LOCKED',
  syntheticResultsExist: 'SYNTHETIC_RESULTS_EXIST',
  validation: 'VALIDATION',
  notFound: 'NOT_FOUND',
  /** 409 on `POST /research/environments`: per-researcher environment count or bytes exhausted (contract P5). */
  environmentQuotaExceeded: 'ENVIRONMENT_QUOTA_EXCEEDED',
  /** 409 on `DELETE /research/environments/:id`: an experiment (archived ones included) still references it (contract C18). */
  environmentInUse: 'ENVIRONMENT_IN_USE',
  /** 409 on `POST /research/projects/validate`: the daily compute budget is spent (contract P5). */
  computeQuotaExceeded: 'COMPUTE_QUOTA_EXCEEDED',
  /** 409 on `POST …/questionnaire-responses`: this participant already submitted (contract C12). */
  questionnaireAlreadySubmitted: 'QUESTIONNAIRE_ALREADY_SUBMITTED',
  /** 409 on `POST …/invitations/send`: the researcher's daily invitation email cap is reached (contract C16). */
  invitationQuotaExceeded: 'INVITATION_QUOTA_EXCEEDED',
  /** 429 on `POST …/rank`: a ranking is in flight for this participant or the per-minute budget is spent (contract C13). */
  rateLimited: 'RATE_LIMITED',
  /**
   * 409 on `POST …/questionnaire-responses`: the answered question ids are not
   * the study's current questionnaire — reload the study and ask again.
   */
  questionnaireChanged: 'QUESTIONNAIRE_CHANGED',
  /** 409 on `DELETE …/synthetic-results`: a synthetic run is queued or running. */
  syntheticRunActive: 'SYNTHETIC_RUN_ACTIVE',
  /** 503 on `PUT …/database` (with Retry-After): too many large saves at once on the server; retry the same body. */
  saveBusy: 'SAVE_BUSY',
  /**
   * 409 on `POST …/interactions`: a stored interactionId was re-posted with
   * different content. A `watch_time` of the same viewing (same id, video and
   * participant) is merged instead (the larger watch time is kept), and an
   * identical re-post is an idempotent 200.
   */
  interactionConflict: 'INTERACTION_CONFLICT',
  /** 503 on `POST …/assignment` (with Retry-After): the study is being saved (a large import) right now; retry the join. */
  studyBusy: 'STUDY_BUSY',
  /**
   * 409 on the first `POST …/assignment` of a study with a consent text that
   * did not carry the participant's agreement (`consentTextHash`): show the
   * consent step. Nothing was stored.
   */
  consentRequired: 'CONSENT_REQUIRED',
  /** 409 on `POST …/assignment`: the consent text changed since the page loaded; reload the study and ask again. */
  consentChanged: 'CONSENT_CHANGED',
  /** 400 on `POST /research/youtube/playlist-items`: the YouTube key is missing, refused, restricted, or the YouTube Data API is not enabled for it. */
  youtubeKeyInvalid: 'YOUTUBE_KEY_INVALID',
  /** 404 on `POST /research/youtube/playlist-items`: no such playlist, a private one, or one the API cannot list (mixes, Watch later). */
  playlistNotFound: 'PLAYLIST_NOT_FOUND',
  /** 429 on `POST /research/youtube/playlist-items`: the key's daily YouTube quota is spent. */
  youtubeQuotaExceeded: 'YOUTUBE_QUOTA_EXCEEDED',
  /** 503 on `POST /research/youtube/playlist-items`: YouTube did not answer in time or answered unexpectedly. */
  youtubeUnavailable: 'YOUTUBE_UNAVAILABLE',
} as const

/**
 * `warnings[].code` of a successful `PUT …/database` (non-blocking).
 * `GUESSABLE_PARTICIPANT_IDS`: manual assignment with imported participant
 * ids that look short or sequential; participants claim rows by typing the
 * id, so ids must be long random identifiers.
 */
export const RESEARCH_SAVE_WARNING_CODES = {
  guessableParticipantIds: 'GUESSABLE_PARTICIPANT_IDS',
} as const

/**
 * Sandbox-executor failures the API forwards on environment builds and project
 * validation (the `*_CODE` constants in `backend/src/modules/research/environments.ts`).
 * `EXECUTOR_BUSY` (503, with Retry-After) is transient; `RUNTIME_UNVERIFIED`
 * (503, with Retry-After) means the executor has not yet proven that its
 * sandbox runtime isolates researcher code and refuses work until it has;
 * `EXECUTOR_UNAVAILABLE` (503) covers an unreachable, restarting or timed-out
 * executor; `ENV_STORAGE_FULL` (507) needs an operator or a deleted environment.
 */
export const EXECUTOR_ERROR_CODES = {
  executorBusy: 'EXECUTOR_BUSY',
  runtimeUnverified: 'RUNTIME_UNVERIFIED',
  executorUnavailable: 'EXECUTOR_UNAVAILABLE',
  envStorageFull: 'ENV_STORAGE_FULL',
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

export function isDatasetMode(value: unknown): value is DatasetMode {
  return typeof value === 'string' && (DATASET_MODES as readonly string[]).includes(value)
}

export function isVideoFormat(value: unknown): value is VideoFormat {
  return typeof value === 'string' && (VIDEO_FORMATS as readonly string[]).includes(value)
}

export function isParticipantLanguage(value: unknown): value is ParticipantLanguage {
  return typeof value === 'string' && (PARTICIPANT_LANGUAGES as readonly string[]).includes(value)
}

export function isParticipantSource(value: unknown): value is ParticipantSource {
  return typeof value === 'string' && (PARTICIPANT_SOURCES as readonly string[]).includes(value)
}

export function isCustomAlgorithmMode(value: unknown): value is CustomAlgorithmMode {
  return typeof value === 'string' && (CUSTOM_ALGORITHM_MODES as readonly string[]).includes(value)
}

export function isEnvironmentStatus(value: unknown): value is EnvironmentStatus {
  return typeof value === 'string' && (ENVIRONMENT_STATUSES as readonly string[]).includes(value)
}

export function isProjectValidationStage(value: unknown): value is ProjectValidationStage {
  return typeof value === 'string' && (PROJECT_VALIDATION_STAGES as readonly string[]).includes(value)
}
