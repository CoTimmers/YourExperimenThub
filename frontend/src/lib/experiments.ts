import {
  assignResearchExperimentParticipant,
  appendResearchExperimentInteraction,
  deleteResearchExperiment,
  enrichResearchExperimentVideos,
  getMyResearchExperiments,
  getResearchExperimentByCode,
  getResearchExperimentDatabase,
  patchResearchExperiment,
  rankResearchExperiment,
  saveResearchExperimentDatabase,
  submitResearchExperimentQuestionnaire,
  type ResearchInteractionAcknowledgement,
} from '../api/endpoints.ts'
import { ApiError } from '../api/client.ts'
import type { PublishedAlgorithmDetail } from '../api/types.ts'
import {
  DEFAULT_SYNTHETIC_PROMPTS,
  createSyntheticPromptDefaults,
} from './syntheticPrompts.ts'

export type ExperimentStatus = 'draft' | 'published' | 'paused' | 'completed'
export type VideoFormat = 'long' | 'short'
export type DatasetMode = 'existing' | 'videoIds' | 'interactions'
export type FeedbackType = 'text' | 'likeDislike' | 'rating' | 'implicit' | 'clicks'
export type QuestionType = 'text' | 'agreement' | 'likert'
export type ExternalVideoSource = 'youtube' | 'directUrl' | 'unsupported'
export type AlgorithmAssignmentMode = 'roundRobin' | 'manual'
export type AlgorithmAssignmentSource = 'manual' | 'roundRobin' | 'single' | 'fallback' | 'unassigned'
export type PreFilterMethod = 'exclude-seen' | 'exclude-disliked' | 'recent-content' | 'minimum-engagement' | 'preferred-tags'
export type PostFilterMethod = 'mmr-diversity' | 'novelty' | 'serendipity' | 'provider-fairness' | 'freshness'
export type ExperimentPurpose = 'recommender' | 'training'
export type TrainingVideoSelection = 'random' | 'predefined'
export type ParticipantMode = 'openCode' | 'emailInvites' | 'synthetic'

export interface SyntheticPersona {
  id: string
  name: string
  description: string
  runCount: number
}

export const DEFAULT_SYNTHETIC_SYSTEM_PROMPT = DEFAULT_SYNTHETIC_PROMPTS.system
export const DEFAULT_SYNTHETIC_CHOICE_PROMPT = DEFAULT_SYNTHETIC_PROMPTS.choice
export const DEFAULT_SYNTHETIC_DECISION_PROMPT = DEFAULT_SYNTHETIC_PROMPTS.feedback
export const DEFAULT_SYNTHETIC_QUESTIONNAIRE_PROMPT = DEFAULT_SYNTHETIC_PROMPTS.questionnaire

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
  syntheticRunStatus?: 'idle' | 'queued' | 'running' | 'completed' | 'failed'
  syntheticRunCompleted?: number
  syntheticRunTotal?: number
  syntheticRunError?: string
  algorithms: string[]
  /** Immutable catalog snapshots selected as experiment arms. */
  publishedAlgorithms: PublishedAlgorithmDetail[]
  algorithmAssignmentMode: AlgorithmAssignmentMode
  customAlgorithmName: string
  customAlgorithmCode: string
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

const LEGACY_STORAGE_KEY = 'yeh.researcher.experiments.v1'
const PERSONAL_STORAGE_PREFIX = `${LEGACY_STORAGE_KEY}.user.`
const DATABASE_STORAGE_PREFIX = 'yeh.experiment.database.v1.'
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/
const DIRECT_VIDEO_URL_RE = /^https?:\/\/.+\.(mp4|m4v|webm|ogg)(\?.*)?$/i
const PERMANENT_VIDEO_FAILURES = new Set([
  'invalid-youtube-video-id',
  'youtube-html5-player-error',
  'youtube-video-not-found-or-private',
  'youtube-embedding-disabled',
  'unsupported-video-source',
  'video-marked-unplayable',
  'platform-video-has-no-playable-stream',
])

function videoEnrichmentDefaults(status = 'pending'): Pick<
  ExperimentVideoRow,
  | 'providerUrl'
  | 'description'
  | 'channelTitle'
  | 'publishedAt'
  | 'durationSeconds'
  | 'viewCount'
  | 'likeCount'
  | 'commentCount'
  | 'tags'
  | 'metadataJson'
  | 'enrichmentStatus'
  | 'enrichedAt'
  | 'enrichmentError'
> {
  return {
    providerUrl: '',
    description: '',
    channelTitle: '',
    publishedAt: '',
    durationSeconds: 0,
    viewCount: '',
    likeCount: '',
    commentCount: '',
    tags: '',
    metadataJson: '',
    enrichmentStatus: status,
    enrichedAt: '',
    enrichmentError: '',
  }
}

export const BASELINE_ALGORITHMS = [
  {
    id: 'popularity',
    label: 'Popularity baseline',
    hint: 'Rank candidates by normalized engagement popularity.',
    rule: 'Higher normalized engagement ranks first, with input order used only as a stable tie-break.',
    data: 'Views, likes, comments, and positive imported interactions when available.',
    tradeoff: 'A strong cold-start baseline, but it can reinforce exposure and popularity bias.',
    python: `def score_candidate(candidate, context):
    return candidate["popularity"] + 0.01 * candidate["position_bias"]`,
  },
  {
    id: 'recency',
    label: 'Recency baseline',
    hint: 'Prioritize recently published content.',
    rule: 'Freshness supplies almost all utility; input order provides a deterministic tie-break.',
    data: 'Publication date. Missing or invalid dates receive the lowest freshness value.',
    tradeoff: 'Useful for time-sensitive feeds, but can bury high-quality evergreen items.',
    python: `def score_candidate(candidate, context):
    return 100.0 * candidate["freshness"] + 0.10 * candidate["position_bias"]`,
  },
  {
    id: 'content-tags',
    label: 'Content-based tags',
    hint: 'Match candidate text and tags to the participant’s positive history.',
    rule: 'Preference-token overlap dominates, with popularity as a modest prior and stable tie-break.',
    data: 'Candidate titles, descriptions and tags, plus positive participant interaction history.',
    tradeoff: 'Interpretable personalization, but limited metadata or history can make rankings less distinctive.',
    python: `def score_candidate(candidate, context):
    return (
        8.0 * candidate["tag_overlap"]
        + 0.20 * candidate["popularity"]
        + 0.01 * candidate["position_bias"]
    )`,
  },
  {
    id: 'item-knn',
    label: 'Item-item collaborative filtering',
    hint: 'Use interaction overlap between candidates and positively received items.',
    rule: 'Collaborative overlap supplies the main score, with input order breaking equal scores.',
    data: 'Positive interactions from multiple users; the most recent or source item anchors similarity.',
    tradeoff: 'Can discover behavioral similarity, but sparse datasets produce weak or tied scores.',
    python: `def score_candidate(candidate, context):
    return candidate["collaborative_score"] + 0.01 * candidate["position_bias"]`,
  },
  {
    id: 'epsilon-greedy',
    label: 'Exploration baseline',
    hint: 'Mostly exploit popularity while reproducibly promoting about one in five candidates.',
    rule: 'Popularity drives exploitation; a deterministic exploration draw receives a fixed promotion.',
    data: 'Engagement data plus experiment, participant, and video identifiers for a reproducible draw.',
    tradeoff: 'Collects feedback beyond popular items, at the cost of occasionally showing weaker candidates.',
    python: `def score_candidate(candidate, context):
    explore = candidate["exploration_score"] >= 0.80
    exploration_bonus = 25.0 + 1.0 - candidate["position_bias"] if explore else 0.0
    return (
        0.85 * candidate["popularity"]
        + exploration_bonus
        + 0.01 * candidate["position_bias"]
    )`,
  },
  {
    id: 'python-http',
    label: 'Python hybrid baseline',
    hint: 'Run a service-local Python blend of popularity, freshness, and preference overlap.',
    rule: 'Combines three normalized signals in the Python pipeline; it does not call a researcher endpoint.',
    data: 'Engagement, publication date, metadata, and positive participant history when available.',
    tradeoff: 'A convenient mixed baseline, but its fixed weights may not suit every research question.',
    python: `def score_candidate(candidate, context):
    return (
        0.45 * candidate["popularity"]
        + 20.0 * candidate["freshness"]
        + 3.0 * candidate["tag_overlap"]
        + 0.01 * candidate["position_bias"]
    )`,
  },
]

export const PRE_FILTER_METHODS: Array<{
  id: PreFilterMethod
  label: string
  hint: string
  rule: string
  data: string
  tradeoff: string
  python: string
}> = [
  {
    id: 'exclude-seen',
    label: 'Exclude previously seen',
    hint: 'Remove videos the participant has already interacted with.',
    rule: 'Keeps candidates only when seen is false. Impressions and unavailable-video events do not count as seen.',
    data: 'Participant interaction history and video ID.',
    tradeoff: 'Prevents repetition but can shrink the pool for highly active participants.',
    python: `def exclude_seen(candidate, context):
    return not candidate["seen"]`,
  },
  {
    id: 'exclude-disliked',
    label: 'Exclude disliked items',
    hint: 'Remove videos for which the participant supplied negative feedback.',
    rule: 'Keeps candidates only when the participant’s combined explicit feedback is not negative.',
    data: 'Ratings, like/dislike responses, watch time, and imported feedback.',
    tradeoff: 'Strongly respects negative feedback; noisy dislikes can remove otherwise useful items.',
    python: `def exclude_disliked(candidate, context):
    return not candidate["disliked"]`,
  },
  {
    id: 'recent-content',
    label: 'Freshness window',
    hint: 'Keep content published in the last 365 days; undated items remain eligible.',
    rule: 'Keeps dated content when ageDays is at most 365. Undated content remains eligible.',
    data: 'A valid publication date when available.',
    tradeoff: 'Controls staleness but may remove valuable evergreen content.',
    python: `def recent_content(candidate, context):
    return not candidate["has_publish_date"] or candidate["age_days"] <= 365`,
  },
  {
    id: 'minimum-engagement',
    label: 'Minimum engagement',
    hint: 'Remove known zero-engagement items before the recommender scores candidates.',
    rule: 'When metrics exist, keeps candidates with views + likes + comments + positive imported feedback above zero.',
    data: 'At least one engagement metric or positive imported interaction.',
    tradeoff: 'Removes weak items but can reinforce popularity bias against new content.',
    python: `def minimum_engagement(candidate, context):
    return not candidate["has_engagement_data"] or candidate["engagement"] > 0`,
  },
  {
    id: 'preferred-tags',
    label: 'Preference match',
    hint: 'When preference history exists, keep candidates sharing a title or tag token.',
    rule: 'With positive history, requires at least one shared title, description, or tag token. Without history it becomes a no-op.',
    data: 'Candidate titles, descriptions, tags, and positive participant history.',
    tradeoff: 'Improves topical precision but can reduce discovery outside known interests.',
    python: `def preferred_tags(candidate, context):
    return not candidate["has_preference_history"] or candidate["tag_overlap"] > 0`,
  },
]

