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
import {
  PLATFORM_VIDEO_ROW_MESSAGE,
  YOUTUBE_VIDEO_ROW_MESSAGE,
  isCanonicalYouTubeRow,
  isPlatformVideoSource,
  isYouTubeSource,
  videoIdField,
  videoIdListField,
} from './video-ids.js';
import { MAX_COMPLETION_URL_LENGTH, completionUrlProblem } from './completion-url.js';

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
/** Labels of the arm rows the server derives for built-in arms (the builder's catalog names). */
export const BUILT_IN_ALGORITHM_LABELS: Record<typeof BUILT_IN_EXPERIMENT_ALGORITHM_IDS[number], string> = {
  popularity: 'Popularity baseline',
  recency: 'Recency baseline',
  'content-tags': 'Content-based tags',
  'item-knn': 'Item-item collaborative filtering',
  'epsilon-greedy': 'Exploration baseline',
  'python-http': 'Python hybrid baseline',
};
/** The single arm of a training (data collection) study. */
export const TRAINING_ARM_ID = 'data-collection';


// Raw import blobs (at most 5 000 000 characters together); the imported
// tables carry the same data in structured form.
export const MAX_VIDEO_IDS_LENGTH = 1_000_000;
export const MAX_IMPORTED_INTERACTIONS_LENGTH = 2_000_000;
export const MAX_IMPORTED_METADATA_LENGTH = 1_500_000;
export const MAX_USER_IDS_LENGTH = 500_000;
export const MINE_PAGE_LIMIT = 50;
/** Questions of the end-of-study questionnaire (`experiment.questions`). */
export const MAX_QUESTIONS = 1_000;
/** The informed-consent text of a study (`experiment.consentText`, plain text). */
export const MAX_CONSENT_TEXT_LENGTH = 20_000;
/** SHA-256 of a consent text as the participant payload carries it (64 lowercase hex characters). */
export const CONSENT_TEXT_HASH_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Body limit of `PUT …/database` (API-CONTRACT.md "Saving a study"). Sized for
 * the advertised import limits: the raw blobs above (≤ 5 M characters) plus
 * up to MAX_ROWS rows per imported table in the row shapes below (a
 * 25 000-row interaction import with its 1.5 MB CSV and 2 500 fully described
 * video rows is ~11 MB, with 25 000 such video rows ~24 MB — see
 * research-save-contract.test.ts). Fastify counts the bytes while the body
 * streams in and stops at this limit (413) before parsing; bodies over
 * LARGE_SYNC_BODY_BYTES also queue on a small per-replica gate
 * (sync-body-gate.ts), so parsing memory stays bounded.
 */
export const MAX_SYNC_BODY_BYTES = 32 * 1024 * 1024;
/** Bodies above this size go through the per-replica gate of large saves. */
export const LARGE_SYNC_BODY_BYTES = 4 * 1024 * 1024;
/** Bodies above this size (and ≤ LARGE_SYNC_BODY_BYTES) go through the per-replica gate of medium saves. */
export const MEDIUM_SYNC_BODY_BYTES = 256 * 1024;

