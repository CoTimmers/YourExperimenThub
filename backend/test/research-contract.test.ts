import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SyntheticRunStatus } from '@prisma/client';
import * as contract from '../../frontend/src/lib/experimentContract.ts';
import { BASELINE_ALGORITHMS } from '../../frontend/src/lib/experiments/catalog.ts';
import { DATABASE_TABLE_COLUMNS } from '../../frontend/src/lib/databaseTables.ts';
import { OWNER_TABLE_COLUMNS } from '../src/modules/research/tables.js';
import {
  COMPLETION_FEEDBACK_TYPES,
  IMPLICIT_WATCH_THRESHOLD_MS,
  MEDIA_DURATION_METADATA_KEY,
  MINIMUM_WATCH_THRESHOLD_MS,
  SKIP_EVENT_TYPE,
  WATCH_DURATION_CAP_RATIO,
  WATCH_DURATION_CAP_SLACK_MS,
  maxCountedSkips,
  videoPhaseComplete,
  warmupWatchRequirementMs,
  watchRequirementDurationMs,
} from '../src/modules/research/completion.js';
import { MAX_ENRICHMENT_BATCH_SIZE } from '../src/modules/research/enrichment.js';
import {
  ENVIRONMENT_LIMITS,
  ENVIRONMENT_STATUSES,
  GPU_PACKAGE_PREFIXES,
  LARGE_PACKAGE_NAMES,
} from '../src/modules/research/environment-requirements.js';
import {
  CUSTOM_ALGORITHM_MODES,
  DEFAULT_ENVIRONMENT_BASE_ID,
  PROJECT_ENTRY_CLASS,
  PROJECT_ENTRY_FILE,
  PROJECT_FILE_PATH_PATTERN,
  PROJECT_LIMITS,
  PROJECT_VALIDATION_STAGES,
} from '../src/modules/research/project-files.js';
import {
  ENV_STORAGE_FULL_CODE,
  EXECUTOR_BUSY_CODE,
  EXECUTOR_UNAVAILABLE_CODE,
  RUNTIME_UNVERIFIED_CODE,
} from '../src/modules/research/environments.js';
import { INVITATION_STATUSES } from '../src/modules/research/invitations.js';
import {
  MAX_EXPERIMENT_RANK_CANDIDATES,
  MAX_EXPERIMENT_RANK_INTERACTIONS,
  MAX_PYTHON_FILTER_CODE_LENGTH,
} from '../src/modules/research/python-filter-client.js';
import {
  AcceptInvitationSchema,
  BUILT_IN_ALGORITHM_LABELS,
  BUILT_IN_EXPERIMENT_ALGORITHM_IDS,
  CreateEnvironmentSchema,
  DATASET_MODES,
  EnrichVideosSchema,
  ExperimentDraftSchema,
  INTERACTION_SOURCES,
  MAX_ENVIRONMENT_ID_LENGTH,
  MAX_IMPORTED_INTERACTIONS_LENGTH,
  MAX_IMPORTED_METADATA_LENGTH,
  EXPORT_FORMATS,
  MAX_EXTERNAL_ID_LENGTH,
  MAX_PARTICIPANT_ID_LENGTH,
  MAX_QUESTIONS,
  MAX_RANK_CANDIDATE_IDS,
  MAX_ROWS,
  MAX_RUNTIME_INTERACTION_METADATA_LENGTH,
  MAX_SYNC_BODY_BYTES,
  MAX_USER_IDS_LENGTH,
  MAX_VIDEO_IDS_LENGTH,
  MINE_PAGE_LIMIT,
  PARTICIPANT_LANGUAGES,
  PARTICIPANT_SOURCES,
  PageQuery,
  ParticipantAssignmentSchema,
  ParticipantExperimentRankSchema,
  ParticipantInteractionSchema,
  QuestionnaireSubmissionSchema,
  RESEARCH_ERROR_CODES,
  RESEARCH_SAVE_WARNING_CODES,
  RESEARCH_TABLES,
  RankingEventRowSchema,
  SHARED_RESEARCH_TABLES,
  StartSyntheticRunSchema,
  SyncDatabaseSchema,
  SyncInteractionRowSchema,
  SyncUserRowSchema,
  SyncVideoRowSchema,
  SyntheticActivityQuery,
  SyntheticLlmCallRowSchema,
  TABLE_PAGE_LIMIT,
  TablePageQuery,
  VIDEO_FORMATS,
  ValidateProjectSchema,
} from '../src/modules/research/schemas.js';
import { NO_CANDIDATES_WARNING } from '../src/modules/research/participant-ranking.js';
import { PublishAlgorithmSchema } from '../src/modules/research/published-algorithms.js';
import { RANK_REQUESTS_PER_MINUTE } from '../src/modules/research/rank-guard.js';
import {
  MAX_RANKING_EVENT_WARNINGS,
  MAX_RANKING_EVENT_WARNING_LENGTH,
  RANKING_EVENT_SOURCES,
  RANKING_FALLBACK_REASONS,
  RANKING_OUTCOMES,
} from '../src/modules/research/ranking-events.js';
import { PYTHON_POST_FILTER_METHODS, PYTHON_PRE_FILTER_METHODS } from '../src/modules/research/shared.js';
import {
  MAX_SYNTHETIC_ESTIMATED_LLM_CALLS,
  MAX_SYNTHETIC_INTERACTIONS_PER_PARTICIPANT,
  MAX_SYNTHETIC_PERSONAS,
  MAX_SYNTHETIC_PERSONA_RUNS,
  MAX_SYNTHETIC_PERSONA_RUN_COUNT,
} from '../src/modules/research/synthetic-preconditions.js';
import { YOUTUBE_VIDEO_ID_PATTERN } from '../src/modules/research/video-ids.js';
import { PLAYLIST_IMPORT_LIMITS, PlaylistImportSchema } from '../src/modules/research/youtube-playlist.js';

