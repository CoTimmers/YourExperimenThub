import type { PublishedAlgorithmSnapshot } from '../../api/types.ts'
import type {
  AlgorithmAssignmentMode,
  AlgorithmAssignmentSource,
  CustomAlgorithmMode,
  DatasetMode,
  ExperimentSaveField,
  ExperimentPurpose,
  ExperimentStatus,
  FeedbackType,
  InteractionSource,
  ParticipantLanguage,
  ParticipantMode,
  ParticipantSource,
  PostFilterMethod,
  PreFilterMethod,
  QuestionType,
  RankingEventSource,
  RankingOutcome,
  RankingReason,
  ResearchTableName,
  SyntheticCallResultStatus,
  SyntheticRunStatus,
  TrainingVideoSelection,
  VideoFormat,
} from '../experimentContract.ts'

// Enumerations and limits are mirrored from the backend in experimentContract.ts;
// they are re-exported here so existing imports keep working.
export type {
  AlgorithmAssignmentMode,
  AlgorithmAssignmentSource,
  CustomAlgorithmMode,
  DatasetMode,
  ExperimentPurpose,
  ExperimentStatus,
  FeedbackType,
  InteractionSource,
  ParticipantLanguage,
  ParticipantMode,
  ParticipantReference,
  ParticipantSource,
  PostFilterMethod,
  PreFilterMethod,
  QuestionType,
  SyntheticRunStatus,
  TrainingVideoSelection,
  VideoFormat,
} from '../experimentContract.ts'
export type ExternalVideoSource = 'youtube' | 'directUrl' | 'unsupported'

export interface SyntheticPersona {
  id: string
  name: string
  description: string
  runCount: number
}

export interface FeedbackQuestion {
  id: string
  text: string
  type: QuestionType
}

/**
 * The experiment definition. The owner's complete draft (`GET …/database`)
 * carries the raw researcher imports `videoIds`, `interactions`, `metadata`
 * and `userIds`; draft summaries (`GET …/mine`, PATCH answers) leave them out
 * and are normalised to `''` here — so only a complete draft may be saved back
 * (`upsertExperiment`), never a summary.
 */
export interface ExperimentDraft {
  id: string
  researcherId?: string
  code: string
  name: string
  status: ExperimentStatus
  experimentPurpose: ExperimentPurpose
  trainingVideoSelection: TrainingVideoSelection
  trainingVideoIds: string
  participantInstructions: string
  /**
   * Informed consent (plain text, the researcher's): participants agree to it
   * before they join; empty = no consent step. Locked once data collection
   * started (contract C14).
   */
  consentText: string
  /**
   * Read-only (server-derived, never saved): the SHA-256 of `consentText` a
   * participant's first join sends back as their agreement; empty without one.
   */
  consentTextHash: string
  /**
   * Where a participant who finished the study is sent (a recruitment
   * platform's completion link, `https://` only, optional `{externalId}` and
   * `{participantId}` placeholders; `lib/completionUrl.ts`); empty = nowhere.
   * Not locked by data collection. Owner payloads only: the participant
   * payload carries "" (the URL usually holds the recruitment platform's
   * completion code) and `hasCompletionUrl`.
   */
  completionUrl: string
  /**
   * Read-only (server-derived, never saved): the study has a completion URL.
   * A participant gets their own link from `GET …/progress` once the server
   * counts the study as completed (`lib/studySession.ts` `checkStudyProgress`).
   */
  hasCompletionUrl?: boolean
  datasetMode: DatasetMode
  datasetName: string
  videoIds: string
  interactions: string
  metadata: string
  videoFormat: VideoFormat
  userIds: string
  participantMode: ParticipantMode
  participantEmails: string[]
  openRouterModel: string
  syntheticPersonas: SyntheticPersona[]
  syntheticSystemPrompt: string
  syntheticChoicePrompt: string
  syntheticDecisionPrompt: string
  syntheticQuestionnairePrompt: string
  syntheticRunStatus?: SyntheticRunStatus
  syntheticRunCompleted?: number
  syntheticRunTotal?: number
  syntheticRunError?: string
  algorithms: string[]
  /** Immutable catalog snapshots selected as experiment arms (arm id `published:<publicationId>`). */
  publishedAlgorithms: PublishedAlgorithmSnapshot[]
  algorithmAssignmentMode: AlgorithmAssignmentMode
  customAlgorithmName: string
  customAlgorithmCode: string
  /**
   * Contract P5: `function` runs `customAlgorithmCode` in the restricted
   * recommender sandbox; `project` runs `customProjectFiles` in a gVisor
   * sandbox (the arm still uses `customAlgorithmName` as its id, and
   * `customAlgorithmCode` is ignored). Participant/public payloads never
   * carry the project files or the environment id.
   */
  customAlgorithmMode: CustomAlgorithmMode
  /** `{ [path]: content }`, P1 limits; `{}` outside project mode. */
  customProjectFiles: Record<string, string>
  /** Researcher environment id, or `''` for the shared base image. */
  customProjectEnvironmentId: string
  /** Language of the participant-facing interface (contract C20). */
  participantLanguage: ParticipantLanguage
  preFilterMethods: PreFilterMethod[]
  postFilterMethods: PostFilterMethod[]
  customPreFilterName: string
  customPreFilterCode: string
  customPostFilterName: string
  customPostFilterCode: string
  shareAlgorithm: boolean
  trainBeforeStart: boolean
  warmupInteractions: number
  warmupVideoIds: string
  warmupMinWatchSeconds: number
  feedbackTypes: FeedbackType[]
  interactionDepth: number
  recommendationLimit: number
  endFormEnabled: boolean
  questions: FeedbackQuestion[]
  /** The study's dataset is in the shared library (published studies only; changed by PATCH). */
  shareData: boolean
  /**
   * The "Share data" choice saved with the draft: the server applies it to
   * `shareData` when the study is published (a publish PATCH from any client,
   * or a save that creates a published study).
   */
  shareDataOnPublish: boolean
  participantCount: number
  /**
   * Server optimistic-concurrency version (contract C2): 0 until the first
   * successful save, then whatever the server last returned. Every save echoes
   * it; a mismatch is a 409 that the UI resolves by reloading the server copy.
   */
  syncVersion: number
  createdAt: string
  updatedAt: string
}

