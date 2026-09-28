import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as contract from '../../frontend/src/lib/experimentContract.ts';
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
import { INVITATION_STATUSES } from '../src/modules/research/invitations.js';
import {
  MAX_EXPERIMENT_RANK_CANDIDATES,
  MAX_EXPERIMENT_RANK_INTERACTIONS,
  MAX_PYTHON_FILTER_CODE_LENGTH,
} from '../src/modules/research/python-filter-client.js';
import {
  AcceptInvitationSchema,
  BUILT_IN_EXPERIMENT_ALGORITHM_IDS,
  CreateEnvironmentSchema,
  DatabaseSchema,
  EnrichVideosSchema,
  ExperimentDraftSchema,
  InteractionRowSchema,
  MAX_ENVIRONMENT_ID_LENGTH,
  MAX_IMPORTED_INTERACTIONS_LENGTH,
  MAX_IMPORTED_METADATA_LENGTH,
  MAX_ROWS,
  MAX_USER_IDS_LENGTH,
  MAX_VIDEO_IDS_LENGTH,
  MINE_PAGE_LIMIT,
  PageQuery,
  ParticipantAssignmentSchema,
  ParticipantExperimentRankSchema,
  ParticipantInteractionSchema,
  QuestionnaireSubmissionSchema,
  RESEARCH_ERROR_CODES,
  RankingEventRowSchema,
  StartSyntheticRunSchema,
  SyntheticActivityQuery,
  SyntheticLlmCallRowSchema,
  UserRowSchema,
  ValidateProjectSchema,
  VideoRowSchema,
} from '../src/modules/research/schemas.js';
import {
  MAX_RANKING_EVENTS_IN_PAYLOAD,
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

// The frontend mirrors the backend Zod limits in one dependency-free module.
// This test reads the limits straight out of the schemas so any drift between
// the two sides fails CI instead of surfacing as a 400 in production.

type AnyZod = z.ZodTypeAny;

function unwrap(schema: AnyZod): AnyZod {
  let current = schema;
  for (;;) {
    if (current instanceof z.ZodDefault || current instanceof z.ZodOptional || current instanceof z.ZodNullable) {
      current = current._def.innerType as AnyZod;
      continue;
    }
    if (current instanceof z.ZodEffects) {
      current = current.innerType() as AnyZod;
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
  if (inner instanceof z.ZodString || inner instanceof z.ZodNumber) {
    const result: { min?: number; max?: number } = {};
    for (const check of inner._def.checks as Array<{ kind: string; value?: number }>) {
      if (check.kind === 'min') result.min = check.value;
      if (check.kind === 'max') result.max = check.value;
    }
    return result;
  }
  if (inner instanceof z.ZodArray) {
    return { min: inner._def.minLength?.value, max: inner._def.maxLength?.value };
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
  return schema instanceof z.ZodDefault ? schema._def.defaultValue() : undefined;
}

function regexOf(schema: AnyZod): RegExp | undefined {
  const inner = unwrap(schema);
  if (!(inner instanceof z.ZodString)) return undefined;
  return (inner._def.checks as Array<{ kind: string; regex?: RegExp }>).find((check) => check.kind === 'regex')?.regex;
}

const draft = (path: string) => field(ExperimentDraftSchema, path);

describe('frontend experiment contract mirrors the backend schemas', () => {
  it('agrees on every enumeration', () => {
    expect([...contract.EXPERIMENT_STATUSES]).toEqual(enumValues(draft('status')));
    expect([...contract.EXPERIMENT_PURPOSES]).toEqual(enumValues(draft('experimentPurpose')));
    expect([...contract.TRAINING_VIDEO_SELECTIONS]).toEqual(enumValues(draft('trainingVideoSelection')));
    expect([...contract.PARTICIPANT_MODES]).toEqual(enumValues(draft('participantMode')));
    expect([...contract.ALGORITHM_ASSIGNMENT_MODES]).toEqual(enumValues(draft('algorithmAssignmentMode')));
    expect([...contract.FEEDBACK_TYPES]).toEqual(enumValues(draft('feedbackTypes')));
    expect([...contract.QUESTION_TYPES]).toEqual(enumValues(draft('questions.[].type')));
    expect([...contract.PRE_FILTER_METHOD_IDS]).toEqual([...PYTHON_PRE_FILTER_METHODS]);
    expect([...contract.PRE_FILTER_METHOD_IDS]).toEqual(enumValues(draft('preFilterMethods')));
    expect([...contract.POST_FILTER_METHOD_IDS]).toEqual([...PYTHON_POST_FILTER_METHODS]);
    expect([...contract.POST_FILTER_METHOD_IDS]).toEqual(enumValues(draft('postFilterMethods')));
    expect([...contract.BUILT_IN_ALGORITHM_IDS]).toEqual([...BUILT_IN_EXPERIMENT_ALGORITHM_IDS]);
    expect([...contract.SYNTHETIC_RUN_STATUSES]).toEqual(enumValues(draft('syntheticRunStatus')));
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
    expect(limits.syntheticPromptVersion).toEqual(range(draft('syntheticPromptVersion')));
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
    expect(limits.participantCount).toEqual(range(draft('participantCount')));
    expect(limits.syncVersion).toEqual(range(draft('syncVersion')));
    expect(limits.timestampMaxLength).toBe(max(draft('createdAt')));
    expect(limits.timestampMaxLength).toBe(max(draft('updatedAt')));
  });

  it('agrees on the database row limits', () => {
    const limits = contract.DATABASE_LIMITS;
    expect(limits.maxRowsPerTable).toBe(MAX_ROWS);
    for (const table of ['videos', 'users', 'interactions', 'questionnaireResponses', 'syntheticLlmCalls', 'rankingEvents']) {
      expect(max(field(DatabaseSchema, table)), table).toBe(MAX_ROWS);
    }
    expect(limits.algorithmsMax).toBe(max(field(DatabaseSchema, 'algorithms')));
    expect(limits.feedbackQuestionsMax).toBe(max(field(DatabaseSchema, 'feedbackQuestions')));
    expect(limits.videoIdMaxLength).toBe(max(field(VideoRowSchema, 'videoId')));
    expect(limits.videoTitleMaxLength).toBe(max(field(VideoRowSchema, 'title')));
    expect(limits.videoUrlMaxLength).toBe(max(field(VideoRowSchema, 'url')));
    expect(limits.videoDescriptionMaxLength).toBe(max(field(VideoRowSchema, 'description')));
    expect(limits.videoTagsMaxLength).toBe(max(field(VideoRowSchema, 'tags')));
    expect(limits.videoMetadataJsonMaxLength).toBe(max(field(VideoRowSchema, 'metadataJson')));
    expect(limits.userIdMaxLength).toBe(max(field(UserRowSchema, 'userId')));
    expect(limits.userProfileMaxLength).toBe(max(field(UserRowSchema, 'profile')));
    expect(limits.interactionIdMaxLength).toBe(max(field(InteractionRowSchema, 'interactionId')));
    expect(limits.interactionTextFeedbackMaxLength).toBe(max(field(InteractionRowSchema, 'textFeedback')));
    expect(limits.interactionMetadataMaxLength).toBe(max(field(InteractionRowSchema, 'metadata')));
    expect(limits.recommendedVideoIdsMaxLength).toBe(max(field(InteractionRowSchema, 'recommendedVideoIds')));
    expect(limits.recommendationSetIdMaxLength).toBe(max(field(InteractionRowSchema, 'recommendationSetId')));
  });

  it('agrees on participant, synthetic, enrichment, paging, ranking and invitation limits', () => {
    expect(contract.PARTICIPANT_LIMITS.participantIdMaxLength).toBe(max(field(ParticipantAssignmentSchema, 'participantId')));
    expect(contract.PARTICIPANT_LIMITS.profileMaxLength).toBe(max(field(ParticipantAssignmentSchema, 'profile')));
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

    expect(contract.MY_EXPERIMENTS_PAGE_LIMIT).toEqual({
      ...range(field(PageQuery, 'limit')),
      default: defaultOf(field(PageQuery, 'limit')),
    });
    expect(contract.MY_EXPERIMENTS_PAGE_LIMIT.max).toBe(MINE_PAGE_LIMIT);

    expect(contract.RANKING_LIMITS.maxCandidates).toBe(MAX_EXPERIMENT_RANK_CANDIDATES);
    expect(contract.RANKING_LIMITS.maxCandidates).toBe(max(field(ParticipantExperimentRankSchema, 'candidateIds')));
    expect(contract.RANKING_LIMITS.maxInteractions).toBe(MAX_EXPERIMENT_RANK_INTERACTIONS);

    expect(contract.INVITATION_TOKEN_LENGTH).toEqual(range(field(AcceptInvitationSchema, 'token')));

    expect(contract.RANKING_EVENT_LIMITS).toEqual({
      warningsMax: MAX_RANKING_EVENT_WARNINGS,
      warningMaxLength: MAX_RANKING_EVENT_WARNING_LENGTH,
      ownerPayloadMax: MAX_RANKING_EVENTS_IN_PAYLOAD,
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
    expect(regexOf(record.keySchema)!.source).toBe(PROJECT_FILE_PATH_PATTERN.source);
    expect(max(record.valueSchema)).toBe(PROJECT_LIMITS.fileMaxChars);
    expect(max(draft('customProjectEnvironmentId'))).toBe(MAX_ENVIRONMENT_ID_LENGTH);

    expect(range(field(CreateEnvironmentSchema, 'name'))).toEqual({
      min: ENVIRONMENT_LIMITS.nameMinLength,
      max: ENVIRONMENT_LIMITS.nameMaxLength,
    });
    expect(max(field(CreateEnvironmentSchema, 'requirements'))).toBe(ENVIRONMENT_LIMITS.requirementsMaxChars);
    expect(max(field(ValidateProjectSchema, 'environmentId'))).toBe(MAX_ENVIRONMENT_ID_LENGTH);
    expect(regexOf((unwrap(field(ValidateProjectSchema, 'files')) as z.ZodRecord<z.ZodString, z.ZodString>).keySchema)!.source)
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
  });
});
