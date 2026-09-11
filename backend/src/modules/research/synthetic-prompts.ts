import { z } from 'zod';

export const SYNTHETIC_FEEDBACK_TYPES = [
  'rating',
  'likeDislike',
  'implicit',
  'clicks',
  'text',
] as const;

export type SyntheticFeedbackType = typeof SYNTHETIC_FEEDBACK_TYPES[number];
export type SyntheticPromptKind = 'system' | 'choice' | 'feedback' | 'questionnaire';

export interface PromptPersona {
  name: string;
  description: string;
}

export interface PromptVideo {
  videoId: string;
  title: string;
  description: string;
  channelTitle: string;
  durationSeconds: number;
  tags: string;
}

export interface FeedbackDecision {
  rating?: number;
  liked?: boolean;
  watchTimeMs?: number;
  clicked?: boolean;
  textFeedback?: string;
  rationale: string;
}

export interface RecommendationChoice {
  videoId: string;
  justification: string;
}

export interface QuestionnaireQuestion {
  questionId: string;
  text: string;
  type: string;
}

export interface QuestionnaireAnswer {
  questionId: string;
  answerText: string;
  answerValue: number | null;
}

const PROMPT_VARIABLES: Record<SyntheticPromptKind, { allowed: string[]; required: string[] }> = {
  system: {
    allowed: [
      'persona_name', 'persona_description', 'experiment_purpose', 'video_format',
      'participant_instructions', 'feedback_signals', 'interaction_depth',
      'recommendation_limit',
    ],
    required: ['persona_name', 'persona_description'],
  },
  choice: {
    allowed: [
      'recommended_videos', 'behavior_history', 'interaction_number',
      'interactions_remaining', 'experiment_purpose', 'video_format',
      'participant_instructions', 'feedback_signals', 'interaction_depth',
      'recommendation_limit',
    ],
    required: ['recommended_videos', 'behavior_history'],
  },
  feedback: {
    allowed: [
      'current_video', 'behavior_history', 'requested_feedback',
      'feedback_requirements', 'current_phase', 'interaction_number',
      'minimum_watch_seconds', 'experiment_purpose', 'video_format',
      'participant_instructions', 'feedback_signals', 'interaction_depth',
      'recommendation_limit',
    ],
    required: ['current_video', 'requested_feedback', 'feedback_requirements', 'current_phase'],
  },
  questionnaire: {
    allowed: [
      'questions', 'behavior_history', 'questionnaire_requirements',
      'experiment_purpose', 'video_format', 'participant_instructions',
      'feedback_signals', 'interaction_depth', 'recommendation_limit',
    ],
    required: ['questions', 'behavior_history', 'questionnaire_requirements'],
  },
};

const FeedbackDecisionSchema = z.object({
  rating: z.number().int().min(1).max(5).optional(),
  liked: z.boolean().optional(),
  watchTimeMs: z.number().int().min(0).max(86_400_000).optional(),
  clicked: z.boolean().optional(),
  textFeedback: z.string().max(10_000).optional(),
  rationale: z.string().trim().min(1).max(5_000),
}).strict();

const RecommendationChoiceSchema = z.object({
  videoId: z.string().min(1).max(500),
  justification: z.string().trim().min(1).max(5_000),
}).strict();

const QuestionnaireAnswerSchema = z.object({
  questionId: z.string().min(1),
  answerText: z.string().max(10_000),
  answerValue: z.number().int().min(1).max(5).nullable(),
}).strict();

const QuestionnaireResponseSchema = z.object({
  answers: z.array(QuestionnaireAnswerSchema),
}).strict();

function promptVariables(template: string): string[] {
  return Array.from(new Set(
    Array.from(template.matchAll(/{{\s*([a-z][a-z0-9_]*)\s*}}/gi), (match) => match[1]!.toLowerCase()),
  ));
}

