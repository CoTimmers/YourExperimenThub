import type { PublishedAlgorithmDetail } from '../../api/types.ts'
import type {
  AlgorithmAssignmentMode,
  AlgorithmAssignmentSource,
  CustomAlgorithmMode,
  ExperimentPurpose,
  ExperimentStatus,
  FeedbackType,
  ParticipantMode,
  PostFilterMethod,
  PreFilterMethod,
  QuestionType,
  RankingEventSource,
  RankingOutcome,
  RankingReason,
  SyntheticCallResultStatus,
  SyntheticRunStatus,
  TrainingVideoSelection,
} from '../experimentContract.ts'

// Enumerations and limits are mirrored from the backend in experimentContract.ts;
// they are re-exported here so existing imports keep working.
export type {
  AlgorithmAssignmentMode,
  AlgorithmAssignmentSource,
  CustomAlgorithmMode,
  ExperimentPurpose,
  ExperimentStatus,
  FeedbackType,
  ParticipantMode,
  PostFilterMethod,
  PreFilterMethod,
  QuestionType,
  SyntheticRunStatus,
  TrainingVideoSelection,
} from '../experimentContract.ts'
export type VideoFormat = 'long' | 'short'
export type DatasetMode = 'existing' | 'videoIds' | 'interactions'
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
  datasetMode: DatasetMode
  datasetName: string
  videoIds: string
  interactions: string
  metadata: string
  videoFormat: VideoFormat
  userIds: string
  participantMode: ParticipantMode
  participantEmails: string[]
  syntheticUsers: boolean
  openRouterModel: string
  syntheticPersonas: SyntheticPersona[]
  syntheticSystemPrompt: string
  syntheticChoicePrompt: string
  syntheticDecisionPrompt: string
  syntheticQuestionnairePrompt: string
  syntheticPromptVersion: number
  syntheticRunStatus?: SyntheticRunStatus
  /** Which OpenRouter key the last synthetic run used (owner payloads only, contract C8). */
  syntheticRunCompleted?: number
  syntheticRunTotal?: number
  syntheticRunError?: string
  algorithms: string[]
  /** Immutable catalog snapshots selected as experiment arms. */
  publishedAlgorithms: PublishedAlgorithmDetail[]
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
  shareData: boolean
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

export type ExperimentTableName =
  | 'videos'
  | 'users'
  | 'interactions'
  | 'algorithms'
  | 'feedbackQuestions'
  | 'questionnaireResponses'
  | 'syntheticLlmCalls'
  | 'rankingEvents'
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
}

export interface ExperimentUserRow {
  experimentId: string
  userId: string
  source: 'imported' | 'interaction' | 'synthetic' | 'open'
  profile: string
  contactAgain: boolean
  algorithmId: string
  assignmentSource: AlgorithmAssignmentSource
  joinedAt: string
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
  source: 'imported' | 'runtime'
  metadata: string
}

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
  /** Added by newer servers; older cached rows may not carry it. */
  resultStatus?: SyntheticCallResultStatus
  createdAt: string
}

/** One server-recorded Python ranking attempt (contract C9; owner payloads only). */
export interface ExperimentRankingEventRow {
  id: string
  experimentId: string
  participantId: string
  algorithmId: string
  outcome: RankingOutcome
  reason: RankingReason
  /** JSON string array as stored by the server (see parseRankingWarnings). */
  warnings: string
  candidateCount: number
  returnedCount: number
  latencyMs: number
  source: RankingEventSource
  createdAt: string
}

export interface ExperimentDatabase {
  experiment: {
    id: string
    code: string
    name: string
    researcherId: string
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
  videos: ExperimentVideoRow[]
  users: ExperimentUserRow[]
  interactions: ExperimentInteractionRow[]
  algorithms: ExperimentAlgorithmRow[]
  feedbackQuestions: ExperimentFeedbackQuestionRow[]
  questionnaireResponses: ExperimentQuestionnaireResponseRow[]
  syntheticLlmCalls: ExperimentSyntheticLlmCallRow[]
  /** Newest first, bounded by the server; absent from participant and public payloads. */
  rankingEvents: ExperimentRankingEventRow[]
}

export interface ExperimentQuestionnaireAnswerInput {
  questionId: string
  answerText: string
  answerValue: number | null
}

export interface RecordExperimentInteractionInput {
  userId: string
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
  userProfile?: string
  contactAgain?: boolean
  metadata?: Record<string, unknown>
  createdAt?: string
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
  metadataJson: string
  enrichmentStatus: string
  enrichedAt: string
  enrichmentError: string
  playable: boolean
}