export const POST_FILTER_METHODS: Array<{
  id: PostFilterMethod
  label: string
  hint: string
  rule: string
  data: string
  tradeoff: string
  python: string
}> = [
  {
    id: 'mmr-diversity',
    label: 'MMR diversity',
    hint: 'Balance relevance with dissimilarity to items already placed in the slate.',
    rule: 'Greedily selects 0.55 × rank relevance − 0.45 × maximum token similarity to selected items.',
    data: 'Current rank plus candidate title, description, and tag tokens.',
    tradeoff: 'Creates a broader slate at the cost of some pure relevance.',
    python: `def mmr_utility(rank_relevance, max_selected_similarity):
    return 0.55 * rank_relevance - 0.45 * max_selected_similarity`,
  },
  {
    id: 'novelty',
    label: 'Novelty boost',
    hint: 'Give less-popular items a controlled boost while retaining relevance.',
    rule: 'Uses 0.75 × rank relevance + 0.25 × inverse log engagement.',
    data: 'Views, likes, and comments.',
    tradeoff: 'Improves discovery but may promote items with little evidence of quality.',
    python: `def novelty_utility(candidate, context):
    return 0.75 * candidate["base_score"] + 0.25 * candidate["novelty"]`,
  },
  {
    id: 'serendipity',
    label: 'Serendipity boost',
    hint: 'Mix in useful candidates that differ from the participant’s known interests.',
    rule: 'Uses 0.8 × rank relevance + 0.2 × dissimilarity from positive history.',
    data: 'Candidate title, description, and tag tokens plus positive participant history.',
    tradeoff: 'Introduces unexpected content while slightly relaxing preference similarity.',
    python: `def serendipity_utility(candidate, context):
    return 0.80 * candidate["base_score"] + 0.20 * candidate["serendipity"]`,
  },
  {
    id: 'provider-fairness',
    label: 'Provider fairness',
    hint: 'Reduce repeated exposure from the same channel or content provider.',
    rule: 'Subtracts 0.25 for each earlier slate item from the same provider.',
    data: 'Channel/provider identity and current rank.',
    tradeoff: 'Broadens provider exposure but can move a less relevant provider upward.',
    python: `def provider_fairness_utility(candidate, context):
    return candidate["base_score"] - 0.25 * candidate["provider_exposure"]`,
  },
  {
    id: 'freshness',
    label: 'Freshness boost',
    hint: 'Re-rank recent content upward without excluding older candidates.',
    rule: 'Uses 0.8 × rank relevance + 0.2 × freshness, where freshness decays over a 30-day scale.',
    data: 'Publication date and current rank.',
    tradeoff: 'Favors current content without entirely removing older recommendations.',
    python: `def freshness_utility(candidate, context):
    return 0.80 * candidate["base_score"] + 0.20 * candidate["freshness"]`,
  },
]

const ASSIGNMENT_SOURCES = new Set<AlgorithmAssignmentSource>([
  'manual',
  'roundRobin',
  'single',
  'fallback',
  'unassigned',
])

export const FEEDBACK_OPTIONS: Array<{ id: FeedbackType; label: string }> = [
  { id: 'text', label: 'Text feedback' },
  { id: 'likeDislike', label: 'Like / dislike' },
  { id: 'rating', label: 'Rating scale' },
  { id: 'implicit', label: 'Watch time' },
  { id: 'clicks', label: 'Clicks and impressions' },
]

export function createId(): string {
  return Math.random().toString(36).slice(2, 10)
}