/** Error codes research clients branch on (mirrored by the frontend contract). */
export const RESEARCH_ERROR_CODES = {
  conflict: 'CONFLICT',
  codeTaken: 'CODE_TAKEN',
  experimentLocked: 'EXPERIMENT_LOCKED',
  syntheticResultsExist: 'SYNTHETIC_RESULTS_EXIST',
  validation: 'VALIDATION',
  notFound: 'NOT_FOUND',
  // Contract C12: a participant's questionnaire is stored once.
  questionnaireAlreadySubmitted: 'QUESTIONNAIRE_ALREADY_SUBMITTED',
  // Contract C16: the researcher's daily invitation email cap.
  invitationQuotaExceeded: 'INVITATION_QUOTA_EXCEEDED',
  // Contract C13: a ranking is already in flight for the participant, or the
  // per-participant budget is spent (429 with Retry-After).
  rateLimited: 'RATE_LIMITED',
  // Python projects (contract P5).
  environmentQuotaExceeded: 'ENVIRONMENT_QUOTA_EXCEEDED',
  environmentInUse: 'ENVIRONMENT_IN_USE',
  computeQuotaExceeded: 'COMPUTE_QUOTA_EXCEEDED',
  // A questionnaire submission whose question ids no longer match the
  // study's questionnaire (409): the client reloads the study and asks again.
  questionnaireChanged: 'QUESTIONNAIRE_CHANGED',
  // `DELETE …/synthetic-results` while a synthetic run is queued or running (409).
  syntheticRunActive: 'SYNTHETIC_RUN_ACTIVE',
  // `PUT …/database`: too many large saves are being parsed on this replica
  // right now (503 with Retry-After); retry the same body.
  saveBusy: 'SAVE_BUSY',
  // `POST …/interactions`: a stored interactionId re-posted with different
  // content (a `watch_time` of the same viewing merges instead) (409).
  interactionConflict: 'INTERACTION_CONFLICT',
  // `POST …/assignment`: the study row is locked by a long save (a large
  // import) right now (503 with Retry-After); retry the same join.
  studyBusy: 'STUDY_BUSY',
  // `POST …/assignment`: the study has a consent text and this first join did
  // not carry the participant's agreement (`consentTextHash`) (409): show the
  // consent step. Nothing is written.
  consentRequired: 'CONSENT_REQUIRED',
  // `POST …/assignment`: the agreed consent text is not the study's current
  // one (409): reload the study and ask again. Nothing is written.
  consentChanged: 'CONSENT_CHANGED',
  // `POST /research/youtube/playlist-items` (the researcher's own YouTube key):
  // the key is missing or refused, or the YouTube Data API is not enabled for
  // it (400); the playlist does not exist, is private or cannot be listed
  // (mixes, Watch later) (404); the key's daily quota is spent (429); YouTube
  // did not answer in time or answered something unexpected (503).
  youtubeKeyInvalid: 'YOUTUBE_KEY_INVALID',
  playlistNotFound: 'PLAYLIST_NOT_FOUND',
  youtubeQuotaExceeded: 'YOUTUBE_QUOTA_EXCEEDED',
  youtubeUnavailable: 'YOUTUBE_UNAVAILABLE',
} as const;

/**
 * Non-blocking notes of a successful `PUT …/database` (`warnings[].code`).
 * `GUESSABLE_PARTICIPANT_IDS`: manual assignment mode and some imported
 * participant ids are short or sequential; in that mode an imported id is the
 * credential a participant types to claim the row, so ids must be unguessable.
 */
export const RESEARCH_SAVE_WARNING_CODES = {
  guessableParticipantIds: 'GUESSABLE_PARTICIPANT_IDS',
} as const;

/**
 * Where the study's videos come from: `existing` a copy of a shared dataset
 * (the rows the save sends are the study's imports), `videoIds` imported video
 * ids or URLs, `interactions` an imported interaction log, `platform` videos
 * hosted on this platform (listed by id in the draft's `videoIds`). The
 * server stores the video rows each save sends whatever the mode; the mode
 * tells the web app how to edit and present them. Native enum `DatasetMode`.
 */
export const DATASET_MODES = ['existing', 'videoIds', 'interactions', 'platform'] as const;
export type DatasetMode = typeof DATASET_MODES[number];

/** Video format participants watch. Native enum `VideoFormat`. */
export const VIDEO_FORMATS = ['long', 'short'] as const;
export type VideoFormat = typeof VIDEO_FORMATS[number];

/** Participant-facing interface languages (contract C20). */
export const PARTICIPANT_LANGUAGES = ['en', 'fr', 'nl', 'de'] as const;
export type ParticipantLanguage = typeof PARTICIPANT_LANGUAGES[number];

/**
 * `source` of the participant rows the server writes (contract C12): study
 * code, email invitation, the owner's own session, researcher import (kept
 * when a manual-mode participant claims it), synthetic persona runs, and the
 * contributions a participant kept when deleting their account
 * (`anonymized`: unlinked, never claimable or replaced by an import).
 */
export const PARTICIPANT_SOURCES = ['imported', 'open', 'invited', 'owner', 'synthetic', 'anonymized'] as const;
export type ParticipantSource = typeof PARTICIPANT_SOURCES[number];

/**
 * `source` of interaction rows: a researcher import, a participant's runtime
 * event, or a synthetic persona run. `GET …/tables/interactions?source=` and
 * interaction exports filter on it.
 */