export function validatePromptTemplate(kind: SyntheticPromptKind, template: string): string[] {
  const contract = PROMPT_VARIABLES[kind];
  const allowed = new Set(contract.allowed);
  const present = new Set(promptVariables(template));
  const errors: string[] = [];
  const openingCount = template.match(/{{/g)?.length ?? 0;
  const closingCount = template.match(/}}/g)?.length ?? 0;
  if (openingCount !== closingCount || /{{{|}}}/.test(template)) {
    errors.push(`The ${kind} prompt has a malformed or unclosed placeholder`);
  }
  for (const heading of ['Task:', 'Input:', 'Instructions:', 'Output:']) {
    if (!template.split('\n').some((line) => line.trim() === heading)) {
      errors.push(`The ${kind} prompt must keep the ${heading} section`);
    }
  }
  if (kind === 'system' && !template.split('\n').some((line) => line.trim() === 'System role:')) {
    errors.push('The system prompt must keep the System role: section');
  }
  for (const variable of contract.required) {
    if (!present.has(variable)) errors.push(`The ${kind} prompt must include {{${variable}}}`);
  }
  for (const variable of present) {
    if (!allowed.has(variable)) errors.push(`The ${kind} prompt contains unknown variable {{${variable}}}`);
  }
  return errors;
}

export function renderPromptTemplate(
  kind: SyntheticPromptKind,
  template: string,
  values: Record<string, string>,
): string {
  const errors = validatePromptTemplate(kind, template);
  if (errors.length > 0) throw new Error(errors.join('. '));
  const rendered = template.replace(/{{\s*([a-z][a-z0-9_]*)\s*}}/gi, (_match, rawName: string) => {
    const name = rawName.toLowerCase();
    if (!(name in values)) throw new Error(`No runtime value was provided for {{${name}}}`);
    return values[name]!;
  });
  if (rendered.length > 100_000) throw new Error(`The rendered ${kind} prompt exceeds 100,000 characters`);
  return rendered;
}

export function syntheticFeedbackTypes(values: unknown[]): SyntheticFeedbackType[] {
  const allowed = new Set<string>(SYNTHETIC_FEEDBACK_TYPES);
  return Array.from(new Set(values.filter(
    (value): value is SyntheticFeedbackType => typeof value === 'string' && allowed.has(value),
  )));
}

export function personaSystemPrompt(template: string, values: Record<string, string>): string {
  return renderPromptTemplate('system', template, values);
}

function feedbackFieldContract(feedbackTypes: SyntheticFeedbackType[]): Record<string, unknown> {
  const contract: Record<string, unknown> = {};
  if (feedbackTypes.includes('rating')) contract.rating = 3;
  if (feedbackTypes.includes('likeDislike')) contract.liked = true;
  if (feedbackTypes.includes('implicit')) contract.watchTimeMs = 30_000;
  if (feedbackTypes.includes('clicks')) contract.clicked = true;
  if (feedbackTypes.includes('text')) contract.textFeedback = '<concise persona-consistent feedback>';
  contract.rationale = '<concise audit justification; this is not participant feedback>';
  return contract;
}

function feedbackRequirements(
  feedbackTypes: SyntheticFeedbackType[],
  video: PromptVideo,
  phase: string,
  minimumWatchSeconds: number,
): string {
  const rules: string[] = [];
  if (feedbackTypes.includes('rating')) {
    rules.push('- rating: use an integer from 1 (very poor fit / strongly negative) to 5 (excellent fit / strongly positive).');
  }
  if (feedbackTypes.includes('likeDislike')) {
    rules.push('- liked: true means the persona would press Like; false means the persona would explicitly choose Dislike.');
  }
  if (feedbackTypes.includes('implicit')) {
    const durationRule = video.durationSeconds > 0
      ? `between 0 and ${video.durationSeconds * 1000} milliseconds (the known video duration)`
      : 'a realistic non-negative integer because the video duration is unknown';
    rules.push(`- watchTimeMs: return ${durationRule}.`);
    if (phase === 'warmup' && minimumWatchSeconds > 0) {
      rules.push(`- warmup constraint: watchTimeMs must be at least ${minimumWatchSeconds * 1000} milliseconds.`);
    }
  }
  if (feedbackTypes.includes('clicks')) {
    rules.push('- clicked: true means the persona would choose/open this video; false means it would not.');
  }
  if (feedbackTypes.includes('text')) {
    rules.push('- textFeedback: return a non-empty, concise comment in the persona\'s natural language and style.');
  }
  return rules.join('\n');
}

function behaviorHistory(value: Array<Record<string, unknown>>): string {
  return JSON.stringify(value.slice(-50));
}