export function createExperimentCode(name: string): string {
  const prefix = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 4)
    .padEnd(4, 'X')
  return `${prefix}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
}

function storageKey(researcherId: string): string {
  return `${PERSONAL_STORAGE_PREFIX}${researcherId}`
}

function activeAccountStorageScope(): string {
  return localStorage.getItem('yeh.activeAccountId')?.trim() || 'anonymous'
}

function databaseStorageKey(experimentId: string): string {
  return `${DATABASE_STORAGE_PREFIX}${encodeURIComponent(activeAccountStorageScope())}.${experimentId}`
}

function legacyDatabaseStorageKey(experimentId: string): string {
  return `${DATABASE_STORAGE_PREFIX}${experimentId}`
}

function experimentParticipantSessionPrefix(experimentId: string, participantId: string): string {
  return `yeh.study.${encodeURIComponent(experimentId)}.${encodeURIComponent(participantId)}`
}

export function experimentVideoPhaseSessionKey(experimentId: string, participantId: string): string {
  return `${experimentParticipantSessionPrefix(experimentId, participantId)}.videos-complete`
}

export function experimentQuestionnaireSessionKey(experimentId: string, participantId: string): string {
  return `${experimentParticipantSessionPrefix(experimentId, participantId)}.questionnaire-complete`
}

function experimentCompletedVideosSessionKey(experimentId: string, participantId: string): string {
  return `${experimentParticipantSessionPrefix(experimentId, participantId)}.completed-videos`
}

export function completedExperimentVideoCount(experimentId: string, participantId: string): number {
  const raw = sessionStorage.getItem(experimentCompletedVideosSessionKey(experimentId, participantId))
  if (!raw) return 0
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? new Set(parsed.filter((value): value is string => typeof value === 'string')).size : 0
  } catch {
    return 0
  }
}

export function markExperimentVideoComplete(
  experimentId: string,
  participantId: string,
  videoId: string,
): number {
  const key = experimentCompletedVideosSessionKey(experimentId, participantId)
  const completed = new Set<string>()
  const raw = sessionStorage.getItem(key)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        for (const value of parsed) if (typeof value === 'string') completed.add(value)
      }
    } catch {
      /* Replace malformed session progress with the current completed video. */
    }
  }
  if (videoId.trim()) completed.add(videoId.trim())
  sessionStorage.setItem(key, JSON.stringify(Array.from(completed)))
  return completed.size
}

function parseExperiments(raw: string | null): ExperimentDraft[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as ExperimentDraft[]).map(normalizeExperimentDraft) : null
  } catch {
    return null
  }
}

function isExperimentDraft(value: unknown): value is ExperimentDraft {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<ExperimentDraft>
  return typeof candidate.id === 'string' && typeof candidate.code === 'string' && typeof candidate.name === 'string'
}

function normalizeExperimentDraft(experiment: ExperimentDraft): ExperimentDraft {
  const experimentPurpose: ExperimentPurpose = experiment.experimentPurpose === 'training' ? 'training' : 'recommender'
  const videoFormat: VideoFormat = experiment.videoFormat === 'short' ? 'short' : 'long'
  const feedbackTypes = Array.isArray(experiment.feedbackTypes) ? experiment.feedbackTypes : []
  const questions = Array.isArray(experiment.questions) ? experiment.questions : []
  const selectedPreFilters = new Set(Array.isArray(experiment.preFilterMethods) ? experiment.preFilterMethods : [])
  const selectedPostFilters = new Set(Array.isArray(experiment.postFilterMethods) ? experiment.postFilterMethods : [])
  const preFilterMethods = PRE_FILTER_METHODS.map((method) => method.id).filter((method) => selectedPreFilters.has(method))
  const postFilterMethods = POST_FILTER_METHODS.map((method) => method.id).filter((method) => selectedPostFilters.has(method))
  const promptDefaults = createSyntheticPromptDefaults({
    experimentPurpose,
    videoFormat,
    feedbackTypes,
    endFormEnabled: Boolean(experiment.endFormEnabled),
    questionCount: questions.length,
  })
  const participantMode: ParticipantMode = experiment.participantMode === 'emailInvites'
    ? 'emailInvites'
    : experiment.participantMode === 'synthetic' || experiment.syntheticUsers
      ? 'synthetic'
      : 'openCode'
  const syntheticPersonas = Array.isArray(experiment.syntheticPersonas)
    ? experiment.syntheticPersonas
        .filter((persona) => persona && typeof persona === 'object')
        .map((persona, index) => ({
          id: typeof persona.id === 'string' && persona.id ? persona.id : `persona-${index + 1}`,
          name: typeof persona.name === 'string' ? persona.name : `Persona ${index + 1}`,
          description: typeof persona.description === 'string' ? persona.description : '',
          runCount: Math.max(1, Math.min(100, Number(persona.runCount) || 1)),
        }))
    : []
  const publishedAlgorithms = Array.isArray(experiment.publishedAlgorithms)
    ? experiment.publishedAlgorithms.flatMap((algorithm) => {
        if (!algorithm || typeof algorithm !== 'object') return []
        const candidate = algorithm as Partial<PublishedAlgorithmDetail>
        if (typeof candidate.id !== 'string' || typeof candidate.name !== 'string') return []
        return [{
          id: candidate.id,
          name: candidate.name,
          description: typeof candidate.description === 'string' ? candidate.description : '',
          version: Math.max(1, Number(candidate.version) || 1),
          authorDisplayName: typeof candidate.authorDisplayName === 'string' ? candidate.authorDisplayName : 'Unknown researcher',
          isOwner: candidate.isOwner === true,
          ownedByMe: candidate.ownedByMe === true || candidate.isOwner === true,
          contractVersion: 'candidate-context-v1' as const,
          source: typeof candidate.source === 'string' ? candidate.source : '',
          checksum: typeof candidate.checksum === 'string' ? candidate.checksum : '',
          createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : '',
          updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : '',
        }]
      })
    : []
  return {
    ...experiment,
    experimentPurpose,
    trainingVideoSelection: experiment.trainingVideoSelection === 'predefined' ? 'predefined' : 'random',
    trainingVideoIds: experiment.trainingVideoIds ?? '',
    participantInstructions: experiment.participantInstructions ?? '',
    participantMode,
    participantEmails: Array.isArray(experiment.participantEmails)
      ? experiment.participantEmails.filter((email): email is string => typeof email === 'string')
      : [],
    syntheticUsers: participantMode === 'synthetic',
    syntheticPersonas,
    syntheticSystemPrompt: experiment.syntheticSystemPrompt || promptDefaults.system,
    syntheticChoicePrompt: experiment.syntheticChoicePrompt || promptDefaults.choice,
    syntheticDecisionPrompt: experiment.syntheticDecisionPrompt || promptDefaults.feedback,
    syntheticQuestionnairePrompt: experiment.syntheticQuestionnairePrompt || promptDefaults.questionnaire,
    syntheticPromptVersion: Math.max(1, Number(experiment.syntheticPromptVersion) || 1),
    syntheticRunStatus: experiment.syntheticRunStatus ?? 'idle',
    syntheticRunCompleted: Math.max(0, Number(experiment.syntheticRunCompleted) || 0),
    syntheticRunTotal: Math.max(0, Number(experiment.syntheticRunTotal) || 0),
    syntheticRunError: experiment.syntheticRunError ?? '',
    algorithmAssignmentMode: experiment.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin',
    algorithms: Array.isArray(experiment.algorithms) ? experiment.algorithms : [],
    publishedAlgorithms,
    feedbackTypes,
    questions,
    customAlgorithmName: experiment.customAlgorithmName ?? '',
    customAlgorithmCode: experiment.customAlgorithmCode ?? '',
    preFilterMethods,
    postFilterMethods,
    customPreFilterName: experiment.customPreFilterName ?? '',
    customPreFilterCode: experiment.customPreFilterCode ?? '',
    customPostFilterName: experiment.customPostFilterName ?? '',
    customPostFilterCode: experiment.customPostFilterCode ?? '',
    warmupVideoIds: experiment.warmupVideoIds ?? '',
    warmupMinWatchSeconds: Math.max(1, Number(experiment.warmupMinWatchSeconds ?? 5) || 5),
    participantCount: experiment.participantCount ?? 0,
    recommendationLimit: Math.max(1, Number(experiment.recommendationLimit ?? 20) || 20),
  }
}

function withResearcherId(experiments: ExperimentDraft[], researcherId: string): ExperimentDraft[] {
  return experiments.map((experiment) => normalizeExperimentDraft({ ...experiment, researcherId: experiment.researcherId ?? researcherId }))
}

export function loadExperiments(researcherId?: string): ExperimentDraft[] {
  if (!researcherId) return loadAllExperiments()

  const key = storageKey(researcherId)
  const personal = parseExperiments(localStorage.getItem(key))
  if (personal) return withResearcherId(personal, researcherId)

  const legacy = parseExperiments(localStorage.getItem(LEGACY_STORAGE_KEY))
  if (legacy && legacy.length > 0) {
    const migrated = withResearcherId(legacy, researcherId)
    saveExperiments(migrated, researcherId)
    localStorage.removeItem(LEGACY_STORAGE_KEY)
    return migrated
  }

  return []
}

export function loadAllExperiments(): ExperimentDraft[] {
  const experiments: ExperimentDraft[] = []
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i)
    if (!key?.startsWith(PERSONAL_STORAGE_PREFIX)) continue
    const researcherId = key.slice(PERSONAL_STORAGE_PREFIX.length)
    const stored = parseExperiments(localStorage.getItem(key))
    if (stored) experiments.push(...withResearcherId(stored, researcherId))
  }

  const legacy = parseExperiments(localStorage.getItem(LEGACY_STORAGE_KEY))
  if (legacy) experiments.push(...legacy)

  const unique = new Map<string, ExperimentDraft>()
  for (const experiment of experiments) unique.set(`${experiment.researcherId ?? 'legacy'}:${experiment.id}`, experiment)
  return Array.from(unique.values())
}

export function loadPublishedExperiments(): ExperimentDraft[] {
  return loadAllExperiments().filter(
    (experiment) => experiment.status === 'published' && experiment.participantMode === 'openCode',
  )
}

export function findExperimentByCode(code: string | undefined, researcherId?: string): ExperimentDraft | null {
  if (!code) return null
  const normalized = code.toUpperCase()
  const own = researcherId
    ? loadExperiments(researcherId).find((experiment) => experiment.code.toUpperCase() === normalized)
    : null
  if (own) return own
  return loadPublishedExperiments().find((experiment) => experiment.code.toUpperCase() === normalized) ?? null
}

export function saveExperiments(experiments: ExperimentDraft[], researcherId: string): void {
  localStorage.setItem(storageKey(researcherId), JSON.stringify(withResearcherId(experiments, researcherId)))
}

function newerExperiment(left: ExperimentDraft, right: ExperimentDraft): ExperimentDraft {
  const leftTime = new Date(left.updatedAt).getTime()
  const rightTime = new Date(right.updatedAt).getTime()
  return leftTime >= rightTime ? left : right
}

export async function loadExperimentsFromBackend(researcherId: string): Promise<ExperimentDraft[]> {
  const response = await getMyResearchExperiments()
  const backendExperiments = response.items.filter(isExperimentDraft).map((experiment) =>
    normalizeExperimentDraft({ ...experiment, researcherId }),
  )
  const localExperiments = loadExperiments(researcherId)
  const backendIds = new Set(backendExperiments.map((experiment) => experiment.id))
  const unsyncedSharedExperiments = localExperiments.filter(
    (experiment) => experiment.shareData && !backendIds.has(experiment.id),
  )

  await Promise.all(unsyncedSharedExperiments.map(async (experiment) => {
    const database = loadExperimentDatabase(experiment)
    await saveResearchExperimentDatabase(experiment.id, { experiment, database })
    saveExperimentDatabase(database)
  }))

  const merged = new Map<string, ExperimentDraft>()
  for (const experiment of localExperiments) merged.set(experiment.id, experiment)
  for (const experiment of backendExperiments) {
    const existing = merged.get(experiment.id)
    merged.set(experiment.id, existing ? newerExperiment(existing, experiment) : experiment)
  }
  const experiments = Array.from(merged.values()).sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
  saveExperiments(experiments, researcherId)
  return experiments
}

function syncExperimentDatabase(experiment: ExperimentDraft, database: ExperimentDatabase): Promise<void> {
  if (!experiment.researcherId) return Promise.resolve()
  return saveResearchExperimentDatabase(experiment.id, { experiment, database })
}

interface ParticipantInteractionOutboxItem {
  experimentId: string
  user: ExperimentUserRow
  interaction: ExperimentInteractionRow
  attempts: number
  queuedAt: string
}

export type ParticipantInteractionSyncState = 'synced' | 'queued' | 'failed'

export interface ParticipantInteractionSaveResult {
  row: ExperimentInteractionRow
  syncState: ParticipantInteractionSyncState
  message?: string
  completedVideoCount?: number
  videoPhaseComplete?: boolean
}

const INTERACTION_OUTBOX_PREFIX = 'yeh.research.interactionOutbox.'
let participantOutboxFlush: Promise<void> | null = null
let participantOutboxListenerInstalled = false
const participantInteractionAcknowledgements = new Map<string, ResearchInteractionAcknowledgement>()

function interactionOutboxStorageKey(): string {
  return `${INTERACTION_OUTBOX_PREFIX}${encodeURIComponent(activeAccountStorageScope())}`
}

function readParticipantInteractionOutbox(): ParticipantInteractionOutboxItem[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(interactionOutboxStorageKey()) ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is ParticipantInteractionOutboxItem => {
      if (!item || typeof item !== 'object') return false
      const candidate = item as Partial<ParticipantInteractionOutboxItem>
      return typeof candidate.experimentId === 'string'
        && Boolean(candidate.user)
        && Boolean(candidate.interaction)
        && typeof candidate.interaction?.interactionId === 'string'
    }) : []
  } catch {
    return []
  }
}

function writeParticipantInteractionOutbox(items: ParticipantInteractionOutboxItem[]): boolean {
  try {
    localStorage.setItem(interactionOutboxStorageKey(), JSON.stringify(items))
    return true
  } catch {
    return false
  }
}

function notifyParticipantInteractionSync(
  interactionId: string,
  syncState: ParticipantInteractionSyncState,
  experimentId: string,
  acknowledgement?: ResearchInteractionAcknowledgement,
): void {
  window.dispatchEvent(new CustomEvent('yeh:experiment-interaction-sync', {
    detail: { interactionId, syncState, experimentId, acknowledgement },
  }))
}

function ensureParticipantOutboxRetry(): void {
  if (participantOutboxListenerInstalled) return
  participantOutboxListenerInstalled = true
  window.addEventListener('online', () => {
    void flushParticipantInteractionOutbox()
  })
}

export async function flushParticipantInteractionOutbox(): Promise<void> {
  ensureParticipantOutboxRetry()
  if (participantOutboxFlush) return participantOutboxFlush
  participantOutboxFlush = (async () => {
    for (const queued of readParticipantInteractionOutbox()) {
      try {
        const acknowledgement = await appendResearchExperimentInteraction(queued.experimentId, {
          user: queued.user,
          interaction: queued.interaction,
        })
        participantInteractionAcknowledgements.set(queued.interaction.interactionId, acknowledgement)
        if (participantInteractionAcknowledgements.size > 100) {
          const oldest = participantInteractionAcknowledgements.keys().next().value
          if (oldest) participantInteractionAcknowledgements.delete(oldest)
        }
        const remaining = readParticipantInteractionOutbox().filter(
          (item) => item.interaction.interactionId !== queued.interaction.interactionId,
        )
        writeParticipantInteractionOutbox(remaining)
        notifyParticipantInteractionSync(queued.interaction.interactionId, 'synced', queued.experimentId, acknowledgement)
      } catch {
        const current = readParticipantInteractionOutbox()
        writeParticipantInteractionOutbox(current.map((item) => (
          item.interaction.interactionId === queued.interaction.interactionId
            ? { ...item, attempts: item.attempts + 1 }
            : item
        )))
        notifyParticipantInteractionSync(queued.interaction.interactionId, 'queued', queued.experimentId)
        break
      }
    }
  })().finally(() => {
    participantOutboxFlush = null
  })
  return participantOutboxFlush
}

async function queueParticipantInteraction(
  experiment: ExperimentDraft,
  user: ExperimentUserRow | undefined,
  interaction: ExperimentInteractionRow,
): Promise<{ syncState: ParticipantInteractionSyncState; acknowledgement?: ResearchInteractionAcknowledgement }> {
  if (!user) return { syncState: 'failed' }
  ensureParticipantOutboxRetry()
  const queued: ParticipantInteractionOutboxItem = {
    experimentId: experiment.id,
    user,
    interaction,
    attempts: 0,
    queuedAt: new Date().toISOString(),
  }
  const outbox = readParticipantInteractionOutbox().filter(
    (item) => item.interaction.interactionId !== interaction.interactionId,
  )
  if (!writeParticipantInteractionOutbox([...outbox, queued])) return { syncState: 'failed' }
  await flushParticipantInteractionOutbox()
  // A flush already in progress may have taken its initial snapshot before this
  // item was queued. Run once more before reporting it as offline/queued.
  if (readParticipantInteractionOutbox().some((item) => item.interaction.interactionId === interaction.interactionId)) {
    await flushParticipantInteractionOutbox()
  }
  const stillQueued = readParticipantInteractionOutbox().some(
    (item) => item.interaction.interactionId === interaction.interactionId,
  )
  const acknowledgement = participantInteractionAcknowledgements.get(interaction.interactionId)
  participantInteractionAcknowledgements.delete(interaction.interactionId)
  return {
    syncState: stillQueued ? 'queued' : 'synced',
    acknowledgement,
  }
}

export function buildExperimentDatabaseFromExistingDataset(
  experiment: ExperimentDraft,
  sourceDatabase: ExperimentDatabase,
): ExperimentDatabase {
  const base = buildExperimentDatabase(experiment)
  const sourceUsers = sourceDatabase.users
    .filter((user) => user.source !== 'open' && user.source !== 'synthetic')
    .map((user) => ({
      ...user,
      experimentId: experiment.id,
      source: 'imported' as const,
      contactAgain: false,
      assignmentSource: 'unassigned' as const,
    }))
  const sourceVideos = sourceDatabase.videos.map((video) => ({
    ...normalizeExperimentVideoRow(video),
    experimentId: experiment.id,
    datasetName: experiment.datasetName,
  }))
  const configuredVideos = base.videos.filter((video) => video.videoId !== 'platform-feed')

  return {
    ...base,
    videos: mergeRows(sourceVideos, configuredVideos, (row) => row.videoId).map((video, index) => ({
      ...video,
      position: index + 1,
    })),
    users: mergeRows(base.users, sourceUsers, (row) => row.userId),
    interactions: sourceDatabase.interactions.map((interaction, index) => ({
      ...normalizeExperimentInteractionRow(interaction),
      experimentId: experiment.id,
      interactionId: interaction.interactionId || `imported-${index + 1}`,
      source: 'imported' as const,
    })),
  }
}

export async function upsertExperiment(
  experiment: ExperimentDraft,
  researcherId: string,
  sourceDatabase?: ExperimentDatabase,
): Promise<void> {
  const ownedExperiment = normalizeExperimentDraft({ ...experiment, researcherId })
  const experiments = loadExperiments(researcherId)
  const next = [ownedExperiment, ...experiments.filter((item) => item.id !== ownedExperiment.id)]
  const database = sourceDatabase
    ? buildExperimentDatabaseFromExistingDataset(ownedExperiment, sourceDatabase)
    : loadExperimentDatabase(ownedExperiment)
  await syncExperimentDatabase(ownedExperiment, database)
  saveExperiments(next, researcherId)
  saveExperimentDatabase(database)
}

export function invitedParticipantId(experimentId: string, fallback: string): string {
  return localStorage.getItem(`yeh.invitationIdentity.${encodeURIComponent(activeAccountStorageScope())}.${experimentId}`)?.trim() || fallback
}

export function saveInvitedParticipantId(experimentId: string, participantId: string): void {
  localStorage.setItem(
    `yeh.invitationIdentity.${encodeURIComponent(activeAccountStorageScope())}.${experimentId}`,
    participantId.trim(),
  )
}

export async function updateExperiment(
  researcherId: string,
  id: string,
  patch: Partial<ExperimentDraft>,
): Promise<ExperimentDraft | null> {
  const experiments = loadExperiments(researcherId)
  const existing = experiments.find((item) => item.id === id)
  if (!existing) return null
  const updated: ExperimentDraft = { ...existing, ...patch, researcherId, updatedAt: new Date().toISOString() }
  const next = experiments.map((item) => (item.id === id ? updated : item))

  try {
    await patchResearchExperiment(id, {
      status: patch.status,
      shareData: patch.shareData,
      shareAlgorithm: patch.shareAlgorithm,
      participantCount: patch.participantCount,
      updatedAt: updated.updatedAt,
    })
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error
    const database = loadExperimentDatabase(updated)
    await saveResearchExperimentDatabase(id, { experiment: updated, database })
    saveExperimentDatabase(database)
  }

  saveExperiments(next, researcherId)
  return updated
}

export function deleteExperiment(researcherId: string, id: string): void {
  saveExperiments(loadExperiments(researcherId).filter((item) => item.id !== id), researcherId)
  localStorage.removeItem(databaseStorageKey(id))
  deleteResearchExperiment(id).catch(() => {
    /* Local delete is immediate; backend deletion retries when implemented by the caller. */
  })
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const next = text[i + 1]
    if (ch === '"' && quoted && next === '"') {
      field += '"'
      i += 1
    } else if (ch === '"') {
      quoted = !quoted
    } else if (ch === ',' && !quoted) {
      row.push(field.trim())
      field = ''
    } else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && next === '\n') i += 1
      row.push(field.trim())
      if (row.some((cell) => cell.length > 0)) rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }

  row.push(field.trim())
  if (row.some((cell) => cell.length > 0)) rows.push(row)
  return rows
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
}

export const INTERACTION_IMPORT_TEMPLATE = [
  'interaction_id,user_id,video_id,event_type,rating,liked,watch_time_ms,clicked,feedback_value,text_feedback,algorithm_id,rank,recommendation_set_id,recommended_video_ids,recommendation_latency_ms,created_at,metadata',
  '',
].join('\n')

export interface InteractionImportValidation {
  valid: boolean
  rowCount: number
  userCount: number
  videoCount: number
  errors: string[]
}

export function validateInteractionImport(text: string): InteractionImportValidation {
  const rows = parseCsv(text)
  if (rows.length === 0) {
    return { valid: false, rowCount: 0, userCount: 0, videoCount: 0, errors: ['The feedback CSV is empty.'] }
  }

  const headers = rows[0] ?? []
  const normalizedHeaders = headers.map(normalizeHeader)
  const requiredColumns = [
    { label: 'user_id', normalized: 'userid' },
    { label: 'video_id', normalized: 'videoid' },
    { label: 'event_type', normalized: 'eventtype' },
  ]
  const missingColumns = requiredColumns
    .filter((column) => !normalizedHeaders.includes(column.normalized))
    .map((column) => column.label)
  if (missingColumns.length > 0) {
    return {
      valid: false,
      rowCount: 0,
      userCount: 0,
      videoCount: 0,
      errors: [`Missing required column${missingColumns.length === 1 ? '' : 's'}: ${missingColumns.join(', ')}.`],
    }
  }

  const duplicateHeaders = normalizedHeaders.filter(
    (header, index) => header && normalizedHeaders.indexOf(header) !== index,
  )
  if (duplicateHeaders.length > 0) {
    return {
      valid: false,
      rowCount: 0,
      userCount: 0,
      videoCount: 0,
      errors: [`Duplicate CSV column${duplicateHeaders.length === 1 ? '' : 's'}: ${Array.from(new Set(duplicateHeaders)).join(', ')}.`],
    }
  }

  const userIndex = normalizedHeaders.indexOf('userid')
  const videoIndex = normalizedHeaders.indexOf('videoid')
  const eventIndex = normalizedHeaders.indexOf('eventtype')
  const interactionIdIndex = normalizedHeaders.indexOf('interactionid')
  const errors: string[] = []
  const interactionIds = new Set<string>()
  const userIds = new Set<string>()
  const videoIds = new Set<string>()
  let rowCount = 0

  rows.slice(1).forEach((row, index) => {
    const rowNumber = index + 2
    const hasValue = row.some((cell) => cell.trim())
    if (!hasValue) return

    const missingValues = [
      !row[userIndex]?.trim() ? 'user_id' : '',
      !row[videoIndex]?.trim() ? 'video_id' : '',
      !row[eventIndex]?.trim() ? 'event_type' : '',
    ].filter(Boolean)
    if (missingValues.length > 0) {
      errors.push(`Row ${rowNumber} is missing ${missingValues.join(', ')}.`)
      return
    }

    if (row.length > headers.length && row.slice(headers.length).some((cell) => cell.trim())) {
      errors.push(`Row ${rowNumber} has more values than the header.`)
      return
    }

    const interactionId = interactionIdIndex >= 0 ? row[interactionIdIndex]?.trim() ?? '' : ''
    if (interactionId && interactionIds.has(interactionId)) {
      errors.push(`Row ${rowNumber} repeats interaction_id "${interactionId}".`)
      return
    }
    if (interactionId) interactionIds.add(interactionId)
    userIds.add(row[userIndex]!.trim())
    videoIds.add(row[videoIndex]!.trim())
    rowCount += 1
  })

  if (rowCount === 0 && errors.length === 0) errors.push('The feedback CSV does not contain any interaction rows.')
  return {
    valid: errors.length === 0,
    rowCount,
    userCount: userIds.size,
    videoCount: videoIds.size,
    errors,
  }
}

function findColumn(headers: string[], names: string[], fallback: number): number {
  const normalizedNames = new Set(names.map(normalizeHeader))
  const found = headers.findIndex((header) => normalizedNames.has(normalizeHeader(header)))
  return found >= 0 ? found : fallback
}

function hasAnyHeader(row: string[], names: string[]): boolean {
  const normalizedNames = new Set(names.map(normalizeHeader))
  return row.some((cell) => normalizedNames.has(normalizeHeader(cell)))
}

function csvCell(value: string | number | boolean | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function recordsToCsv<T extends Record<string, unknown>>(rows: T[], fallbackColumns: Array<keyof T & string>): string {
  const columns = rows.length > 0 ? (Object.keys(rows[0]!) as Array<keyof T & string>) : fallbackColumns
  return [
    columns.join(','),
    ...rows.map((row) => columns.map((column) => csvCell(row[column] as string | number | boolean | null | undefined)).join(',')),
  ].join('\n')
}

export function countNonEmptyLines(value: string): number {
  return value.split('\n').map((line) => line.trim()).filter(Boolean).length
}

export function csvToVideoLines(text: string): string[] {
  const rows = parseCsv(text)
  if (rows.length === 0) return []

  const idColumns = ['video_id', 'videoid', 'youtube_id', 'youtubeid', 'url', 'video_url', 'videourl', 'id']
  const titleColumns = ['title', 'video_title', 'videotitle', 'name']
  const firstRowHeaders = rows[0] ?? []
  const hasHeader = hasAnyHeader(firstRowHeaders, idColumns)
  const headers = hasHeader ? firstRowHeaders : []
  const dataRows = hasHeader ? rows.slice(1) : rows
  const idIndex = hasHeader ? findColumn(headers, idColumns, 0) : 0
  const titleIndex = hasHeader ? findColumn(headers, titleColumns, 1) : 1

  return dataRows
    .map((row) => {
      const id = row[idIndex]?.trim()
      if (!id) return null
      const title = row[titleIndex]?.trim()
      return title ? `${id} | ${title}` : id
    })
    .filter((line): line is string => line !== null)
}

function parseMaybeJsonLine(line: string): { id: string; title?: string } | null {
  if (!line.startsWith('{')) return null
  try {
    const parsed = JSON.parse(line) as { id?: unknown; videoId?: unknown; url?: unknown; title?: unknown }
    const id =
      typeof parsed.id === 'string'
        ? parsed.id
        : typeof parsed.videoId === 'string'
          ? parsed.videoId
          : typeof parsed.url === 'string'
            ? parsed.url
            : ''
    if (!id.trim()) return null
    return { id: id.trim(), title: typeof parsed.title === 'string' ? parsed.title.trim() : undefined }
  } catch {
    return null
  }
}

function splitVideoLine(line: string): { id: string; title?: string } {
  const json = parseMaybeJsonLine(line)
  if (json) return json

  const separator = line.includes('|') ? '|' : !line.startsWith('http') && line.includes(',') ? ',' : null
  if (!separator) return { id: line.trim() }

  const [id, ...titleParts] = line.split(separator)
  return { id: id.trim(), title: titleParts.join(separator).trim() || undefined }
}

function extractYouTubeId(value: string): string | null {
  const trimmed = value.trim()
  if (YOUTUBE_ID_RE.test(trimmed)) return trimmed

  try {
    const url = new URL(trimmed)
    const host = url.hostname.replace(/^www\./, '')
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
      const watchId = url.searchParams.get('v')
      if (watchId && YOUTUBE_ID_RE.test(watchId)) return watchId

      const parts = url.pathname.split('/').filter(Boolean)
      const marker = parts.findIndex((part) => part === 'shorts' || part === 'embed' || part === 'live')
      const pathId = marker >= 0 ? parts[marker + 1] : null
      if (pathId && YOUTUBE_ID_RE.test(pathId)) return pathId
    }

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0]
      if (id && YOUTUBE_ID_RE.test(id)) return id
    }
  } catch {
    /* Not a URL; fall through to unsupported. */
  }

  return null
}

function externalVideoTitle(sourceId: string, index: number, title?: string): string {
  const clean = title?.trim()
  return clean || `Study video ${index + 1} (${sourceId})`
}

export function publishedAlgorithmArmId(publicationId: string): string {
  return `published:${publicationId}`
}

export function experimentAlgorithmIds(
  experiment: Pick<ExperimentDraft, 'algorithms' | 'publishedAlgorithms' | 'customAlgorithmName'>,
): string[] {
  const publishedIds = (experiment.publishedAlgorithms ?? []).map((algorithm) => publishedAlgorithmArmId(algorithm.id))
  const ids = [...experiment.algorithms, ...publishedIds, experiment.customAlgorithmName.trim()].map((id) => id.trim()).filter(Boolean)
  const unique = new Map<string, string>()
  for (const id of ids) unique.set(id.toLowerCase(), id)
  return Array.from(unique.values()).length > 0 ? Array.from(unique.values()) : ['popularity']
}

export function effectiveAlgorithmAssignmentMode(
  experiment: Pick<ExperimentDraft, 'algorithmAssignmentMode'>,
): AlgorithmAssignmentMode {
  return experiment.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin'
}

function canonicalAlgorithmId(value: string | undefined, algorithmIds: string[]): string {
  const clean = value?.trim() ?? ''
  if (!clean) return ''
  return algorithmIds.find((algorithmId) => algorithmId.toLowerCase() === clean.toLowerCase()) ?? clean
}

function knownAlgorithmId(value: string | undefined, algorithmIds: string[]): string {
  const canonical = canonicalAlgorithmId(value, algorithmIds)
  return algorithmIds.some((algorithmId) => algorithmId.toLowerCase() === canonical.toLowerCase()) ? canonical : ''
}

export function parseExternalVideoIds(videoIds: string): ExternalVideoItem[] {
  return videoIds
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line, index) => {
      const parsed = splitVideoLine(line)
      const youtubeId = extractYouTubeId(parsed.id)
      if (youtubeId) {
        return {
          id: `youtube:${youtubeId}`,
          source: 'youtube',
          sourceId: youtubeId,
          raw: parsed.id,
          title: externalVideoTitle(youtubeId, index, parsed.title),
          thumbnailUrl: `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`,
          embedUrl: `https://www.youtube-nocookie.com/embed/${youtubeId}?rel=0&playsinline=1`,
          streamUrl: null,
        } satisfies ExternalVideoItem
      }

      if (DIRECT_VIDEO_URL_RE.test(parsed.id)) {
        return {
          id: `direct:${parsed.id}`,
          source: 'directUrl',
          sourceId: parsed.id,
          raw: parsed.id,
          title: externalVideoTitle(parsed.id, index, parsed.title),
          thumbnailUrl: null,
          embedUrl: null,
          streamUrl: parsed.id,
        } satisfies ExternalVideoItem
      }

      return {
        id: `unsupported:${index}:${parsed.id}`,
        source: 'unsupported',
        sourceId: parsed.id,
        raw: parsed.id,
        title: externalVideoTitle(parsed.id, index, parsed.title),
        thumbnailUrl: null,
        embedUrl: null,
        streamUrl: null,
      } satisfies ExternalVideoItem
    })
}