export const INTERACTION_SOURCES = ['imported', 'runtime', 'synthetic'] as const;
export type InteractionSource = typeof INTERACTION_SOURCES[number];

/**
 * Participant identifiers: imported participant ids (`database.users[].userId`)
 * and the `externalId` a participant supplies when joining (contract C12) —
 * in manual assignment mode the second must equal the first, so both have the
 * same limit and neither may have surrounding whitespace (the join trims what
 * the participant typed; an import with surrounding whitespace is a 400).
 */
export const MAX_PARTICIPANT_ID_LENGTH = 500;
export const MAX_EXTERNAL_ID_LENGTH = MAX_PARTICIPANT_ID_LENGTH;

/**
 * `interaction.metadata` of a participant event (characters). Participant
 * events carry small JSON (phase, format, title, player duration, client
 * time); the cap bounds what a participant's own history adds to a ranking
 * request (participant-ranking.ts, OWN_HISTORY_MAX_BYTES).
 */
export const MAX_RUNTIME_INTERACTION_METADATA_LENGTH = 4_000;

/** Candidate ids a client may propose to one ranking call (contract C13); at most 500 are ranked. */
export const MAX_RANK_CANDIDATE_IDS = 5_000;

/** Owner tables served page by page and exported (contract C15). */
export const RESEARCH_TABLES = [
  'videos',
  'users',
  'interactions',
  'questionnaireResponses',
  'syntheticLlmCalls',
  'rankingEvents',
  'algorithms',
  'feedbackQuestions',
] as const;
export type ResearchTable = typeof RESEARCH_TABLES[number];
/** The subset a shared (public) dataset exposes: never LLM audit rows or ranking events. */
export const SHARED_RESEARCH_TABLES = [
  'videos',
  'users',
  'interactions',
  'questionnaireResponses',
  'algorithms',
  'feedbackQuestions',
] as const;
export type SharedResearchTable = typeof SHARED_RESEARCH_TABLES[number];
export const TABLE_PAGE_LIMIT = { min: 1, max: 500, default: 100 } as const;
export const EXPORT_FORMATS = ['csv', 'json'] as const;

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
  // Required unless `preview` (the owner ranks without being a participant).
  participantId: z.string().trim().min(1).max(500).optional(),
  // Defaults to the participant's bound arm; required for a preview.
  algorithmId: z.string().trim().min(1).max(160).optional(),
  // Omitted: every playable video the participant has not completed yet.
  // Ineligible ids and duplicates are dropped (recorded on the ranking event);
  // more than MAX_EXPERIMENT_RANK_CANDIDATES eligible ids are sampled. A
  // malformed id (the `youtube:<id>` form) is a 400, not an ineligible one.
  candidateIds: z.array(videoIdField(z.string().trim().min(1).max(500))).max(MAX_RANK_CANDIDATE_IDS).optional(),
  sourceVideoId: videoIdField(z.string().trim().min(1).max(500)).optional(),
  limit: z.number().int().min(1).max(MAX_EXPERIMENT_RANK_CANDIDATES),
  preview: z.boolean().default(false),
}).strict().superRefine((body, ctx) => {
  if (!body.preview && !body.participantId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['participantId'], message: 'Required' });
  }
  if (body.preview && !body.algorithmId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['algorithmId'], message: 'A preview ranking names the arm to preview' });
  }
});

export const SyntheticPersonaSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(160),
  description: z.string().min(1).max(5_000),
  runCount: z.number().int().min(1).max(MAX_SYNTHETIC_PERSONA_RUN_COUNT),
}).strict();

export const ExperimentQuestionSchema = z.object({
  id: z.string().min(1).max(120),
  text: z.string().max(2000),
  type: z.enum(['text', 'agreement', 'likert']),
}).strict();

/**
 * `experiment` of `PUT …/database`: the fields a researcher writes, and
 * nothing else (`.strict()`: an unknown or server-owned field is a 400).
 * Server-owned, never accepted here: the owner (`researcherId`), run state
 * (`syntheticRun*`), `participantCount`, `createdAt`/`updatedAt` (stamped by
 * the server), and the sharing flags `shareData`/`shareAlgorithm` (PATCH
 * only; a save keeps the stored values). `shareDataOnPublish` is the draft's
 * sharing choice: saved with the draft and applied to `shareData` when the
 * study is published (a PATCH to `published`, or a save creating a published
 * study). `status` is required when the save creates the experiment (draft or
 * published) and refused on a save of an existing one (the stored status is
 * kept; PATCH changes it) — checked by the route, which knows which it is.
 * `syncVersion` is the optimistic-concurrency token (0 to create).
 */