function videoData(video: PromptVideo): string {
  return JSON.stringify({
    videoId: video.videoId,
    title: video.title,
    description: video.description,
    channelName: video.channelTitle,
    durationSeconds: video.durationSeconds,
    tags: video.tags,
  });
}

export function buildPerVideoFeedbackPrompt(input: {
  template: string;
  variables: Record<string, string>;
  feedbackTypes: SyntheticFeedbackType[];
  video: PromptVideo;
  behaviorHistory: Array<Record<string, unknown>>;
  phase: 'training' | 'warmup' | 'recommendation';
  interactionNumber: number;
  minimumWatchSeconds: number;
}): string {
  if (input.feedbackTypes.length === 0) throw new Error('At least one feedback signal is required');
  const rendered = renderPromptTemplate('feedback', input.template, {
    ...input.variables,
    current_video: videoData(input.video),
    behavior_history: behaviorHistory(input.behaviorHistory),
    requested_feedback: input.feedbackTypes.join(', '),
    feedback_requirements: feedbackRequirements(
      input.feedbackTypes,
      input.video,
      input.phase,
      input.minimumWatchSeconds,
    ),
    current_phase: input.phase,
    interaction_number: String(input.interactionNumber),
    minimum_watch_seconds: String(input.minimumWatchSeconds),
  });
  return `${rendered}\n\nApplication-owned JSON contract (return exactly these fields):\n${JSON.stringify(feedbackFieldContract(input.feedbackTypes), null, 2)}\nStrict JSON syntax: use double quotes, with no comments, trailing commas, Markdown fences, or extra prose.`;
}

export function parseFeedbackDecision(
  value: unknown,
  feedbackTypes: SyntheticFeedbackType[],
  options: { videoDurationSeconds: number; phase: string; minimumWatchSeconds: number },
): FeedbackDecision {
  const decision = FeedbackDecisionSchema.parse(value);
  const fields: Array<[SyntheticFeedbackType, keyof FeedbackDecision]> = [
    ['rating', 'rating'],
    ['likeDislike', 'liked'],
    ['implicit', 'watchTimeMs'],
    ['clicks', 'clicked'],
    ['text', 'textFeedback'],
  ];
  for (const [feedbackType, field] of fields) {
    const supplied = decision[field] != null;
    if (feedbackTypes.includes(feedbackType) && !supplied) {
      throw new Error(`The LLM did not provide the requested ${feedbackType} feedback`);
    }
    if (!feedbackTypes.includes(feedbackType) && supplied) {
      throw new Error(`The LLM returned unrequested ${feedbackType} feedback`);
    }
  }
  if (feedbackTypes.includes('text') && !decision.textFeedback?.trim()) {
    throw new Error('The LLM did not provide the requested text feedback');
  }
  if (decision.watchTimeMs != null && options.videoDurationSeconds > 0
    && decision.watchTimeMs > options.videoDurationSeconds * 1000) {
    throw new Error('The LLM returned watch time longer than the video duration');
  }
  if (decision.watchTimeMs != null && options.phase === 'warmup'
    && decision.watchTimeMs < options.minimumWatchSeconds * 1000) {
    throw new Error('The LLM returned watch time below the configured warmup minimum');
  }
  return decision;
}

function recommendedVideos(videos: PromptVideo[]): string {
  const ids = new Set<string>();
  return videos.map((video, index) => {
    if (video.videoId === 'no_interesting_video') throw new Error('The reserved no_interesting_video value cannot be a video ID');
    if (ids.has(video.videoId)) throw new Error(`Duplicate recommendation candidate ID: ${video.videoId}`);
    ids.add(video.videoId);
    return [
      `Recommendation Rank: ${index + 1}`,
      `Video ID: ${JSON.stringify(video.videoId)}`,
      `Video Title: ${JSON.stringify(video.title)}`,
      `Channel Name: ${JSON.stringify(video.channelTitle || 'Unknown channel')}`,
    ].join('\n');
  }).join('\n\n');
}