function configuredVideoIds(datasetMode: DatasetMode, values: string): string[] {
  const ids = datasetMode === 'existing'
    ? values
        .split('\n')
        .map((line) => splitVideoLine(line.trim()).id)
        .map((id) => {
          const youtubeId = extractYouTubeId(id)
          if (youtubeId) return `youtube:${youtubeId}`
          if (DIRECT_VIDEO_URL_RE.test(id)) return `direct:${id}`
          return id
        })
        .filter(Boolean)
    : parseExternalVideoIds(values).map((video) => video.id)
  return Array.from(new Set(ids))
}

export function experimentWarmupVideoIds(
  experiment: Pick<ExperimentDraft, 'datasetMode' | 'warmupVideoIds'>,
): string[] {
  return configuredVideoIds(experiment.datasetMode, experiment.warmupVideoIds)
}

export function experimentTrainingVideoIds(
  experiment: Pick<ExperimentDraft, 'datasetMode' | 'trainingVideoIds'>,
): string[] {
  return configuredVideoIds(experiment.datasetMode, experiment.trainingVideoIds)
}

function parseUserRows(userIds: string, experiment: ExperimentDraft): ExperimentUserRow[] {
  const rows = parseCsv(userIds)
  if (rows.length === 0) return []

  const algorithmIds = experimentAlgorithmIds(experiment)
  const manualAssignments = effectiveAlgorithmAssignmentMode(experiment) === 'manual'
  const idColumns = ['user_id', 'userid', 'participant_id', 'participantid', 'prolific_id', 'prolificid', 'id']
  const algorithmColumns = ['algorithm_id', 'algorithmid', 'algorithm', 'recommender_id', 'recommenderid', 'recommender']
  const profileColumns = ['profile', 'description', 'metadata', 'group', 'condition']
  const firstRow = rows[0] ?? []
  const hasHeader = hasAnyHeader(firstRow, idColumns)
  const headers = hasHeader ? firstRow : []
  const dataRows = hasHeader ? rows.slice(1) : rows
  const idIndex = hasHeader ? findColumn(headers, idColumns, 0) : 0
  const algorithmIndex = hasHeader ? findColumn(headers, algorithmColumns, -1) : -1
  const profileIndex = hasHeader ? findColumn(headers, profileColumns, -1) : -1

  return dataRows
    .map((row): ExperimentUserRow | null => {
      const userId = row[idIndex]?.trim()
      if (!userId) return null
      const noHeaderAlgorithm = !hasHeader && knownAlgorithmId(row[1], algorithmIds)
      const parsedAlgorithmId = manualAssignments
        ? knownAlgorithmId(row[algorithmIndex >= 0 ? algorithmIndex : noHeaderAlgorithm ? 1 : -1], algorithmIds)
        : ''
      const fallbackProfileIndex = hasHeader ? -1 : noHeaderAlgorithm ? 2 : 1
      const parsedProfile = row[profileIndex >= 0 ? profileIndex : fallbackProfileIndex]?.trim() ?? ''
      return {
        experimentId: experiment.id,
        userId,
        source: 'imported',
        profile: parsedProfile,
        contactAgain: false,
        algorithmId: parsedAlgorithmId,
        assignmentSource: parsedAlgorithmId ? 'manual' : 'unassigned',
        joinedAt: '',
      } satisfies ExperimentUserRow
    })
    .filter((row): row is ExperimentUserRow => row !== null)
}