export const ExperimentDraftSchema = z.object({
  id: z.string().min(1).max(120),
  code: CanonicalCodeSchema,
  name: z.string().min(1).max(200),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  experimentPurpose: z.enum(['recommender', 'training']).default('recommender'),
  trainingVideoSelection: z.enum(['random', 'predefined']).default('random'),
  trainingVideoIds: z.string().max(100_000).default(''),
  participantInstructions: z.string().max(10_000).default(''),
  // Informed consent (plain text; "" = no consent step), shown to every
  // participant before they join; locked once data collection started.
  consentText: z.string().max(MAX_CONSENT_TEXT_LENGTH).default(''),
  // Where a participant who finished the study is sent (completion-url.ts:
  // https only, {externalId}/{participantId} placeholders); "" = nowhere.
  completionUrl: z.string().max(MAX_COMPLETION_URL_LENGTH).default(''),
  datasetMode: z.enum(DATASET_MODES),
  datasetName: z.string().max(300).default(''),
  // Raw researcher imports. Omitted on a PUT of an existing experiment: the
  // stored value is kept (listings and PATCH answers leave them out).
  videoIds: z.string().max(MAX_VIDEO_IDS_LENGTH).optional(),
  interactions: z.string().max(MAX_IMPORTED_INTERACTIONS_LENGTH).optional(),
  metadata: z.string().max(MAX_IMPORTED_METADATA_LENGTH).optional(),
  videoFormat: z.enum(VIDEO_FORMATS),
  userIds: z.string().max(MAX_USER_IDS_LENGTH).optional(),
  participantMode: z.enum(['openCode', 'emailInvites', 'synthetic']).default('openCode'),
  participantEmails: z.array(z.string().trim().toLowerCase().email().max(254)).max(250).default([]),
  openRouterModel: z.string().max(200).default(''),
  syntheticPersonas: z.array(SyntheticPersonaSchema).max(MAX_SYNTHETIC_PERSONAS).default([]),
  // Prompt templates with {{variable}} placeholders, validated below for a
  // synthetic study; "" uses the built-in default template.
  syntheticSystemPrompt: z.string().max(20_000).default(''),
  syntheticChoicePrompt: z.string().max(20_000).default(''),
  syntheticDecisionPrompt: z.string().max(20_000).default(''),
  syntheticQuestionnairePrompt: z.string().max(20_000).default(''),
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
  participantLanguage: z.enum(PARTICIPANT_LANGUAGES).default('en'),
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
  trainBeforeStart: z.boolean().default(false),
  warmupInteractions: z.number().int().min(0).max(1_000_000).default(0),
  warmupVideoIds: z.string().max(100_000).default(''),
  warmupMinWatchSeconds: z.number().int().min(1).max(3600).default(5),
  feedbackTypes: z.array(z.enum(['text', 'likeDislike', 'rating', 'implicit', 'clicks'])).default([]),
  interactionDepth: z.number().int().min(0).max(1_000_000).default(20),
  recommendationLimit: z.number().int().min(1).max(500).default(20),
  endFormEnabled: z.boolean().default(false),
  questions: z.array(ExperimentQuestionSchema).max(MAX_QUESTIONS).default([]),
  shareDataOnPublish: z.boolean().default(false),
  syncVersion: z.number().int().min(0).max(1_000_000_000),
}).strict().superRefine((experiment, ctx) => {
  const completionUrlIssue = completionUrlProblem(experiment.completionUrl);
  if (completionUrlIssue) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['completionUrl'], message: `The completion URL ${completionUrlIssue}.` });
  }
  // Question ids key the questionnaire rows and the answers.
  const questionIds = new Set<string>();
  experiment.questions.forEach((question, index) => {
    if (questionIds.has(question.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['questions', index, 'id'],
        message: `Question ids must be unique ("${question.id.slice(0, 120)}" is used twice).`,
      });
    }
    questionIds.add(question.id);
  });
  // Persona ids key the synthetic participants (synthetic-<id>-run-<n>): a
  // duplicate would merge two personas' results.
  const personaIds = new Set<string>();
  experiment.syntheticPersonas.forEach((persona, index) => {
    if (personaIds.has(persona.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['syntheticPersonas', index, 'id'],
        message: `Synthetic persona ids must be unique ("${persona.id.slice(0, 120)}" is used twice).`,
      });
    }
    personaIds.add(persona.id);
  });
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
  if (experiment.participantMode !== 'synthetic') return;
  // [kind, template, used by this study]; an empty template is the default one.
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
  for (const [kind, template, used] of prompts) {
    if (!used || !template.trim()) continue;
    for (const message of validatePromptTemplate(kind, template)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [pathByKind[kind]], message });
    }
  }
});