/** The raw researcher imports: optional in a save of an existing experiment (left out = the stored value is kept). */
export type ExperimentRawImportField = 'videoIds' | 'interactions' | 'metadata' | 'userIds'

/**
 * `experiment` of `PUT …/database`: the writable fields (`EXPERIMENT_SAVE_FIELDS`).
 * `status` only when the save creates the experiment (a save of an existing
 * one is refused with it: status changes are PATCH only); the raw imports
 * only when they changed.
 */
export type ExperimentSaveDraft =
  Omit<Pick<ExperimentDraft, ExperimentSaveField>, 'status' | ExperimentRawImportField>
  & Partial<Pick<ExperimentDraft, 'status' | ExperimentRawImportField>>

export interface ExternalVideoItem {
  id: string
  source: ExternalVideoSource
  sourceId: string
  raw: string
  title: string
  thumbnailUrl: string | null
  embedUrl: string | null
  streamUrl: string | null
}

export type ExperimentTableName = ResearchTableName
export type ExperimentVideoSource = ExternalVideoSource | 'platform'

export interface ExperimentVideoRow {
  experimentId: string
  videoId: string
  source: ExperimentVideoSource
  sourceId: string
  title: string
  url: string
  providerUrl: string
  thumbnailUrl: string
  description: string
  channelTitle: string
  publishedAt: string
  durationSeconds: number
  viewCount: string
  likeCount: string
  commentCount: string
  tags: string
  metadataJson: string
  enrichmentStatus: string
  enrichedAt: string
  enrichmentError: string
  datasetName: string
  position: number
  playable: boolean
  /**
   * False for a video the study has only because its warm-up or training
   * list names it: it leaves the study when the list stops naming it. True
   * for the dataset's own videos (they stay whatever the lists say).
   */
  inDataset: boolean
}

/**
 * A video of the summaries and participant payloads (contract C15): the row
 * without `metadataJson`; `inDataset` is in owner and shared summaries only.
 */
export type ExperimentVideoSummaryRow = Omit<ExperimentVideoRow, 'metadataJson' | 'inDataset'> & { inDataset?: boolean }

/**
 * A participant row. The server writes every row except researcher imports
 * (`source: 'imported'`), which are the only user rows a save stores.
 * `externalId` (the recruitment id given at join time, contract C12) is part
 * of the owner table rows only.
 */
export interface ExperimentUserRow {
  experimentId: string
  userId: string
  externalId?: string
  source: ParticipantSource
  profile: string
  contactAgain: boolean
  algorithmId: string
  assignmentSource: AlgorithmAssignmentSource
  joinedAt: string
  /** Server rows only: when the participant agreed to the consent text (ISO; '' without consent, and in shared datasets). */
  consentedAt?: string
  /** Server rows only: the SHA-256 of the consent text they agreed to ('' without consent). */
  consentTextHash?: string
  /** Server rows only: distinct videos the participant reported unavailable (owner and shared tables, exports). */
  skippedVideoCount?: number
}