export interface ManualAssignmentValidation {
  valid: boolean
  rowCount: number
  errors: string[]
}

export function validateManualAlgorithmAssignments(
  userIds: string,
  algorithmIds: string[],
): ManualAssignmentValidation {
  const rows = parseCsv(userIds)
  if (rows.length === 0) return { valid: false, rowCount: 0, errors: ['Add at least one participant assignment.'] }
  const idColumns = ['user_id', 'userid', 'participant_id', 'participantid', 'prolific_id', 'prolificid', 'id']
  const algorithmColumns = ['algorithm_id', 'algorithmid', 'algorithm', 'recommender_id', 'recommenderid', 'recommender']
  const firstRow = rows[0] ?? []
  const hasHeader = hasAnyHeader(firstRow, idColumns)
  const headers = hasHeader ? firstRow : []
  const dataRows = hasHeader ? rows.slice(1) : rows
  const idIndex = hasHeader ? findColumn(headers, idColumns, -1) : 0
  const algorithmIndex = hasHeader ? findColumn(headers, algorithmColumns, -1) : 1
  const errors: string[] = []
  if (idIndex < 0) errors.push('Add a participant_id column.')
  if (algorithmIndex < 0) errors.push('Add an algorithm_id column.')
  const seen = new Set<string>()
  dataRows.forEach((row, index) => {
    const line = index + (hasHeader ? 2 : 1)
    const participantId = idIndex >= 0 ? row[idIndex]?.trim() ?? '' : ''
    const algorithmId = algorithmIndex >= 0 ? row[algorithmIndex]?.trim() ?? '' : ''
    if (!participantId) errors.push(`Row ${line} is missing participant_id.`)
    else if (seen.has(participantId.toLowerCase())) errors.push(`Row ${line} duplicates participant ${participantId}.`)
    else seen.add(participantId.toLowerCase())
    if (!algorithmId) errors.push(`Row ${line} is missing algorithm_id.`)
    else if (!knownAlgorithmId(algorithmId, algorithmIds)) errors.push(`Row ${line} uses unknown algorithm_id “${algorithmId}”.`)
  })
  return { valid: errors.length === 0 && dataRows.length > 0, rowCount: dataRows.length, errors }
}

function parseImportedMetadata(value: string): Record<string, unknown> {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    /* Preserve non-JSON metadata below. */
  }
  return { importedMetadata: value }
}

function parseInteractionRows(interactions: string, experiment: ExperimentDraft): ExperimentInteractionRow[] {
  const rows = parseCsv(interactions)
  if (rows.length === 0) return []

  const userColumns = [
    'user_id',
    'userid',
    'user',
    'participant_id',
    'participantid',
    'participant',
    'prolific_id',
    'prolificid',
    'subject_id',
    'subjectid',
    'subject',
  ]
  const videoColumns = [
    'video_id',
    'videoid',
    'video',
    'youtube_id',
    'youtubeid',
    'item_id',
    'itemid',
    'item',
    'content_id',
    'contentid',
    'content',
  ]
  const ratingColumns = ['rating', 'rating_value', 'ratingvalue', 'score']
  const eventColumns = ['event_type', 'eventtype', 'feedback_type', 'feedbacktype', 'interaction_type', 'interactiontype', 'action', 'type', 'event']
  const genericValueColumns = ['feedback_value', 'feedbackvalue', 'interaction_value', 'interactionvalue', 'value', 'response', 'answer']
  const watchColumns = ['watch_time_ms', 'watchtimems', 'watch_time', 'watchtime', 'duration_ms', 'durationms']
  const watchSecondsColumns = ['watch_time_seconds', 'watchtimeseconds', 'watch_seconds', 'watchseconds', 'duration_seconds', 'durationseconds', 'dwell_time_seconds', 'dwelltimeseconds']
  const likedColumns = ['liked', 'like', 'reaction']
  const clickColumns = ['clicked', 'click', 'selected', 'selection']
  const algorithmColumns = ['algorithm_id', 'algorithmid', 'algorithm', 'ranker']
  const rankColumns = ['rank', 'position']
  const recommendationSetColumns = ['recommendation_set_id', 'recommendationsetid', 'recommendation_set', 'recs_set_id']
  const recommendedIdColumns = ['recommended_video_ids', 'recommendedvideoids', 'recommended_ids', 'recommendations', 'recommended_videos']
  const latencyColumns = ['recommendation_latency_ms', 'recommendationlatencyms', 'latency_ms', 'latency']
  const textColumns = ['text_feedback', 'textfeedback', 'feedback_text', 'feedback', 'comment']
  const metadataColumns = ['metadata', 'context', 'extra']
  const timeColumns = ['created_at', 'createdat', 'timestamp', 'time']
  const interactionIdColumns = ['interaction_id', 'interactionid', 'event_id', 'eventid']
  const firstRow = rows[0] ?? []
  const knownColumns = [
    ...userColumns,
    ...videoColumns,
    ...ratingColumns,
    ...eventColumns,
    ...genericValueColumns,
    ...watchColumns,
    ...watchSecondsColumns,
    ...likedColumns,
    ...clickColumns,
    ...algorithmColumns,
    ...rankColumns,
    ...recommendationSetColumns,
    ...recommendedIdColumns,
    ...latencyColumns,
    ...textColumns,
    ...metadataColumns,
    ...timeColumns,
    ...interactionIdColumns,
  ]
  const hasHeader = hasAnyHeader(firstRow, knownColumns)
  const headers = hasHeader ? firstRow : []
  const dataRows = hasHeader ? rows.slice(1) : rows

  const userIndex = hasHeader ? findColumn(headers, userColumns, 0) : 0
  const videoIndex = hasHeader ? findColumn(headers, videoColumns, 1) : 1
  const ratingIndex = hasHeader ? findColumn(headers, ratingColumns, -1) : 2
  const eventIndex = hasHeader ? findColumn(headers, eventColumns, -1) : -1
  const genericValueIndex = hasHeader ? findColumn(headers, genericValueColumns, -1) : -1
  const watchIndex = hasHeader ? findColumn(headers, watchColumns, -1) : -1
  const watchSecondsIndex = hasHeader ? findColumn(headers, watchSecondsColumns, -1) : -1
  const likedIndex = hasHeader ? findColumn(headers, likedColumns, -1) : -1
  const clickIndex = hasHeader ? findColumn(headers, clickColumns, -1) : -1
  const algorithmIndex = hasHeader ? findColumn(headers, algorithmColumns, -1) : -1
  const rankIndex = hasHeader ? findColumn(headers, rankColumns, -1) : -1
  const recommendationSetIndex = hasHeader ? findColumn(headers, recommendationSetColumns, -1) : -1
  const recommendedIdIndex = hasHeader ? findColumn(headers, recommendedIdColumns, -1) : -1
  const latencyIndex = hasHeader ? findColumn(headers, latencyColumns, -1) : -1
  const textIndex = hasHeader ? findColumn(headers, textColumns, -1) : -1
  const metadataIndex = hasHeader ? findColumn(headers, metadataColumns, -1) : -1
  const timeIndex = hasHeader ? findColumn(headers, timeColumns, -1) : -1
  const interactionIdIndex = hasHeader ? findColumn(headers, interactionIdColumns, -1) : -1
  const mappedIndexes = new Set([
    userIndex,
    videoIndex,
    ratingIndex,
    eventIndex,
    genericValueIndex,
    watchIndex,
    watchSecondsIndex,
    likedIndex,
    clickIndex,
    algorithmIndex,
    rankIndex,
    recommendationSetIndex,
    recommendedIdIndex,
    latencyIndex,
    textIndex,
    metadataIndex,
    timeIndex,
    interactionIdIndex,
  ].filter((index) => index >= 0))

  return dataRows
    .map((row, index): ExperimentInteractionRow | null => {
      const userId = row[userIndex]?.trim() ?? ''
      const videoId = row[videoIndex]?.trim() ?? ''
      if (!userId || !videoId) return null
      const explicitEventType = eventIndex >= 0 ? row[eventIndex]?.trim() ?? '' : ''
      const genericValue = genericValueIndex >= 0 ? row[genericValueIndex]?.trim() ?? '' : ''
      const directRating = ratingIndex >= 0 ? row[ratingIndex]?.trim() ?? '' : ''
      const directLiked = likedIndex >= 0 ? row[likedIndex]?.trim() ?? '' : ''
      const directWatchTime = watchIndex >= 0 ? row[watchIndex]?.trim() ?? '' : ''
      const watchSeconds = watchSecondsIndex >= 0 ? Number(row[watchSecondsIndex]?.trim()) : Number.NaN
      const directText = textIndex >= 0 ? row[textIndex]?.trim() ?? '' : ''
      const clicked = clickIndex >= 0 ? row[clickIndex]?.trim() ?? '' : ''
      const normalizedEventType = normalizeHeader(explicitEventType)
      const eventType = explicitEventType || (
        directRating ? 'rating'
          : directLiked ? 'like_dislike'
            : directWatchTime || Number.isFinite(watchSeconds) ? 'watch_time'
              : directText ? 'text_feedback'
                : clicked ? 'click'
                  : 'feedback'
      )
      const extraMetadata = hasHeader
        ? Object.fromEntries(headers
            .map((header, columnIndex) => [header.trim(), row[columnIndex]?.trim() ?? '', columnIndex] as const)
            .filter(([header, value, columnIndex]) => header && value && !mappedIndexes.has(columnIndex))
            .map(([header, value]) => [header, value]))
        : {}
      const importedMetadata = metadataIndex >= 0 ? row[metadataIndex]?.trim() ?? '' : ''
      const metadata = {
        ...parseImportedMetadata(importedMetadata),
        ...extraMetadata,
        ...(genericValue ? { feedbackValue: genericValue } : {}),
        ...(clicked ? { clicked } : {}),
      }
      return {
        experimentId: experiment.id,
        interactionId: interactionIdIndex >= 0 ? row[interactionIdIndex]?.trim() || `imported-${index + 1}` : `imported-${index + 1}`,
        userId,
        videoId,
        eventType,
        rating: directRating || (normalizedEventType === 'rating' ? genericValue : ''),
        liked: directLiked || (
          normalizedEventType === 'like' || normalizedEventType === 'dislike'
            ? genericValue || explicitEventType
            : normalizedEventType === 'likedislike'
              ? genericValue
              : ''
        ),
        watchTimeMs: directWatchTime || (Number.isFinite(watchSeconds) ? String(Math.max(0, Math.round(watchSeconds * 1000))) : normalizedEventType === 'watchtime' ? genericValue : ''),
        algorithmId: algorithmIndex >= 0 ? row[algorithmIndex]?.trim() ?? '' : '',
        rank: rankIndex >= 0 ? row[rankIndex]?.trim() ?? '' : '',
        recommendationSetId: recommendationSetIndex >= 0 ? row[recommendationSetIndex]?.trim() ?? '' : '',
        recommendedVideoIds: normalizeRecommendedVideoIds(recommendedIdIndex >= 0 ? row[recommendedIdIndex]?.trim() ?? '' : ''),
        recommendationLatencyMs: latencyIndex >= 0 ? row[latencyIndex]?.trim() ?? '' : '',
        textFeedback: directText || (normalizedEventType === 'text' || normalizedEventType === 'textfeedback' ? genericValue : ''),
        createdAt: timeIndex >= 0 ? row[timeIndex]?.trim() ?? '' : '',
        source: 'imported',
        metadata: Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : '',
      } satisfies ExperimentInteractionRow
    })
    .filter((row): row is ExperimentInteractionRow => row !== null)
}