/** An imported participant id: 1–500 characters without surrounding whitespace (see MAX_PARTICIPANT_ID_LENGTH). */
const importedParticipantIdField = z.string().min(1).max(MAX_PARTICIPANT_ID_LENGTH)
  .refine((value) => value === value.trim(), 'Participant ids cannot start or end with whitespace');

/**
 * A video of `PUT …/database` (`database.videos[]`). The identity fields are
 * the researcher's; the enrichment fields (`description` … `enrichmentError`,
 * `playable`, and `title`, `providerUrl`, `thumbnailUrl` once enrichment wrote
 * them) are server-owned: for a video id the experiment already has, the
 * stored values are kept whatever the row says (enrichment runs in the
 * background and a builder's copy can be stale), so a client may send
 * identity fields only. They are used for new video ids (e.g. a study built
 * on a shared dataset). `inDataset` is the researcher's: false for a video
 * the study has only because its warm-up or training list names it. See
 * imported-tables.ts.
 */
export const SyncVideoRowSchema = z.object({
  videoId: videoIdField(z.string().min(1).max(500)),
  source: z.string().min(1).max(80),
  sourceId: z.string().max(1000),
  title: z.string().max(1000),
  url: z.string().max(2000),
  providerUrl: z.string().max(2000).default(''),
  thumbnailUrl: z.string().max(2000).default(''),
  datasetName: z.string().max(300).default(''),
  position: z.number().int().min(0).max(1_000_000),
  playable: z.boolean(),
  inDataset: z.boolean().default(true),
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
}).strict().superRefine((video, ctx) => {
  if (isYouTubeSource(video.source) && !isCanonicalYouTubeRow(video)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['videoId'], message: YOUTUBE_VIDEO_ROW_MESSAGE });
  }
  // Availability, enrichment and the catalog copies all key a platform row by
  // its videoId: one id, stated twice.
  if (isPlatformVideoSource(video.source) && video.sourceId !== video.videoId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sourceId'], message: PLATFORM_VIDEO_ROW_MESSAGE });
  }
});

/** An imported participant (`database.users[]`); the server stores it with `source: 'imported'`. */
export const SyncUserRowSchema = z.object({
  userId: importedParticipantIdField,
  profile: z.string().max(5000).default(''),
  algorithmId: z.string().max(160).default(''),
  assignmentSource: z.enum(['manual', 'unassigned']).default('unassigned'),
  joinedAt: z.string().max(80).default(''),
}).strict();

/** An imported interaction (`database.interactions[]`); stored with `source: 'imported'`. */
export const SyncInteractionRowSchema = z.object({
  interactionId: z.string().min(1).max(200),
  userId: z.string().max(MAX_PARTICIPANT_ID_LENGTH),
  videoId: videoIdField(z.string().max(500)),
  eventType: z.string().max(120),
  rating: z.string().max(120).default(''),
  liked: z.string().max(120).default(''),
  watchTimeMs: z.string().max(120).default(''),
  algorithmId: z.string().max(160).default(''),
  rank: z.string().max(120).default(''),
  recommendationSetId: z.string().max(240).default(''),
  recommendedVideoIds: videoIdListField(10_000).default(''),
  recommendationLatencyMs: z.string().max(120).default(''),
  textFeedback: z.string().max(10000).default(''),
  createdAt: z.string().max(80).default(''),
  metadata: z.string().max(20000).default(''),
}).strict();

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
  videoId: videoIdField(z.string().max(500)),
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