// The frontend mirrors the backend Zod limits in one dependency-free module.
// This test reads the limits straight out of the schemas so any drift between
// the two sides fails CI instead of surfacing as a 400 in production.

type AnyZod = z.ZodTypeAny;

function unwrap(schema: AnyZod): AnyZod {
  let current = schema;
  for (;;) {
    if (current instanceof z.ZodDefault || current instanceof z.ZodOptional || current instanceof z.ZodNullable) {
      current = current.unwrap();
      continue;
    }
    if (current instanceof z.ZodPipe) {
      current = current.in instanceof z.ZodTransform ? current.out : current.in;
      continue;
    }
    return current;
  }
}

function shapeOf(schema: AnyZod): Record<string, AnyZod> {
  const inner = unwrap(schema);
  if (!(inner instanceof z.ZodObject)) throw new Error('expected an object schema');
  return inner.shape as Record<string, AnyZod>;
}

function field(schema: AnyZod, path: string): AnyZod {
  return path.split('.').reduce<AnyZod>((current, key) => {
    const inner = unwrap(current);
    if (inner instanceof z.ZodArray && key === '[]') return inner.element as AnyZod;
    const next = shapeOf(inner)[key];
    if (!next) throw new Error(`no field ${key} in ${path}`);
    return next;
  }, schema);
}

function enumValues(schema: AnyZod): string[] {
  const inner = unwrap(schema);
  if (inner instanceof z.ZodEnum) return [...(inner.options as string[])];
  if (inner instanceof z.ZodArray) return enumValues(inner.element as AnyZod);
  throw new Error('expected an enum schema');
}

function bounds(schema: AnyZod): { min?: number; max?: number } {
  const inner = unwrap(schema);
  if (inner instanceof z.ZodString) {
    return { min: inner.minLength ?? undefined, max: inner.maxLength ?? undefined };
  }
  if (inner instanceof z.ZodNumber) {
    return { min: inner.minValue ?? undefined, max: inner.maxValue ?? undefined };
  }
  if (inner instanceof z.ZodArray) {
    const jsonSchema = z.toJSONSchema(inner, { unrepresentable: 'any', io: 'input' });
    return { min: jsonSchema.minItems, max: jsonSchema.maxItems };
  }
  throw new Error('expected a string, number or array schema');
}

function max(schema: AnyZod): number | undefined {
  return bounds(schema).max;
}

function range(schema: AnyZod): { min: number; max: number } {
  const { min: low, max: high } = bounds(schema);
  return { min: low!, max: high! };
}

function defaultOf(schema: AnyZod): unknown {
  return schema instanceof z.ZodDefault ? schema.def.defaultValue : undefined;
}

function regexOf(schema: AnyZod): RegExp | undefined {
  const inner = unwrap(schema);
  if (!(inner instanceof z.ZodString)) return undefined;
  const jsonSchema = z.toJSONSchema(inner, { unrepresentable: 'any', io: 'input' });
  return jsonSchema.pattern ? new RegExp(jsonSchema.pattern) : undefined;
}

const draft = (path: string) => field(ExperimentDraftSchema, path);