function videoRowsForExperiment(
  experiment: ExperimentDraft,
  interactions: ExperimentInteractionRow[],
): ExperimentVideoRow[] {
  const trainingVideoIds = experiment.experimentPurpose === 'training'
    ? experiment.trainingVideoIds
    : ''
  const configuredVideos = parseExternalVideoIds(
    `${experiment.warmupVideoIds}\n${trainingVideoIds}`,
  )

  if (experiment.datasetMode === 'existing') {
    return [
      {
        experimentId: experiment.id,
        videoId: 'platform-feed',
        source: 'platform',
        sourceId: 'platform-feed',
        title: experiment.datasetName || 'Platform video dataset',
        url: '/videos?sort=recommended',
        ...videoEnrichmentDefaults('skipped'),
        thumbnailUrl: '',
        datasetName: experiment.datasetName || 'Platform dataset',
        position: 1,
        playable: true,
      },
      ...configuredVideos
        .filter((video) => video.source !== 'unsupported')
        .map((video, index) => ({
          experimentId: experiment.id,
          videoId: video.id,
          source: video.source,
          sourceId: video.sourceId,
          title: video.title,
          url: video.streamUrl ?? video.embedUrl ?? video.raw,
          ...videoEnrichmentDefaults('pending'),
          providerUrl: video.raw,
          thumbnailUrl: video.thumbnailUrl ?? '',
          datasetName: experiment.datasetName,
          position: index + 2,
          playable: true,
        })),
    ]
  }

  const importedInteractionVideoIds = experiment.datasetMode === 'interactions'
    ? interactions.map((interaction) => interaction.videoId).filter(Boolean).join('\n')
    : ''
  const videos = parseExternalVideoIds(
    `${experiment.warmupVideoIds}\n${trainingVideoIds}\n${experiment.videoIds}\n${importedInteractionVideoIds}`,
  )
  const uniqueVideos = Array.from(new Map(videos.map((video) => [video.id, video])).values())
  return uniqueVideos.map((video, index) => ({
    experimentId: experiment.id,
    videoId: video.id,
    source: video.source,
    sourceId: video.sourceId,
    title: video.title,
    url: video.streamUrl ?? video.embedUrl ?? video.raw,
    ...videoEnrichmentDefaults(video.source === 'unsupported' ? 'skipped' : 'pending'),
    providerUrl: video.raw,
    thumbnailUrl: video.thumbnailUrl ?? '',
    datasetName: experiment.datasetName,
    position: index + 1,
    playable: video.source !== 'unsupported',
  }))
}

function userRowsForExperiment(experiment: ExperimentDraft, interactions: ExperimentInteractionRow[]): ExperimentUserRow[] {
  const users = parseUserRows(experiment.userIds, experiment)
  const seen = new Set(users.map((user) => user.userId))
  const algorithmIds = experimentAlgorithmIds(experiment)
  for (const interaction of interactions) {
    if (!interaction.userId || seen.has(interaction.userId)) continue
    seen.add(interaction.userId)
    const algorithmId = knownAlgorithmId(interaction.algorithmId, algorithmIds)
    users.push({
      experimentId: experiment.id,
      userId: interaction.userId,
      source: 'interaction',
      profile: '',
      contactAgain: false,
      algorithmId,
      assignmentSource: algorithmId ? 'manual' : 'unassigned',
      joinedAt: interaction.createdAt,
    })
  }
  if (experiment.participantMode === 'synthetic') {
    for (const persona of experiment.syntheticPersonas) {
      for (let run = 1; run <= persona.runCount; run += 1) {
        users.push({
          experimentId: experiment.id,
          userId: `synthetic-${persona.id}-run-${run}`,
          source: 'synthetic',
          profile: `${persona.name}: ${persona.description}`,
          contactAgain: false,
          algorithmId: '',
          assignmentSource: 'unassigned',
          joinedAt: '',
        })
      }
    }
  }
  if (users.length === 0 && experiment.participantMode === 'openCode') {
    users.push({
      experimentId: experiment.id,
      userId: 'open-code-participants',
      source: 'open',
      profile: 'Participants join with the experiment code.',
      contactAgain: false,
      algorithmId: '',
      assignmentSource: 'unassigned',
      joinedAt: '',
    })
  }
  return users
}

function algorithmRowsForExperiment(experiment: ExperimentDraft): ExperimentAlgorithmRow[] {
  const baselineRows = experiment.algorithms.map((algorithmId) => ({
    experimentId: experiment.id,
    algorithmId,
    label: BASELINE_ALGORITHMS.find((algorithm) => algorithm.id === algorithmId)?.label ?? algorithmId,
    source: 'baseline',
    shared: experiment.shareAlgorithm,
    trainBeforeStart: experiment.trainBeforeStart,
    warmupInteractions: experiment.warmupInteractions,
  }) satisfies ExperimentAlgorithmRow)

  const publishedRows = experiment.publishedAlgorithms.map((algorithm) => ({
    experimentId: experiment.id,
    algorithmId: publishedAlgorithmArmId(algorithm.id),
    label: `${algorithm.name} v${algorithm.version}`,
    source: 'published',
    shared: true,
    trainBeforeStart: experiment.trainBeforeStart,
    warmupInteractions: experiment.warmupInteractions,
  }) satisfies ExperimentAlgorithmRow)

  if (!experiment.customAlgorithmName.trim()) return [...baselineRows, ...publishedRows]
  return [
    ...baselineRows,
    ...publishedRows,
    {
      experimentId: experiment.id,
      algorithmId: experiment.customAlgorithmName.trim(),
      label: experiment.customAlgorithmName.trim(),
      source: 'custom',
      shared: experiment.shareAlgorithm,
      trainBeforeStart: experiment.trainBeforeStart,
      warmupInteractions: experiment.warmupInteractions,
    },
  ]
}

function feedbackQuestionRowsForExperiment(experiment: ExperimentDraft): ExperimentFeedbackQuestionRow[] {
  return experiment.questions.map((question, index) => ({
    experimentId: experiment.id,
    questionId: question.id,
    text: question.text,
    type: question.type,
    position: index + 1,
  }))
}

export function buildExperimentDatabase(experiment: ExperimentDraft): ExperimentDatabase {
  const interactions = parseInteractionRows(experiment.interactions, experiment)
  const videos = videoRowsForExperiment(experiment, interactions)
  return {
    experiment: {
      id: experiment.id,
      code: experiment.code,
      name: experiment.name,
      researcherId: experiment.researcherId ?? '',
      status: experiment.status,
      datasetMode: experiment.datasetMode,
      videoFormat: experiment.videoFormat,
      preFilterMethods: experiment.preFilterMethods,
      postFilterMethods: experiment.postFilterMethods,
      customPreFilterName: experiment.customPreFilterName,
      customPostFilterName: experiment.customPostFilterName,
      createdAt: experiment.createdAt,
      updatedAt: experiment.updatedAt,
    },
    videos,
    users: userRowsForExperiment(experiment, interactions),
    interactions,
    algorithms: algorithmRowsForExperiment(experiment),
    feedbackQuestions: feedbackQuestionRowsForExperiment(experiment),
    questionnaireResponses: [],
    syntheticLlmCalls: [],
  }
}

function parseStoredDatabase(raw: string | null): ExperimentDatabase | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const candidate = 'database' in parsed ? (parsed as { database?: unknown }).database : parsed
    if (!candidate || typeof candidate !== 'object') return null
    const database = candidate as Partial<ExperimentDatabase>
    if (!database.experiment || !Array.isArray(database.videos) || !Array.isArray(database.users)) return null
    return database as ExperimentDatabase
  } catch {
    return null
  }
}

function mergeRows<T>(baseRows: T[], storedRows: T[] | undefined, getKey: (row: T) => string): T[] {
  const rows = new Map<string, T>()
  for (const row of baseRows) {
    const key = getKey(row)
    if (key) rows.set(key, row)
  }
  for (const row of storedRows ?? []) {
    const key = getKey(row)
    if (key) rows.set(key, row)
  }
  return Array.from(rows.values())
}

function normalizeExperimentUserRow(row: ExperimentUserRow): ExperimentUserRow {
  const assignmentSource = ASSIGNMENT_SOURCES.has(row.assignmentSource) ? row.assignmentSource : 'unassigned'
  return {
    ...row,
    algorithmId: row.algorithmId ?? '',
    assignmentSource,
    joinedAt: row.joinedAt ?? '',
  }
}

function normalizeExperimentVideoRow(row: ExperimentVideoRow): ExperimentVideoRow {
  return {
    ...videoEnrichmentDefaults(row.enrichmentStatus || 'pending'),
    ...row,
    providerUrl: row.providerUrl ?? '',
    description: row.description ?? '',
    channelTitle: row.channelTitle ?? '',
    publishedAt: row.publishedAt ?? '',
    durationSeconds: Number.isFinite(row.durationSeconds) ? row.durationSeconds : 0,
    viewCount: row.viewCount ?? '',
    likeCount: row.likeCount ?? '',
    commentCount: row.commentCount ?? '',
    tags: row.tags ?? '',
    metadataJson: row.metadataJson ?? '',
    enrichmentStatus: row.enrichmentStatus ?? 'pending',
    enrichedAt: row.enrichedAt ?? '',
    enrichmentError: row.enrichmentError ?? '',
  }
}