function checkUniqueIds<T>(rows: readonly T[] | undefined, key: (row: T) => string, table: string, ctx: z.RefinementCtx) {
  if (!rows) return;
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const id = key(row);
    if (seen.has(id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [table, index], message: `Duplicate id "${id.slice(0, 120)}" in ${table}` });
      return;
    }
    seen.add(id);
  }
}

/**
 * `database` of `PUT …/database`: the researcher's imports only. Every other
 * table is the server's: arm rows are derived from the configured arms,
 * questionnaire rows from `experiment.questions`, and participant, answer,
 * LLM-call and ranking rows are written by the server alone. A table left out
 * of the save of an existing experiment keeps its stored rows unchanged (so a
 * client never has to send back rows it did not change); on a new experiment
 * it starts empty.
 */
export const SyncDatabaseSchema = z.object({
  videos: z.array(SyncVideoRowSchema).max(MAX_ROWS).optional(),
  users: z.array(SyncUserRowSchema).max(MAX_ROWS).optional(),
  interactions: z.array(SyncInteractionRowSchema).max(MAX_ROWS).optional(),
}).strict().superRefine((database, ctx) => {
  checkUniqueIds(database.videos, (row) => row.videoId, 'videos', ctx);
  checkUniqueIds(database.users, (row) => row.userId, 'users', ctx);
  checkUniqueIds(database.interactions, (row) => row.interactionId, 'interactions', ctx);
});

export const SyncSchema = z.object({
  experiment: ExperimentDraftSchema,
  database: SyncDatabaseSchema,
}).strict();

export type ExperimentDraftInput = z.infer<typeof ExperimentDraftSchema>;
export type SyncVideoRowInput = z.infer<typeof SyncVideoRowSchema>;
export type SyncUserRowInput = z.infer<typeof SyncUserRowSchema>;
export type SyncInteractionRowInput = z.infer<typeof SyncInteractionRowSchema>;

/**
 * Who a participant submission is for: the study and the participantId the
 * assignment returned (contract C12). The participant row's own fields
 * (`profile`, `contactAgain`, arm, source) are set by `POST …/assignment` only;
 * sending any of them here is a 400.
 */
export const ParticipantReferenceSchema = z.object({
  experimentId: z.string().min(1).max(120),
  userId: z.string().min(1).max(MAX_PARTICIPANT_ID_LENGTH),
}).strict();

/**
 * One participant event. There is no `createdAt`: the server stamps its own
 * time (clients keep theirs in the metadata, `clientCreatedAt`), and the row
 * is strict, so sending one is a 400.
 */
export const ParticipantInteractionRowSchema = z.object({
  experimentId: z.string().min(1).max(120),
  interactionId: z.string().min(1).max(200),
  userId: z.string().max(MAX_PARTICIPANT_ID_LENGTH),
  videoId: videoIdField(z.string().max(500)),
  eventType: z.enum([
    'impression',
    'video_unavailable',
    'watch_time',
    'like_dislike',
    'rating',
    'click',
    'text_feedback',
  ]),
  rating: z.string().max(120),
  liked: z.string().max(120),
  watchTimeMs: z.string().max(120),
  algorithmId: z.string().max(160),
  rank: z.string().max(120),
  recommendationSetId: z.string().max(240),
  recommendedVideoIds: videoIdListField(10_000),
  recommendationLatencyMs: z.string().max(120),
  textFeedback: z.string().max(10000),
  source: z.literal('runtime'),
  metadata: z.string().max(MAX_RUNTIME_INTERACTION_METADATA_LENGTH),
}).strict();

export const ParticipantInteractionSchema = z.object({
  user: ParticipantReferenceSchema,
  interaction: ParticipantInteractionRowSchema,
}).strict();