export function buildRecommendationChoicePrompt(input: {
  template: string;
  variables: Record<string, string>;
  videos: PromptVideo[];
  behaviorHistory: Array<Record<string, unknown>>;
  interactionNumber: number;
  interactionsRemaining: number;
}): string {
  if (input.videos.length === 0) throw new Error('A recommendation choice prompt needs at least one video');
  const rendered = renderPromptTemplate('choice', input.template, {
    ...input.variables,
    recommended_videos: recommendedVideos(input.videos),
    behavior_history: behaviorHistory(input.behaviorHistory),
    interaction_number: String(input.interactionNumber),
    interactions_remaining: String(input.interactionsRemaining),
  });
  const contract = {
    videoId: '<exactly one listed Video ID, or no_interesting_video>',
    justification: '<concise persona-based audit justification>',
  };
  const allowedVideoIds = [...input.videos.map((video) => video.videoId), 'no_interesting_video'];
  return `${rendered}\n\nAllowed videoId values for this call (copy one exactly):\n${JSON.stringify(allowedVideoIds, null, 2)}\n\nApplication-owned JSON contract (return exactly these fields):\n${JSON.stringify(contract, null, 2)}\nStrict JSON syntax: use double quotes, with no comments, trailing commas, Markdown fences, or extra prose.`;
}

export function parseRecommendationChoice(value: unknown, candidateIds: string[]): RecommendationChoice {
  if (candidateIds.length !== new Set(candidateIds).size) throw new Error('Recommendation slate contains duplicate video IDs');
  if (candidateIds.includes('no_interesting_video')) throw new Error('Recommendation slate uses the reserved no_interesting_video ID');
  const choice = RecommendationChoiceSchema.parse(value);
  if (choice.videoId !== 'no_interesting_video' && !candidateIds.includes(choice.videoId)) {
    throw new Error(`The LLM selected a video outside the recommendation slate: ${choice.videoId}`);
  }
  return choice;
}

function questionnaireRequirements(questions: QuestionnaireQuestion[]): string {
  return questions.map((question) => question.type === 'agreement' || question.type === 'likert'
    ? `- ${question.questionId}: return answerValue as an integer from 1 to 5 and answerText as an empty string.`
    : `- ${question.questionId}: return a non-empty answerText and answerValue as null.`).join('\n');
}

export function buildQuestionnairePrompt(input: {
  template: string;
  variables: Record<string, string>;
  questions: QuestionnaireQuestion[];
  behaviorHistory: Array<Record<string, unknown>>;
}): string {
  const rendered = renderPromptTemplate('questionnaire', input.template, {
    ...input.variables,
    questions: JSON.stringify(input.questions),
    behavior_history: behaviorHistory(input.behaviorHistory),
    questionnaire_requirements: questionnaireRequirements(input.questions),
  });
  const contract = {
    answers: input.questions.map((question) => ({
      questionId: question.questionId,
      answerText: question.type === 'text' ? '<non-empty answer>' : '',
      answerValue: question.type === 'text' ? null : 3,
    })),
  };
  return `${rendered}\n\nApplication-owned JSON contract (return every listed answer exactly once):\n${JSON.stringify(contract, null, 2)}\nStrict JSON syntax: use double quotes, with no comments, trailing commas, Markdown fences, or extra prose.`;
}

export function parseQuestionnaireAnswers(
  value: unknown,
  questions: QuestionnaireQuestion[],
): QuestionnaireAnswer[] {
  const response = QuestionnaireResponseSchema.parse(value);
  const questionsById = new Map(questions.map((question) => [question.questionId, question]));
  if (questionsById.size !== questions.length) throw new Error('Questionnaire contains duplicate question IDs');
  const seen = new Set<string>();
  for (const answer of response.answers) {
    if (seen.has(answer.questionId)) throw new Error(`The LLM answered questionnaire question ${answer.questionId} more than once`);
    seen.add(answer.questionId);
    const question = questionsById.get(answer.questionId);
    if (!question) throw new Error(`The LLM answered unknown questionnaire question ${answer.questionId}`);
    const isScale = question.type === 'agreement' || question.type === 'likert';
    if (isScale && answer.answerValue == null) throw new Error(`The LLM did not provide a scale value for ${answer.questionId}`);
    if (!isScale && (!answer.answerText.trim() || answer.answerValue != null)) {
      throw new Error(`The LLM did not provide valid text feedback for ${answer.questionId}`);
    }
  }
  for (const question of questions) {
    if (!seen.has(question.questionId)) throw new Error(`The LLM did not answer questionnaire question ${question.questionId}`);
  }
  return response.answers;
}