function normalizeExperimentInteractionRow(row: ExperimentInteractionRow): ExperimentInteractionRow {
  const normalized = { ...row } as ExperimentInteractionRow & { recommendedVideoTitles?: string }
  delete normalized.recommendedVideoTitles
  normalized.recommendedVideoIds = normalizeRecommendedVideoIds(normalized.recommendedVideoIds ?? '')
  return normalized
}

function mergeExperimentDatabases(base: ExperimentDatabase, stored: ExperimentDatabase | null): ExperimentDatabase {
  if (!stored) return base
  const storedInteractions = (stored.interactions ?? []).filter(
    (row) => row.source === 'runtime' || base.interactions.length === 0,
  )
  return {
    ...base,
    videos: mergeRows(base.videos, stored.videos, (row) => row.videoId).map(normalizeExperimentVideoRow),
    users: mergeRows(base.users, stored.users, (row) => row.userId).map(normalizeExperimentUserRow),
    interactions: mergeRows(base.interactions, storedInteractions, (row) => row.interactionId).map(normalizeExperimentInteractionRow),
    algorithms: mergeRows(base.algorithms, stored.algorithms, (row) => row.algorithmId),
    feedbackQuestions: mergeRows(base.feedbackQuestions, stored.feedbackQuestions, (row) => row.questionId),
    questionnaireResponses: mergeRows(
      base.questionnaireResponses,
      stored.questionnaireResponses,
      (row) => `${row.participantId}:${row.questionId}`,
    ),
    syntheticLlmCalls: mergeRows(
      base.syntheticLlmCalls,
      stored.syntheticLlmCalls,
      (row) => row.callId,
    ),
  }
}

export function loadExperimentDatabase(experiment: ExperimentDraft): ExperimentDatabase {
  const scoped = localStorage.getItem(databaseStorageKey(experiment.id))
  const legacy = experiment.researcherId === activeAccountStorageScope()
    ? localStorage.getItem(legacyDatabaseStorageKey(experiment.id))
    : null
  return mergeExperimentDatabases(
    buildExperimentDatabase(experiment),
    parseStoredDatabase(scoped ?? legacy),
  )
}

export function saveExperimentDatabase(database: ExperimentDatabase): void {
  localStorage.setItem(databaseStorageKey(database.experiment.id), JSON.stringify({
    ...database,
    interactions: database.interactions.map(normalizeExperimentInteractionRow),
  }))
}

export function isExperimentDatabase(value: unknown): value is ExperimentDatabase {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<ExperimentDatabase>
  return Boolean(candidate.experiment) &&
    Array.isArray(candidate.videos) &&
    Array.isArray(candidate.users) &&
    Array.isArray(candidate.interactions) &&
    Array.isArray(candidate.algorithms) &&
    Array.isArray(candidate.feedbackQuestions) &&
    Array.isArray(candidate.questionnaireResponses) &&
    Array.isArray(candidate.syntheticLlmCalls)
}

export async function loadExperimentDatabaseFromBackend(experiment: ExperimentDraft): Promise<ExperimentDatabase | null> {
  const response = await getResearchExperimentDatabase(experiment.id)
  if (!isExperimentDraft(response.experiment) || !isExperimentDatabase(response.database)) return null
  const database = mergeExperimentDatabases(buildExperimentDatabase(experiment), response.database)
  saveExperimentDatabase(database)
  return database
}

export async function loadPublishedExperimentByCodeFromBackend(
  code: string,
): Promise<{ experiment: ExperimentDraft; database: ExperimentDatabase } | null> {
  const response = await getResearchExperimentByCode(code)
  if (!isExperimentDraft(response.experiment) || !isExperimentDatabase(response.database)) return null
  const experiment = normalizeExperimentDraft(response.experiment)
  const database = mergeExperimentDatabases(buildExperimentDatabase(experiment), response.database)
  saveExperimentDatabase(database)
  return { experiment, database }
}

export function hydrateExternalVideoItemsFromDatabase(
  experiment: ExperimentDraft,
  items: ExternalVideoItem[],
): ExperimentDisplayVideoItem[] {
  const database = loadExperimentDatabase(experiment)
  const byVideoId = new Map(database.videos.map((video) => [video.videoId, video]))
  const bySource = new Map(database.videos.map((video) => [`${video.source}:${video.sourceId}`, video]))

  return items.map((item) => {
    const row = byVideoId.get(item.id) ?? bySource.get(`${item.source}:${item.sourceId}`)
    return {
      ...item,
      title: row?.title || item.title,
      thumbnailUrl: row?.thumbnailUrl || item.thumbnailUrl,
      providerUrl: row?.providerUrl || item.raw,
      description: row?.description ?? '',
      channelTitle: row?.channelTitle ?? '',
      publishedAt: row?.publishedAt ?? '',
      durationSeconds: row?.durationSeconds ?? 0,
      viewCount: row?.viewCount ?? '',
      likeCount: row?.likeCount ?? '',
      commentCount: row?.commentCount ?? '',
      tags: row?.tags ?? '',
      metadataJson: row?.metadataJson ?? '',
      enrichmentStatus: row?.enrichmentStatus ?? 'pending',
      enrichedAt: row?.enrichedAt ?? '',
      enrichmentError: row?.enrichmentError ?? '',
      playable: row?.playable ?? item.source !== 'unsupported',
    }
  })
}

export function existingDatasetVideoItems(experiment: ExperimentDraft): ExperimentDisplayVideoItem[] {
  return loadExperimentDatabase(experiment).videos
    .filter((row) => row.videoId !== 'platform-feed')
    .sort((left, right) => left.position - right.position)
    .map((row, index) => {
      const providerValue = row.providerUrl || row.sourceId || row.url
      const parsedExternal = row.source === 'youtube' || row.source === 'directUrl'
        ? parseExternalVideoIds(providerValue)[0]
        : undefined
      return {
        id: row.videoId,
        source: row.source,
        sourceId: row.sourceId,
        raw: providerValue,
        title: row.title || `Dataset video ${index + 1}`,
        thumbnailUrl: row.thumbnailUrl || parsedExternal?.thumbnailUrl || null,
        embedUrl: row.source === 'youtube' ? parsedExternal?.embedUrl ?? row.url : null,
        streamUrl: row.source === 'directUrl' ? parsedExternal?.streamUrl ?? row.url : null,
        providerUrl: row.providerUrl,
        description: row.description,
        channelTitle: row.channelTitle,
        publishedAt: row.publishedAt,
        durationSeconds: row.durationSeconds,
        viewCount: row.viewCount,
        likeCount: row.likeCount,
        commentCount: row.commentCount,
        tags: row.tags,
        metadataJson: row.metadataJson,
        enrichmentStatus: row.enrichmentStatus,
        enrichedAt: row.enrichedAt,
        enrichmentError: row.enrichmentError,
        playable: row.playable,
      }
    })
}

function isVideoEnrichmentSummary(value: unknown): value is VideoEnrichmentSummary {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<VideoEnrichmentSummary>
  return typeof candidate.scanned === 'number' &&
    typeof candidate.enriched === 'number' &&
    typeof candidate.partial === 'number' &&
    typeof candidate.skipped === 'number' &&
    typeof candidate.failed === 'number'
}

export async function enrichExperimentVideosFromBackend(
  experiment: ExperimentDraft,
  youtubeApiKey = '',
): Promise<VideoEnrichmentSummary | null> {
  const response = await enrichResearchExperimentVideos(experiment.id, {
    force: true,
    limit: 500,
    youtubeApiKey: youtubeApiKey.trim(),
  })
  if (isExperimentDatabase(response.database)) {
    const database = mergeExperimentDatabases(buildExperimentDatabase(experiment), response.database)
    saveExperimentDatabase(database)
  }
  return isVideoEnrichmentSummary(response.summary) ? response.summary : null
}

function valueToString(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return ''
  return String(value)
}

function metadataToString(metadata: Record<string, unknown> | undefined): string {
  if (!metadata || Object.keys(metadata).length === 0) return ''
  try {
    return JSON.stringify(metadata)
  } catch {
    return ''
  }
}

function normalizeRecommendedVideoId(videoId: string): string {
  return videoId.trim().replace(/^youtube:/i, '')
}

function normalizeRecommendedVideoIds(videoIds: string): string {
  return videoIds.split('|').map(normalizeRecommendedVideoId).filter(Boolean).join('|')
}

function recommendationIds(recommendedVideos: RecommendationVideoInput[]): string {
  return recommendedVideos.map((video) => normalizeRecommendedVideoId(video.videoId)).filter(Boolean).join('|')
}

function isParticipantUserRow(row: ExperimentUserRow): boolean {
  return Boolean(row.userId.trim()) && row.source !== 'open' && row.source !== 'synthetic'
}

function chooseParticipantAlgorithm(
  database: ExperimentDatabase,
  experiment: ExperimentDraft,
  userId: string,
): Pick<ExperimentParticipantAssignment, 'algorithmId' | 'assignmentMode' | 'assignmentSource'> {
  const algorithmIds = experimentAlgorithmIds(experiment)
  const assignmentMode = effectiveAlgorithmAssignmentMode(experiment)
  const existing = database.users.find((user) => user.userId === userId)
  const existingAlgorithmId = knownAlgorithmId(existing?.algorithmId, algorithmIds)

  if (algorithmIds.length === 1) {
    return { algorithmId: algorithmIds[0]!, assignmentMode, assignmentSource: 'single' }
  }

  if (assignmentMode === 'manual') {
    return existingAlgorithmId
      ? { algorithmId: existingAlgorithmId, assignmentMode, assignmentSource: 'manual' }
      : { algorithmId: algorithmIds[0]!, assignmentMode, assignmentSource: 'fallback' }
  }

  if (existingAlgorithmId && existing?.assignmentSource === 'roundRobin') {
    return { algorithmId: existingAlgorithmId, assignmentMode, assignmentSource: 'roundRobin' }
  }

  const assignedCount = database.users.filter((user) => {
    if (user.userId === userId || !isParticipantUserRow(user)) return false
    if (!user.joinedAt || !knownAlgorithmId(user.algorithmId, algorithmIds)) return false
    return user.assignmentSource === 'roundRobin' || user.assignmentSource === 'single' || user.assignmentSource === 'fallback'
  }).length

  return {
    algorithmId: algorithmIds[assignedCount % algorithmIds.length]!,
    assignmentMode,
    assignmentSource: 'roundRobin',
  }
}

function upsertParticipantAssignment(
  database: ExperimentDatabase,
  experiment: ExperimentDraft,
  input: { userId: string; userProfile?: string; contactAgain?: boolean; createdAt?: string },
): ExperimentParticipantAssignment {
  const userId = input.userId.trim() || 'unknown-participant'
  const createdAt = input.createdAt ?? new Date().toISOString()
  const assignment = chooseParticipantAlgorithm(database, experiment, userId)
  const existingIndex = database.users.findIndex((user) => user.userId === userId)

  if (existingIndex >= 0) {
    const existing = database.users[existingIndex]!
    database.users[existingIndex] = {
      ...existing,
      profile: existing.profile || input.userProfile?.trim() || '',
      contactAgain: existing.contactAgain || input.contactAgain || false,
      algorithmId: assignment.algorithmId,
      assignmentSource: assignment.assignmentSource,
      joinedAt: existing.joinedAt || createdAt,
    }
  } else {
    database.users.push({
      experimentId: experiment.id,
      userId,
      source: 'interaction',
      profile: input.userProfile?.trim() ?? '',
      contactAgain: input.contactAgain ?? false,
      algorithmId: assignment.algorithmId,
      assignmentSource: assignment.assignmentSource,
      joinedAt: createdAt,
    })
  }

  return { userId, ...assignment }
}