// Contract C12: the participant id is derived by the server. `externalId` is
// a recruitment-platform id (open code), or, in manual assignment mode, the
// imported participant id to claim. This is the only request that writes the
// participant row's profile; omitted, it keeps the stored value on a re-join.
// The contact consent is the account's (snapshotted at the first join), never
// part of the request. `consentTextHash` is the participant's agreement to the
// study's consent text: the `consentTextHash` of the study payload they read,
// required by the first join of a study that has a consent text.
export const ParticipantAssignmentSchema = z.object({
  externalId: z.string().trim().min(1).max(MAX_EXTERNAL_ID_LENGTH).optional(),
  profile: z.string().max(5_000).optional(),
  consentTextHash: z.string().regex(CONSENT_TEXT_HASH_PATTERN, 'Expected the consent text hash of the study payload').optional(),
}).strict();

export const QuestionnaireSubmissionSchema = z.object({
  user: ParticipantReferenceSchema,
  // Client-generated idempotency key: re-posting the stored submissionId is a
  // 200, any other second submission 409 QUESTIONNAIRE_ALREADY_SUBMITTED.
  submissionId: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9._:-]+$/, 'Use letters, digits, ".", "_", ":" or "-"').optional(),
  responses: z.array(z.object({
    questionId: z.string().min(1).max(120),
    answerText: z.string().max(10_000).default(''),
    answerValue: z.number().int().min(1).max(5).nullable().optional(),
  }).strict()).min(1).max(1000),
}).strict();

export const PatchExperimentSchema = z.object({
  status: z.enum(['draft', 'published', 'archived']).optional(),
  shareData: z.boolean().optional(),
  shareAlgorithm: z.boolean().optional(),
}).strict();

export const EnrichVideosSchema = z.object({
  force: z.boolean().default(false),
  limit: z.number().int().min(1).max(MAX_ENRICHMENT_BATCH_SIZE).default(MAX_ENRICHMENT_BATCH_SIZE),
  youtubeApiKey: z.string().trim().max(300).default(''),
}).strict();

// Invitation links always use the configured PUBLIC_APP_URL, never a
// client-supplied origin.
export const SendInvitationsSchema = z.object({
  resendPending: z.boolean().default(false),
}).strict();

export const StartSyntheticRunSchema = z.object({
  openRouterApiKey: z.string().trim().max(500).default(''),
  replaceExistingResults: z.boolean().default(false),
}).strict();

export const SyntheticActivityQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

export const TableParams = z.object({
  id: z.string().min(1).max(120),
  table: z.enum(RESEARCH_TABLES),
});
export const SharedTableParams = z.object({
  id: z.string().min(1).max(120),
  table: z.enum(SHARED_RESEARCH_TABLES),
});
/** Longest sealed table cursor a client may send back (REVIEW-1B nit: it must hold any server-issued one). */
export const MAX_TABLE_CURSOR_LENGTH = 8_000;
/** `?source=` narrows the interactions table (pages and exports) to one row source. */
const InteractionSourceFilter = z.enum(INTERACTION_SOURCES).optional();
export const SOURCE_FILTER_TABLE_MESSAGE = 'Only the interactions table can be filtered by source';

export const TablePageQuery = z.object({
  limit: z.coerce.number().int().min(TABLE_PAGE_LIMIT.min).max(TABLE_PAGE_LIMIT.max).default(TABLE_PAGE_LIMIT.default),
  // Sealed keyset cursor (tables.ts). Its largest key, a questionnaire key
  // (participant id ≤ 500 + question id ≤ 120 characters), JSON-escapes a
  // control character to 6 bytes: ≈ 5 400 base64url characters at worst.
  cursor: z.string().max(MAX_TABLE_CURSOR_LENGTH).optional(),
  source: InteractionSourceFilter,
});

function checkExportQuery(query: { format: string; table?: string | undefined; source?: string | undefined }, ctx: z.RefinementCtx) {
  if (query.format === 'csv' && !query.table) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['table'], message: 'A CSV export needs a table' });
  }
  if (query.source !== undefined && query.table !== 'interactions') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['source'], message: SOURCE_FILTER_TABLE_MESSAGE });
  }
}
export const ExportQuery = z.object({
  format: z.enum(EXPORT_FORMATS),
  table: z.enum(RESEARCH_TABLES).optional(),
  source: InteractionSourceFilter,
}).superRefine(checkExportQuery);
export const SharedExportQuery = z.object({
  format: z.enum(EXPORT_FORMATS),
  table: z.enum(SHARED_RESEARCH_TABLES).optional(),
  source: InteractionSourceFilter,
}).superRefine(checkExportQuery);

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
