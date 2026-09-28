/*
 * Public surface of the research experiment library. The implementation lives
 * in ./experiments/*; this barrel keeps `../lib/experiments.ts` imports stable.
 * Enumerations and limits are mirrored from the backend in experimentContract.ts
 * and re-exported through ./experiments/types.ts.
 */
export type {
  AlgorithmAssignmentMode,
  AlgorithmAssignmentSource,
  CustomAlgorithmMode,
  DatasetMode,
  ExperimentAlgorithmRow,
  ExperimentDatabase,
  ExperimentDisplayVideoItem,
  ExperimentDraft,
  ExperimentFeedbackQuestionRow,
  ExperimentInteractionRow,
  ExperimentParticipantAssignment,
  ExperimentPurpose,
  ExperimentQuestionnaireAnswerInput,
  ExperimentQuestionnaireResponseRow,
  ExperimentRankingEventRow,
  ExperimentRecommendationCandidate,
  ExperimentStatus,
  ExperimentSyntheticLlmCallRow,
  ExperimentTableName,
  ExperimentUserRow,
  ExperimentVideoRow,
  ExperimentVideoSource,
  ExternalVideoItem,
  ExternalVideoSource,
  FeedbackQuestion,
  FeedbackType,
  ParticipantMode,
  PostFilterMethod,
  PreFilterMethod,
  QuestionType,
  RecommendationVideoInput,
  RecordExperimentInteractionInput,
  SyntheticPersona,
  SyntheticRunStatus,
  TrainingVideoSelection,
  VideoEnrichmentProgress,
  VideoEnrichmentSummary,
  VideoFormat,
} from './experiments/types.ts'
export { BASELINE_ALGORITHMS, FEEDBACK_OPTIONS, POST_FILTER_METHODS, PRE_FILTER_METHODS } from './experiments/catalog.ts'
export { createExperimentCode, createId } from './experiments/codes.ts'
export { isExperimentDraft } from './experiments/drafts.ts'
export {
  completedExperimentVideoCount,
  experimentQuestionnaireSessionKey,
  experimentVideoPhaseSessionKey,
  findExperimentByCode,
  invitedParticipantId,
  loadExperiments,
  loadPublishedExperiments,
  markExperimentVideoComplete,
  saveExperiments,
  saveInvitedParticipantId,
} from './experiments/storage.ts'
export {
  experimentTrainingVideoIds,
  experimentWarmupVideoIds,
  extractYouTubeId,
  parseExternalVideoIds,
  safeExternalStreamUrl,
  youtubeEmbedUrl,
} from './experiments/videoSources.ts'
export {
  INTERACTION_IMPORT_TEMPLATE,
  countNonEmptyLines,
  csvToVideoLines,
  parseCsv,
  parseInteractionRows,
  recordsToCsv,
  validateInteractionImport,
  type InteractionImportValidation,
} from './experiments/csv.ts'
export {
  effectiveAlgorithmAssignmentMode,
  experimentAlgorithmIds,
  publishedAlgorithmArmId,
  validateManualAlgorithmAssignments,
  type ManualAssignmentValidation,
} from './experiments/algorithms.ts'
export {
  buildExperimentDatabase,
  existingDatasetVideoItems,
  experimentDatabaseJson,
  experimentTableRows,
  hydrateExternalVideoItemsFromDatabase,
  isExperimentDatabase,
  loadExperimentDatabase,
  normalizeExperimentDatabase,
  saveExperimentDatabase,
} from './experiments/database.ts'
export {
  ExperimentSyncConflictError,
  deleteExperiment,
  enrichExperimentVideosFromBackend,
  loadExperimentDatabaseFromBackend,
  loadExperimentsFromBackend,
  loadOwnedExperimentByCodeFromBackend,
  loadOwnedExperimentFromBackend,
  loadPublishedExperimentByCodeFromBackend,
  reconcileExperiments,
  syncConflictKind,
  updateExperiment,
  upsertExperiment,
  type ExperimentReconciliation,
} from './experiments/sync.ts'
export {
  assignParticipantAlgorithm,
  flushParticipantInteractionOutbox,
  recordExperimentInteraction,
  recordExperimentQuestionnaireResponses,
  type ParticipantInteractionSaveResult,
  type ParticipantInteractionSyncState,
} from './experiments/participant.ts'
export {
  rankExperimentCandidates,
  rankExperimentCandidatesWithPython,
  type ExperimentRankingOutcome,
} from './experiments/ranking.ts'