function updateExperimentParticipantCount(experiment: ExperimentDraft, database: ExperimentDatabase): void {
  if (!experiment.researcherId) return
  const runtimeUsers = new Set(
    database.interactions
      .filter((row) => row.source === 'runtime' && row.userId.trim())
      .map((row) => row.userId.trim()),
  )
  for (const user of database.users) {
    if (isParticipantUserRow(user) && user.joinedAt) runtimeUsers.add(user.userId.trim())
  }
  const participantCount = runtimeUsers.size
  if (participantCount === 0) return

  const next = loadExperiments(experiment.researcherId).map((item) =>
    item.id === experiment.id
      ? { ...item, participantCount: Math.max(item.participantCount, participantCount) }
      : item,
  )
  saveExperiments(next, experiment.researcherId)
}

export async function assignParticipantAlgorithm(
  experiment: ExperimentDraft,
  input: { userId: string; userProfile?: string; contactAgain?: boolean },
): Promise<ExperimentParticipantAssignment> {
  const response = await assignResearchExperimentParticipant(experiment.id, {
    participantId: input.userId,
    profile: input.userProfile,
    contactAgain: input.contactAgain,
  })
  const algorithmIds = experimentAlgorithmIds(experiment)
  const algorithmId = knownAlgorithmId(response.algorithmId, algorithmIds)
  if (!algorithmId) throw new Error('The server returned an algorithm that is not configured for this study.')
  const assignment: ExperimentParticipantAssignment = {
    userId: response.participantId,
    algorithmId,
    assignmentMode: effectiveAlgorithmAssignmentMode(experiment),
    assignmentSource: ASSIGNMENT_SOURCES.has(response.assignmentSource) ? response.assignmentSource : 'unassigned',
  }
  const database = loadExperimentDatabase(experiment)
  const existingIndex = database.users.findIndex((user) => user.userId === assignment.userId)
  const row: ExperimentUserRow = {
    experimentId: experiment.id,
    userId: assignment.userId,
    source: existingIndex >= 0 ? database.users[existingIndex]!.source : 'interaction',
    profile: input.userProfile?.trim() ?? '',
    contactAgain: input.contactAgain ?? false,
    algorithmId: assignment.algorithmId,
    assignmentSource: assignment.assignmentSource,
    joinedAt: existingIndex >= 0 ? database.users[existingIndex]!.joinedAt : new Date().toISOString(),
  }
  if (existingIndex >= 0) database.users[existingIndex] = { ...database.users[existingIndex]!, ...row }
  else database.users.push(row)
  saveExperimentDatabase(database)
  return assignment
}

export function rankExperimentCandidates(
  _experiment: ExperimentDraft,
  input: {
    userId: string
    algorithmId: string
    candidates: ExperimentRecommendationCandidate[]
    sourceVideoId?: string
    limit?: number
  },
): RecommendationVideoInput[] {
  const limit = Math.max(0, input.limit ?? input.candidates.length)
  const seen = new Set<string>()
  return input.candidates.flatMap((candidate) => {
    if (candidate.videoId === input.sourceVideoId || seen.has(candidate.videoId)) return []
    seen.add(candidate.videoId)
    return [{ videoId: candidate.videoId, title: candidate.title }]
  }).slice(0, limit)
}

export interface ExperimentRankingOutcome {
  recommendations: RecommendationVideoInput[]
  fallbackUsed: boolean
  warnings: string[]
}

export async function rankExperimentCandidatesWithPython(
  experiment: ExperimentDraft,
  input: {
    userId: string
    algorithmId: string
    candidates: ExperimentRecommendationCandidate[]
    sourceVideoId?: string
    limit?: number
  },
): Promise<ExperimentRankingOutcome> {
  const fallback = rankExperimentCandidates(experiment, input)
  if (fallback.length === 0) return { recommendations: fallback, fallbackUsed: false, warnings: [] }

  try {
    await flushParticipantInteractionOutbox()
    const result = await rankResearchExperiment(experiment.code, {
      participantId: input.userId,
      algorithmId: input.algorithmId,
      candidateIds: input.candidates.map((candidate) => candidate.videoId),
      sourceVideoId: input.sourceVideoId,
      limit: Math.max(1, input.limit ?? input.candidates.length),
    })
    // The API marks a complete Python-service failure explicitly. Keep the
    // deterministic local result in that case; per-candidate Python warnings
    // already use the filter contract's safe keep/prior-rank behavior.
    if (result.fallback) {
      return {
        recommendations: fallback,
        fallbackUsed: true,
        warnings: result.warnings?.length ? result.warnings : ['Python ranking was unavailable; dataset order was used.'],
      }
    }
    const eligibleIds = new Set(input.candidates.map((candidate) => candidate.videoId))
    const seen = new Set<string>()
    const ranked = result.items.flatMap((item) => {
      if (!eligibleIds.has(item.videoId) || seen.has(item.videoId)) return []
      seen.add(item.videoId)
      return [{
        videoId: item.videoId,
        title: input.candidates.find((candidate) => candidate.videoId === item.videoId)?.title ?? item.videoId,
        score: typeof item.score === 'number' && Number.isFinite(item.score) ? item.score.toFixed(4) : undefined,
      }]
    })
    return { recommendations: ranked, fallbackUsed: false, warnings: result.warnings ?? [] }
  } catch (reason) {
    return {
      recommendations: fallback,
      fallbackUsed: true,
      warnings: [reason instanceof Error ? `Python ranking failed: ${reason.message}` : 'Python ranking was unavailable; dataset order was used.'],
    }
  }
}

export async function recordExperimentInteraction(
  experiment: ExperimentDraft,
  input: RecordExperimentInteractionInput,
): Promise<ParticipantInteractionSaveResult> {
  const database = loadExperimentDatabase(experiment)
  const userId = input.userId.trim() || 'unknown-participant'
  const createdAt = input.createdAt ?? new Date().toISOString()
  const eventType = input.eventType.trim() || 'event'
  const assignment = upsertParticipantAssignment(database, experiment, {
    userId,
    userProfile: input.userProfile,
    contactAgain: input.contactAgain,
    createdAt,
  })
  const recommendedVideos = eventType === 'impression'
    ? (input.recommendedVideos ?? []).filter((video) => video.videoId.trim())
    : []
  const row: ExperimentInteractionRow = {
    experimentId: experiment.id,
    interactionId: `runtime-${Date.now().toString(36)}-${createId()}`,
    userId,
    videoId: input.videoId.trim(),
    eventType,
    rating: valueToString(input.rating),
    liked: valueToString(input.liked),
    watchTimeMs: valueToString(input.watchTimeMs),
    algorithmId: knownAlgorithmId(input.algorithmId, experimentAlgorithmIds(experiment)) || assignment.algorithmId,
    rank: valueToString(input.rank),
    recommendationSetId: recommendedVideos.length > 0
      ? input.recommendationSetId?.trim() || `impression-${Date.now().toString(36)}-${createId()}`
      : '',
    recommendedVideoIds: recommendationIds(recommendedVideos),
    recommendationLatencyMs: valueToString(input.recommendationLatencyMs),
    textFeedback: input.textFeedback?.trim() ?? '',
    createdAt,
    source: 'runtime',
    metadata: metadataToString(input.metadata),
  }

  const availabilityReason = input.metadata?.availabilityReason
  if (
    eventType === 'video_unavailable'
    && typeof availabilityReason === 'string'
    && PERMANENT_VIDEO_FAILURES.has(availabilityReason)
  ) {
    const video = database.videos.find((item) => item.videoId === row.videoId)
    if (video) {
      video.playable = false
      video.enrichmentStatus = 'skipped'
      video.enrichedAt = createdAt
      video.enrichmentError = `Runtime playback check: ${availabilityReason}`
    }
  }

  database.interactions.push(row)
  saveExperimentDatabase(database)
  updateExperimentParticipantCount(experiment, database)
  const syncResult = await queueParticipantInteraction(
    experiment,
    database.users.find((user) => user.userId === userId),
    row,
  )
  return {
    row,
    syncState: syncResult.syncState,
    completedVideoCount: syncResult.acknowledgement?.completedVideoCount,
    videoPhaseComplete: syncResult.acknowledgement?.videoPhaseComplete,
    message: syncResult.syncState === 'queued'
      ? 'Saved on this device and queued for server synchronization.'
      : syncResult.syncState === 'failed'
        ? 'This browser could not persist the interaction. Try again before continuing.'
        : undefined,
  }
}

function isQuestionnaireResponseRow(value: unknown): value is ExperimentQuestionnaireResponseRow {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<ExperimentQuestionnaireResponseRow>
  return typeof row.experimentId === 'string'
    && typeof row.participantId === 'string'
    && typeof row.questionId === 'string'
    && typeof row.questionText === 'string'
    && typeof row.questionType === 'string'
    && typeof row.answerText === 'string'
    && (typeof row.answerValue === 'number' || row.answerValue === null)
    && typeof row.submissionId === 'string'
    && typeof row.submittedAt === 'string'
}

export async function recordExperimentQuestionnaireResponses(
  experiment: ExperimentDraft,
  participant: { userId: string; userProfile?: string; contactAgain?: boolean },
  answers: ExperimentQuestionnaireAnswerInput[],
): Promise<ExperimentQuestionnaireResponseRow[]> {
  const database = loadExperimentDatabase(experiment)
  const assignment = upsertParticipantAssignment(database, experiment, participant)
  const user = database.users.find((row) => row.userId === assignment.userId)
  if (!user) throw new Error('Could not prepare the participant record.')

  const result = await submitResearchExperimentQuestionnaire(experiment.id, {
    user,
    responses: answers,
  })
  const rows = result.responses.filter(isQuestionnaireResponseRow)
  if (rows.length !== answers.length) throw new Error('The questionnaire response could not be verified.')

  database.questionnaireResponses = mergeRows(
    database.questionnaireResponses,
    rows,
    (row) => `${row.participantId}:${row.questionId}`,
  )
  saveExperimentDatabase(database)
  updateExperimentParticipantCount(experiment, database)
  return rows
}

export function experimentTableRows(database: ExperimentDatabase, table: ExperimentTableName): Array<Record<string, unknown>> {
  if (table === 'videos') return database.videos as unknown as Array<Record<string, unknown>>
  if (table === 'users') return database.users as unknown as Array<Record<string, unknown>>
  if (table === 'interactions') return database.interactions as unknown as Array<Record<string, unknown>>
  if (table === 'algorithms') return database.algorithms as unknown as Array<Record<string, unknown>>
  if (table === 'feedbackQuestions') return database.feedbackQuestions as unknown as Array<Record<string, unknown>>
  if (table === 'questionnaireResponses') return database.questionnaireResponses as unknown as Array<Record<string, unknown>>
  return database.syntheticLlmCalls as unknown as Array<Record<string, unknown>>
}

export function experimentDatabaseJson(database: ExperimentDatabase): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      schema: 'yeh.experiment.database.v3',
      database,
    },
    null,
    2,
  )
}

export function exportExperimentsJson(experiments: ExperimentDraft[]): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      schema: 'yeh.researcher.experiments.v1',
      experiments,
    },
    null,
    2,
  )
}

export function experimentEventsCsvTemplate(experiment: ExperimentDraft): string {
  const columns = [
    'experiment_code',
    'participant_id',
    'event_type',
    'video_id',
    'algorithm_id',
    'rank',
    'recommendation_set_id',
    'recommended_video_ids',
    'score',
    'recommendation_latency_ms',
    'watch_time_ms',
    'liked',
    'rating',
    'text_feedback',
    'created_at',
  ]
  return [
    columns.join(','),
    [
      experiment.code,
      '',
      'schema-template',
      '',
      experiment.algorithms[0] ?? '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      new Date().toISOString(),
    ].join(','),
  ].join('\n')
}