export interface ExperimentInteractionRow {
  experimentId: string
  interactionId: string
  userId: string
  videoId: string
  eventType: string
  rating: string
  liked: string
  watchTimeMs: string
  algorithmId: string
  rank: string
  recommendationSetId: string
  recommendedVideoIds: string
  recommendationLatencyMs: string
  textFeedback: string
  createdAt: string
  /** `imported` rows come with the dataset; the server writes `runtime` (participants) and `synthetic` (persona runs) rows. */
  source: InteractionSource
  metadata: string
}

/**
 * One participant event as `POST …/interactions` takes it (strict): the row
 * without `createdAt` — the server stamps its own time; the client's clock
 * travels in the metadata (`clientCreatedAt`).
 */
export type ParticipantInteractionRow = Omit<ExperimentInteractionRow, 'createdAt'> & { source: 'runtime' }

export interface ExperimentAlgorithmRow {
  experimentId: string
  algorithmId: string
  label: string
  source: 'baseline' | 'custom' | 'published'
  shared: boolean
  trainBeforeStart: boolean
  warmupInteractions: number
}

export interface ExperimentFeedbackQuestionRow {
  experimentId: string
  questionId: string
  text: string
  type: QuestionType
  position: number
}

export interface ExperimentQuestionnaireResponseRow {
  experimentId: string
  participantId: string
  questionId: string
  questionText: string
  questionType: QuestionType
  answerText: string
  answerValue: number | null
  submissionId: string
  submittedAt: string
}

export interface ExperimentSyntheticLlmCallRow {
  experimentId: string
  callId: string
  participantId: string
  personaId: string
  personaName: string
  personaRun: number
  callType: 'video_feedback' | 'recommendation_choice' | 'questionnaire'
  phase: 'training' | 'warmup' | 'recommendation' | 'questionnaire'
  sequence: number
  attempt: number
  videoId: string
  recommendationSetId: string
  model: string
  systemPrompt: string
  userPrompt: string
  rawAnswer: string
  parsedAnswer: string
  status: 'running' | 'completed' | 'repaired' | 'invalid' | 'failed'
  error: string
  latencyMs: number
  resultStatus: SyntheticCallResultStatus
  createdAt: string
}

/** One server-recorded Python ranking attempt (contracts C9/C13; owner tables only). */
export interface ExperimentRankingEventRow {
  id: string
  experimentId: string
  participantId: string
  algorithmId: string
  outcome: RankingOutcome
  reason: RankingReason
  /** JSON-encoded string array as stored by the server (`"[]"` when none). */
  warnings: string
  candidateCount: number
  returnedCount: number
  latencyMs: number
  source: RankingEventSource
  /** The `slateId` returned to the participant (impressions reuse it as `recommendationSetId`); `''` for synthetic events. */
  slateId: string
  createdAt: string
}

/** `database.experiment` of every payload (participant and shared payloads omit `researcherId`). */
export interface ExperimentDatabaseHeader {
  id: string
  code: string
  name: string
  researcherId?: string
  status: ExperimentStatus
  datasetMode: DatasetMode
  videoFormat: VideoFormat
  preFilterMethods: PreFilterMethod[]
  postFilterMethods: PostFilterMethod[]
  customPreFilterName: string
  customPostFilterName: string
  createdAt: string
  updatedAt: string
}

/**
 * The definition tables served with a study (contract C15): owner and shared
 * summaries and the participant payload. Result tables are read page by page
 * (`GET …/tables/:table`) or exported, never shipped whole.
 */
export interface ExperimentDefinitionTables {
  experiment: ExperimentDatabaseHeader
  videos: ExperimentVideoSummaryRow[]
  algorithms: ExperimentAlgorithmRow[]
  feedbackQuestions: ExperimentFeedbackQuestionRow[]
}

/** Row counts of the owner summary (`GET …/database`). */
export interface ExperimentTableCounts {
  videos: number
  users: number
  interactions: number
  questionnaireResponses: number
  syntheticLlmCalls: number
  rankingEvents: number
}

/** Row counts of a shared dataset summary (no LLM audit rows or ranking events). */
export type SharedDatasetTableCounts = Pick<ExperimentTableCounts, 'videos' | 'users' | 'interactions' | 'questionnaireResponses'>