describe('frontend experiment contract mirrors the backend schemas', () => {
  it('agrees on every enumeration', () => {
    expect([...contract.EXPERIMENT_STATUSES]).toEqual(enumValues(draft('status')));
    expect([...contract.EXPERIMENT_PURPOSES]).toEqual(enumValues(draft('experimentPurpose')));
    expect([...contract.TRAINING_VIDEO_SELECTIONS]).toEqual(enumValues(draft('trainingVideoSelection')));
    expect([...contract.PARTICIPANT_MODES]).toEqual(enumValues(draft('participantMode')));
    expect([...contract.DATASET_MODES]).toEqual([...DATASET_MODES]);
    expect([...contract.DATASET_MODES]).toEqual(enumValues(draft('datasetMode')));
    expect([...contract.VIDEO_FORMATS]).toEqual([...VIDEO_FORMATS]);
    expect([...contract.VIDEO_FORMATS]).toEqual(enumValues(draft('videoFormat')));
    expect([...contract.ALGORITHM_ASSIGNMENT_MODES]).toEqual(enumValues(draft('algorithmAssignmentMode')));
    expect([...contract.FEEDBACK_TYPES]).toEqual(enumValues(draft('feedbackTypes')));
    expect([...contract.QUESTION_TYPES]).toEqual(enumValues(draft('questions.[].type')));
    expect([...contract.PRE_FILTER_METHOD_IDS]).toEqual([...PYTHON_PRE_FILTER_METHODS]);
    expect([...contract.PRE_FILTER_METHOD_IDS]).toEqual(enumValues(draft('preFilterMethods')));
    expect([...contract.POST_FILTER_METHOD_IDS]).toEqual([...PYTHON_POST_FILTER_METHODS]);
    expect([...contract.POST_FILTER_METHOD_IDS]).toEqual(enumValues(draft('postFilterMethods')));
    expect([...contract.BUILT_IN_ALGORITHM_IDS]).toEqual([...BUILT_IN_EXPERIMENT_ALGORITHM_IDS]);
    // Run state is server-owned (not part of a save): the database enum.
    expect([...contract.SYNTHETIC_RUN_STATUSES]).toEqual(Object.values(SyntheticRunStatus));
    expect([...contract.SYNTHETIC_CALL_TYPES]).toEqual(enumValues(field(SyntheticLlmCallRowSchema, 'callType')));
    expect([...contract.SYNTHETIC_CALL_PHASES]).toEqual(enumValues(field(SyntheticLlmCallRowSchema, 'phase')));
    expect([...contract.SYNTHETIC_CALL_STATUSES]).toEqual(enumValues(field(SyntheticLlmCallRowSchema, 'status')));
    expect([...contract.SYNTHETIC_CALL_RESULT_STATUSES]).toEqual(enumValues(field(SyntheticLlmCallRowSchema, 'resultStatus')));
    expect([...contract.PARTICIPANT_INTERACTION_EVENT_TYPES]).toEqual(
      enumValues(field(ParticipantInteractionSchema, 'interaction.eventType')),
    );
    expect([...contract.INVITATION_STATUSES]).toEqual([...INVITATION_STATUSES]);
    expect([...contract.RANKING_OUTCOMES]).toEqual([...RANKING_OUTCOMES]);
    expect([...contract.RANKING_OUTCOMES]).toEqual(enumValues(field(RankingEventRowSchema, 'outcome')));
    expect([...contract.RANKING_REASONS]).toEqual([...RANKING_FALLBACK_REASONS]);
    expect([...contract.RANKING_REASONS]).toEqual(enumValues(field(RankingEventRowSchema, 'reason')));
    expect([...contract.RANKING_EVENT_SOURCES]).toEqual([...RANKING_EVENT_SOURCES]);
    expect([...contract.RANKING_EVENT_SOURCES]).toEqual(enumValues(field(RankingEventRowSchema, 'source')));
    // Assignment sources are free-form strings server-side; every value the
    // server emits must be known to the client.
    for (const source of ['manual', 'roundRobin', 'single']) {
      expect(contract.ALGORITHM_ASSIGNMENT_SOURCES).toContain(source);
    }
    // Contract C12: participant row sources the server writes.
    expect([...contract.PARTICIPANT_SOURCES]).toEqual([...PARTICIPANT_SOURCES]);
    // Contract C20: the participant interface language.
    expect([...contract.PARTICIPANT_LANGUAGES]).toEqual([...PARTICIPANT_LANGUAGES]);
    expect([...contract.PARTICIPANT_LANGUAGES]).toEqual(enumValues(draft('participantLanguage')));
    expect(defaultOf(draft('participantLanguage'))).toBe(contract.DEFAULT_PARTICIPANT_LANGUAGE);
    // Contract C15: tables and export formats.
    expect([...contract.RESEARCH_TABLES]).toEqual([...RESEARCH_TABLES]);
    expect([...contract.SHARED_RESEARCH_TABLES]).toEqual([...SHARED_RESEARCH_TABLES]);
    expect([...contract.EXPORT_FORMATS]).toEqual([...EXPORT_FORMATS]);
    // `?source=` of the interactions table and its exports.
    expect([...contract.INTERACTION_SOURCES]).toEqual([...INTERACTION_SOURCES]);
    expect([...contract.INTERACTION_SOURCES]).toEqual(enumValues(field(TablePageQuery, 'source')));
  });

  it('agrees on the video id form and the participant reference of submissions', () => {
    // One canonical video id (API-CONTRACT.md "Video ids").
    expect(contract.YOUTUBE_VIDEO_ID_PATTERN.source).toBe(YOUTUBE_VIDEO_ID_PATTERN.source);
    // Contract C12: submissions name the participant only; row fields belong to the assignment.
    for (const schema of [ParticipantInteractionSchema, QuestionnaireSubmissionSchema]) {
      expect(Object.keys(shapeOf(field(schema, 'user')))).toEqual([...contract.PARTICIPANT_REFERENCE_FIELDS]);
      expect(max(field(schema, 'user.userId'))).toBe(contract.PARTICIPANT_LIMITS.participantIdMaxLength);
      expect(max(field(schema, 'user.experimentId'))).toBe(contract.EXPERIMENT_LIMITS.idMaxLength);
    }
  });

  it('agrees on the completion rule (API-CONTRACT.md "Completion")', () => {
    expect(contract.STUDY_COMPLETION).toEqual({
      implicitWatchThresholdMs: IMPLICIT_WATCH_THRESHOLD_MS,
      minimumWatchThresholdMs: MINIMUM_WATCH_THRESHOLD_MS,
      durationCapRatio: WATCH_DURATION_CAP_RATIO,
      durationCapSlackMs: WATCH_DURATION_CAP_SLACK_MS,
      mediaDurationMetadataKey: MEDIA_DURATION_METADATA_KEY,
      skipEventType: SKIP_EVENT_TYPE,
    });
    // Every configurable feedback type is a completion step.
    expect([...COMPLETION_FEEDBACK_TYPES].sort()).toEqual([...contract.FEEDBACK_TYPES].sort());
  });

  it('agrees on the completion rule functions, not only on their constants', () => {
    // Video phase target: max(1, depth), lowered only when nothing else is
    // left, by at most max(1, floor(depth / 4)) reported skips.
    for (const completedVideoCount of [0, 1, 2, 3, 5]) {
      for (const skippedVideoCount of [0, 1, 2, 3, 6]) {
        for (const interactionDepth of [0, 1, 2, 4, 8, 20]) {
          for (const remainingVideoCount of [0, 1, 2, 3, 10]) {
            const input = { completedVideoCount, skippedVideoCount, interactionDepth, remainingVideoCount };
            expect(contract.studyVideoPhaseComplete(input), JSON.stringify(input)).toBe(videoPhaseComplete(input));
          }
        }
        expect(contract.studyMaxCountedSkips(completedVideoCount * 4)).toBe(maxCountedSkips(completedVideoCount * 4));
      }
    }
    // Warm-up watch requirement: the larger of the warm-up time and `implicit`.
    for (const seconds of [1, 2, 5, 3_600]) {
      for (const feedbackTypes of [[], ['implicit'], ['rating'], ['rating', 'implicit']]) {
        expect(contract.warmupWatchRequirementMs(seconds, feedbackTypes)).toBe(warmupWatchRequirementMs(seconds, feedbackTypes));
      }
    }
    // Duration precedence: the dataset duration, else the player's.
    for (const dataset of [0, 1, 600]) {
      for (const player of [null, undefined, 0, 1_000, 5_500.5, Number.NaN]) {
        expect(contract.watchRequirementDurationMs(dataset, player)).toBe(watchRequirementDurationMs(dataset, player));
      }
    }
  });

  it('agrees on the no-candidates ranking warning', () => {
    expect(contract.RANKING_NO_CANDIDATES_WARNING).toBe(NO_CANDIDATES_WARNING);
  });

  it('agrees on the arm labels the server derives for built-in arms', () => {
    expect(Object.fromEntries(BASELINE_ALGORITHMS.map((algorithm) => [algorithm.id, algorithm.label])))
      .toEqual(BUILT_IN_ALGORITHM_LABELS);
  });

  it('agrees on the catalog publication limits', () => {
    const body = (name: string, description: string) => ({ name, description, source: 'def score_candidate(candidate, context):\n    return 1' });
    const limits = contract.PUBLISHED_ALGORITHM_LIMITS;
    expect(PublishAlgorithmSchema.safeParse(body('n'.repeat(limits.nameMaxLength), 'd'.repeat(limits.descriptionMaxLength))).success).toBe(true);
    expect(PublishAlgorithmSchema.safeParse(body('n'.repeat(limits.nameMaxLength + 1), '')).success).toBe(false);
    expect(PublishAlgorithmSchema.safeParse(body('name', 'd'.repeat(limits.descriptionMaxLength + 1))).success).toBe(false);
  });

  it('agrees on the study code rules', () => {
    expect(contract.EXPERIMENT_CODE_PATTERN.source).toBe(regexOf(draft('code'))!.source);
    expect(contract.EXPERIMENT_CODE_MAX_LENGTH).toBe(max(draft('code')));
  });

  it('agrees on the experiment draft limits', () => {
    const limits = contract.EXPERIMENT_LIMITS;
    expect(limits.idMaxLength).toBe(max(draft('id')));
    expect(limits.nameMaxLength).toBe(max(draft('name')));
    expect(limits.datasetNameMaxLength).toBe(max(draft('datasetName')));
    expect(limits.participantInstructionsMaxLength).toBe(max(draft('participantInstructions')));
    expect(limits.completionUrlMaxLength).toBe(max(draft('completionUrl')));
    expect(limits.videoIdsMaxLength).toBe(MAX_VIDEO_IDS_LENGTH);
    expect(limits.videoIdsMaxLength).toBe(max(draft('videoIds')));
    expect(limits.importedInteractionsMaxLength).toBe(MAX_IMPORTED_INTERACTIONS_LENGTH);
    expect(limits.importedInteractionsMaxLength).toBe(max(draft('interactions')));
    expect(limits.importedMetadataMaxLength).toBe(MAX_IMPORTED_METADATA_LENGTH);
    expect(limits.importedMetadataMaxLength).toBe(max(draft('metadata')));
    expect(limits.userIdsMaxLength).toBe(MAX_USER_IDS_LENGTH);
    expect(limits.userIdsMaxLength).toBe(max(draft('userIds')));
    expect(limits.trainingVideoIdsMaxLength).toBe(max(draft('trainingVideoIds')));
    expect(limits.warmupVideoIdsMaxLength).toBe(max(draft('warmupVideoIds')));
    expect(limits.warmupMinWatchSeconds).toEqual(range(draft('warmupMinWatchSeconds')));
    expect(limits.warmupInteractions).toEqual(range(draft('warmupInteractions')));
    expect(limits.interactionDepth).toEqual(range(draft('interactionDepth')));
    expect(limits.recommendationLimit).toEqual(range(draft('recommendationLimit')));
    expect(limits.participantEmailsMax).toBe(max(draft('participantEmails')));
    expect(limits.participantEmailMaxLength).toBe(max(draft('participantEmails.[]')));
    expect(limits.openRouterModelMaxLength).toBe(max(draft('openRouterModel')));
    expect(limits.syntheticPersonasMax).toBe(MAX_SYNTHETIC_PERSONAS);
    expect(limits.syntheticPersonasMax).toBe(max(draft('syntheticPersonas')));
    expect(limits.syntheticPersonaNameMaxLength).toBe(max(draft('syntheticPersonas.[].name')));
    expect(limits.syntheticPersonaDescriptionMaxLength).toBe(max(draft('syntheticPersonas.[].description')));
    expect(limits.syntheticPersonaRunCount).toEqual(range(draft('syntheticPersonas.[].runCount')));
    expect(limits.syntheticPersonaRunCount.max).toBe(MAX_SYNTHETIC_PERSONA_RUN_COUNT);
    for (const prompt of ['syntheticSystemPrompt', 'syntheticChoicePrompt', 'syntheticDecisionPrompt', 'syntheticQuestionnairePrompt']) {
      expect(limits.syntheticPromptMaxLength, prompt).toBe(max(draft(prompt)));
    }
    expect(limits.algorithmIdMaxLength).toBe(max(draft('algorithms.[]')));
    expect(limits.publishedAlgorithmsMax).toBe(max(draft('publishedAlgorithms')));
    expect(limits.customAlgorithmNameMaxLength).toBe(max(draft('customAlgorithmName')));
    expect(limits.customFilterNameMaxLength).toBe(max(draft('customPreFilterName')));
    expect(limits.customFilterNameMaxLength).toBe(max(draft('customPostFilterName')));
    expect(limits.pythonCodeMaxLength).toBe(MAX_PYTHON_FILTER_CODE_LENGTH);
    for (const code of ['customAlgorithmCode', 'customPreFilterCode', 'customPostFilterCode']) {
      expect(limits.pythonCodeMaxLength, code).toBe(max(draft(code)));
    }
    expect(limits.filterMethodsMax).toBe(max(draft('preFilterMethods')));
    expect(limits.filterMethodsMax).toBe(max(draft('postFilterMethods')));
    expect(limits.questionIdMaxLength).toBe(max(draft('questions.[].id')));
    expect(limits.questionTextMaxLength).toBe(max(draft('questions.[].text')));
    expect(limits.syncVersion).toEqual(range(draft('syncVersion')));
  });

  it('accepts only the writable draft fields on a save (strict schema)', () => {
    const shape = Object.keys(shapeOf(ExperimentDraftSchema));
    for (const serverOwned of [
      'researcherId', 'syntheticRunStatus', 'syntheticRunCompleted', 'syntheticRunTotal', 'syntheticRunError',
      'participantCount', 'createdAt', 'updatedAt', 'shareData', 'shareAlgorithm',
    ]) {
      expect(shape, serverOwned).not.toContain(serverOwned);
    }
    // The client sends exactly these fields (EXPERIMENT_SAVE_FIELDS).
    expect([...contract.EXPERIMENT_SAVE_FIELDS]).toEqual(shape);
    expect(contract.SYNC_LIMITS.maxBodyBytes).toBe(MAX_SYNC_BODY_BYTES);
    expect(contract.RESEARCH_SAVE_WARNING_CODES).toEqual(RESEARCH_SAVE_WARNING_CODES);
  });

  it('shows every column of the owner table rows in the table viewer', () => {
    // The viewer may order columns for reading; it leaves out only metadataJson (the summaries' big JSON).
    for (const table of RESEARCH_TABLES) {
      expect([...DATABASE_TABLE_COLUMNS[table]].sort(), table)
        .toEqual(OWNER_TABLE_COLUMNS[table].filter((column) => column !== 'metadataJson').sort());
    }
  });

  it('agrees on the database row limits', () => {
    const limits = contract.DATABASE_LIMITS;
    expect(limits.maxRowsPerTable).toBe(MAX_ROWS);
    for (const table of ['videos', 'users', 'interactions']) {
      expect(max(field(SyncDatabaseSchema, table)), table).toBe(MAX_ROWS);
    }
    expect(Object.keys(shapeOf(SyncDatabaseSchema))).toEqual(['videos', 'users', 'interactions']);
    expect(limits.feedbackQuestionsMax).toBe(MAX_QUESTIONS);
    expect(limits.feedbackQuestionsMax).toBe(max(draft('questions')));
    expect(limits.videoIdMaxLength).toBe(max(field(SyncVideoRowSchema, 'videoId')));
    expect(limits.videoTitleMaxLength).toBe(max(field(SyncVideoRowSchema, 'title')));
    expect(limits.videoUrlMaxLength).toBe(max(field(SyncVideoRowSchema, 'url')));
    expect(limits.videoDescriptionMaxLength).toBe(max(field(SyncVideoRowSchema, 'description')));
    expect(limits.videoTagsMaxLength).toBe(max(field(SyncVideoRowSchema, 'tags')));
    expect(limits.videoMetadataJsonMaxLength).toBe(max(field(SyncVideoRowSchema, 'metadataJson')));
    expect(limits.userIdMaxLength).toBe(MAX_PARTICIPANT_ID_LENGTH);
    expect(limits.userIdMaxLength).toBe(max(field(SyncUserRowSchema, 'userId')));
    expect(limits.userProfileMaxLength).toBe(max(field(SyncUserRowSchema, 'profile')));
    expect(limits.interactionIdMaxLength).toBe(max(field(SyncInteractionRowSchema, 'interactionId')));
    expect(limits.interactionTextFeedbackMaxLength).toBe(max(field(SyncInteractionRowSchema, 'textFeedback')));
    expect(limits.interactionMetadataMaxLength).toBe(max(field(SyncInteractionRowSchema, 'metadata')));
    expect(limits.recommendedVideoIdsMaxLength).toBe(max(field(SyncInteractionRowSchema, 'recommendedVideoIds')));
    expect(limits.recommendationSetIdMaxLength).toBe(max(field(SyncInteractionRowSchema, 'recommendationSetId')));
  });

  it('agrees on participant, synthetic, enrichment, paging, ranking and invitation limits', () => {
    expect(contract.PARTICIPANT_LIMITS.participantIdMaxLength).toBe(max(field(ParticipantExperimentRankSchema, 'participantId')));
    expect(contract.PARTICIPANT_LIMITS.externalIdMaxLength).toBe(MAX_EXTERNAL_ID_LENGTH);
    expect(contract.PARTICIPANT_LIMITS.externalIdMaxLength).toBe(max(field(ParticipantAssignmentSchema, 'externalId')));
    // A manual-mode claim types an imported id: the same limit.
    expect(contract.PARTICIPANT_LIMITS.externalIdMaxLength).toBe(contract.DATABASE_LIMITS.userIdMaxLength);
    expect(contract.PARTICIPANT_LIMITS.submissionIdMaxLength).toBe(max(field(QuestionnaireSubmissionSchema, 'submissionId')));
    expect(contract.PARTICIPANT_LIMITS.profileMaxLength).toBe(max(field(ParticipantAssignmentSchema, 'profile')));
    expect(contract.PARTICIPANT_LIMITS.interactionIdMaxLength).toBe(max(field(ParticipantInteractionSchema, 'interaction.interactionId')));
    expect(contract.PARTICIPANT_LIMITS.textFeedbackMaxLength).toBe(max(field(ParticipantInteractionSchema, 'interaction.textFeedback')));
    expect(contract.PARTICIPANT_LIMITS.interactionMetadataMaxLength).toBe(max(field(ParticipantInteractionSchema, 'interaction.metadata')));
    expect(contract.PARTICIPANT_LIMITS.interactionMetadataMaxLength).toBe(MAX_RUNTIME_INTERACTION_METADATA_LENGTH);
    expect(contract.PARTICIPANT_LIMITS.questionnaireResponsesMax).toBe(max(field(QuestionnaireSubmissionSchema, 'responses')));
    expect(contract.PARTICIPANT_LIMITS.questionnaireAnswerTextMaxLength)
      .toBe(max(field(QuestionnaireSubmissionSchema, 'responses.[].answerText')));
    expect(contract.PARTICIPANT_LIMITS.questionnaireAnswerValue)
      .toEqual(range(field(QuestionnaireSubmissionSchema, 'responses.[].answerValue')));

    expect(contract.SYNTHETIC_LIMITS.maxEstimatedLlmCalls).toBe(MAX_SYNTHETIC_ESTIMATED_LLM_CALLS);
    expect(contract.SYNTHETIC_LIMITS.maxInteractionsPerParticipant).toBe(MAX_SYNTHETIC_INTERACTIONS_PER_PARTICIPANT);
    expect(contract.SYNTHETIC_LIMITS.maxTotalPersonaRuns).toBe(MAX_SYNTHETIC_PERSONA_RUNS);
    expect(contract.SYNTHETIC_LIMITS.openRouterApiKeyMaxLength).toBe(max(field(StartSyntheticRunSchema, 'openRouterApiKey')));
    expect(contract.SYNTHETIC_LIMITS.activityLimit).toEqual({
      ...range(field(SyntheticActivityQuery, 'limit')),
      default: defaultOf(field(SyntheticActivityQuery, 'limit')),
    });

    expect(contract.ENRICHMENT_LIMITS.batchLimit).toEqual({
      ...range(field(EnrichVideosSchema, 'limit')),
      default: defaultOf(field(EnrichVideosSchema, 'limit')),
    });
    expect(contract.ENRICHMENT_LIMITS.batchLimit.max).toBe(MAX_ENRICHMENT_BATCH_SIZE);
    expect(contract.ENRICHMENT_LIMITS.youtubeApiKeyMaxLength).toBe(max(field(EnrichVideosSchema, 'youtubeApiKey')));
    // YouTube playlist import: one study's worth of videos at most, the enrichment key bound.
    expect(contract.PLAYLIST_IMPORT_LIMITS).toEqual(PLAYLIST_IMPORT_LIMITS);
    expect(PLAYLIST_IMPORT_LIMITS.maxItems).toBe(MAX_ROWS);
    expect(max(field(PlaylistImportSchema, 'playlist'))).toBe(PLAYLIST_IMPORT_LIMITS.playlistMaxLength);
    expect(max(field(PlaylistImportSchema, 'youtubeApiKey'))).toBe(PLAYLIST_IMPORT_LIMITS.youtubeApiKeyMaxLength);
    expect(PLAYLIST_IMPORT_LIMITS.youtubeApiKeyMaxLength).toBe(contract.ENRICHMENT_LIMITS.youtubeApiKeyMaxLength);

    expect(contract.MY_EXPERIMENTS_PAGE_LIMIT).toEqual({
      ...range(field(PageQuery, 'limit')),
      default: defaultOf(field(PageQuery, 'limit')),
    });
    expect(contract.MY_EXPERIMENTS_PAGE_LIMIT.max).toBe(MINE_PAGE_LIMIT);

    expect(contract.RANKING_LIMITS.maxCandidates).toBe(MAX_EXPERIMENT_RANK_CANDIDATES);
    expect(contract.RANKING_LIMITS.maxCandidates).toBe(max(field(ParticipantExperimentRankSchema, 'limit')));
    expect(contract.RANKING_LIMITS.maxCandidateIds).toBe(MAX_RANK_CANDIDATE_IDS);
    expect(contract.RANKING_LIMITS.maxCandidateIds).toBe(max(field(ParticipantExperimentRankSchema, 'candidateIds')));
    expect(contract.RANKING_LIMITS.maxInteractions).toBe(MAX_EXPERIMENT_RANK_INTERACTIONS);
    expect(contract.RANKING_LIMITS.requestsPerMinute).toBe(RANK_REQUESTS_PER_MINUTE);

    expect(contract.TABLE_PAGE_LIMIT).toEqual(TABLE_PAGE_LIMIT);
    expect(contract.TABLE_PAGE_LIMIT).toEqual({
      ...range(field(TablePageQuery, 'limit')),
      default: defaultOf(field(TablePageQuery, 'limit')),
    });

    expect(contract.INVITATION_TOKEN_LENGTH).toEqual(range(field(AcceptInvitationSchema, 'token')));

    expect(contract.RANKING_EVENT_LIMITS).toEqual({
      warningsMax: MAX_RANKING_EVENT_WARNINGS,
      warningMaxLength: MAX_RANKING_EVENT_WARNING_LENGTH,
    });
  });

  it('agrees on the Python project and environment contract (P1, P3, P5)', () => {
    expect([...contract.CUSTOM_ALGORITHM_MODES]).toEqual([...CUSTOM_ALGORITHM_MODES]);
    expect([...contract.CUSTOM_ALGORITHM_MODES]).toEqual(enumValues(draft('customAlgorithmMode')));
    expect(defaultOf(draft('customAlgorithmMode'))).toBe('function');
    expect(defaultOf(draft('customProjectFiles'))).toEqual({});
    expect(defaultOf(draft('customProjectEnvironmentId'))).toBe('');
    expect([...contract.ENVIRONMENT_STATUSES]).toEqual([...ENVIRONMENT_STATUSES]);
    expect([...contract.PROJECT_VALIDATION_STAGES]).toEqual([...PROJECT_VALIDATION_STAGES]);
    expect(contract.DEFAULT_ENVIRONMENT_BASE_ID).toBe(DEFAULT_ENVIRONMENT_BASE_ID);
    expect(contract.PROJECT_ENTRY_FILE).toBe(PROJECT_ENTRY_FILE);
    expect(contract.PROJECT_ENTRY_CLASS).toBe(PROJECT_ENTRY_CLASS);
    expect(contract.PROJECT_FILE_PATH_PATTERN.source).toBe(PROJECT_FILE_PATH_PATTERN.source);
    expect(contract.PROJECT_LIMITS).toEqual(PROJECT_LIMITS);
    expect(contract.ENVIRONMENT_LIMITS).toEqual(ENVIRONMENT_LIMITS);
    expect([...contract.GPU_PACKAGE_PREFIXES]).toEqual([...GPU_PACKAGE_PREFIXES]);
    expect([...contract.LARGE_PACKAGE_NAMES]).toEqual([...LARGE_PACKAGE_NAMES]);

    // The draft schema enforces the same file rules.
    const files = unwrap(draft('customProjectFiles'));
    expect(files).toBeInstanceOf(z.ZodRecord);
    const record = files as z.ZodRecord<z.ZodString, z.ZodString>;
    expect(regexOf(record.keyType)!.source).toBe(PROJECT_FILE_PATH_PATTERN.source);
    expect(max(record.valueType)).toBe(PROJECT_LIMITS.fileMaxChars);
    expect(max(draft('customProjectEnvironmentId'))).toBe(MAX_ENVIRONMENT_ID_LENGTH);

    expect(range(field(CreateEnvironmentSchema, 'name'))).toEqual({
      min: ENVIRONMENT_LIMITS.nameMinLength,
      max: ENVIRONMENT_LIMITS.nameMaxLength,
    });
    expect(max(field(CreateEnvironmentSchema, 'requirements'))).toBe(ENVIRONMENT_LIMITS.requirementsMaxChars);
    expect(max(field(ValidateProjectSchema, 'environmentId'))).toBe(MAX_ENVIRONMENT_ID_LENGTH);
    expect(regexOf((unwrap(field(ValidateProjectSchema, 'files')) as z.ZodRecord<z.ZodString, z.ZodString>).keyType)!.source)
      .toBe(PROJECT_FILE_PATH_PATTERN.source);
  });

  it('agrees on the error codes clients branch on', () => {
    const frontend = contract.RESEARCH_ERROR_CODES as Record<string, string>;
    const backend = RESEARCH_ERROR_CODES as Record<string, string>;
    for (const [key, value] of Object.entries(frontend)) {
      expect(backend[key], `frontend RESEARCH_ERROR_CODES.${key}`).toBe(value);
    }
    for (const key of Object.keys(backend)) {
      expect(frontend, `frontend RESEARCH_ERROR_CODES is missing "${key}" (= ${backend[key]})`).toHaveProperty(key);
    }
    // Sandbox-executor failures the API forwards on environment builds and project validation.
    expect(contract.EXECUTOR_ERROR_CODES).toEqual({
      executorBusy: EXECUTOR_BUSY_CODE,
      runtimeUnverified: RUNTIME_UNVERIFIED_CODE,
      executorUnavailable: EXECUTOR_UNAVAILABLE_CODE,
      envStorageFull: ENV_STORAGE_FULL_CODE,
    });
  });
});