/**
 * The researcher imports a draft derives (`buildExperimentDatabase`): full
 * rows as the tables serve them. A save sends them in the save's row shapes
 * (`ExperimentSyncDatabase`).
 */
export interface ExperimentImportTables {
  videos: ExperimentVideoRow[]
  users: ExperimentUserRow[]
  interactions: ExperimentInteractionRow[]
}

/** The identity of a video row: what a save must send for every video (the rest is enrichment). */
export type ExperimentVideoIdentityField =
  'videoId' | 'source' | 'sourceId' | 'title' | 'url' | 'providerUrl' | 'thumbnailUrl' | 'datasetName' | 'position' | 'playable'
  | 'inDataset'

/**
 * A video of a save: the identity fields; the enrichment fields are optional
 * and only matter for video ids the study does not have yet (the server owns
 * the enrichment of the videos it has).
 */
export type ExperimentSyncVideoRow =
  Pick<ExperimentVideoRow, ExperimentVideoIdentityField>
  & Partial<Omit<ExperimentVideoRow, 'experimentId' | ExperimentVideoIdentityField>>

/** An imported participant of a save (stored with `source: 'imported'`). */
export interface ExperimentSyncUserRow {
  userId: string
  profile: string
  algorithmId: string
  assignmentSource: 'manual' | 'unassigned'
  joinedAt: string
}

/** An imported interaction of a save (stored with `source: 'imported'`). */
export type ExperimentSyncInteractionRow = Omit<ExperimentInteractionRow, 'experimentId' | 'source'>

/**
 * The `database` of `PUT …/database` (API-CONTRACT.md "Saving a study"): the
 * researcher imports only. Arm and questionnaire rows are derived by the
 * server from the draft; participant, answer, LLM and ranking rows are the
 * server's. A table left out keeps its stored rows (an existing study).
 */
export interface ExperimentSyncDatabase {
  videos?: ExperimentSyncVideoRow[]
  users?: ExperimentSyncUserRow[]
  interactions?: ExperimentSyncInteractionRow[]
}

/**
 * The imported rows an "existing dataset" study is built from: a shared
 * dataset's tables when it is created, the study's own imported rows when it is
 * edited (read page by page, contract C15).
 */
export interface ExistingDatasetSource {
  videos: ExperimentVideoRow[]
  users: ExperimentUserRow[]
  interactions: ExperimentInteractionRow[]
}

export interface ExperimentQuestionnaireAnswerInput {
  questionId: string
  answerText: string
  answerValue: number | null
}

export interface RecordExperimentInteractionInput {
  /**
   * Idempotency id of the event (`impressionInteractionId` for impressions);
   * a fresh random id when omitted. The server stores one row per id.
   */
  interactionId?: string
  videoId: string
  eventType: string
  rating?: string | number
  liked?: string | boolean
  watchTimeMs?: string | number
  algorithmId?: string
  rank?: string | number
  recommendationSetId?: string
  recommendedVideos?: RecommendationVideoInput[]
  recommendationLatencyMs?: string | number
  textFeedback?: string
  metadata?: Record<string, unknown>
}

export interface RecommendationVideoInput {
  videoId: string
  title?: string
  score?: string | number
}

export interface ExperimentParticipantAssignment {
  userId: string
  algorithmId: string
  assignmentMode: AlgorithmAssignmentMode
  assignmentSource: AlgorithmAssignmentSource
}

export interface ExperimentRecommendationCandidate {
  videoId: string
  title: string
  position?: number
  tags?: string[]
  providerId?: string
  hasEngagementData?: boolean
  publishedAt?: string
  viewCount?: number
  likeCount?: number
  dislikeCount?: number
  commentCount?: number
}

export interface VideoEnrichmentSummary {
  scanned: number
  enriched: number
  partial: number
  skipped: number
  failed: number
  /** Videos still pending after the last processed batch. */
  remaining: number
  /** Number of server batches this client-side run issued. */
  batches: number
}

export interface VideoEnrichmentProgress extends VideoEnrichmentSummary {
  done: boolean
}

export interface ExperimentDisplayVideoItem extends Omit<ExternalVideoItem, 'source'> {
  source: ExperimentVideoSource
  providerUrl: string
  description: string
  channelTitle: string
  publishedAt: string
  durationSeconds: number
  viewCount: string
  likeCount: string
  commentCount: string
  tags: string
  enrichmentStatus: string
  enrichedAt: string
  enrichmentError: string
  playable: boolean
}
