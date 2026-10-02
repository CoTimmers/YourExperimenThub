import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { syntheticFeedbackTypes, type SyntheticFeedbackType } from './synthetic-prompts.js';
import { jsonArray } from './shared.js';
import { YOUTUBE_VIDEO_ID_PATTERN } from './video-ids.js';

// Limits for synthetic participant runs. They are the single source of truth
// for the experiment schema (save time) and the run start route/runner.
export const MAX_SYNTHETIC_PERSONAS = 50;
export const MAX_SYNTHETIC_PERSONA_RUN_COUNT = 100;
export const MAX_SYNTHETIC_PERSONA_RUNS = 500;
export const MAX_SYNTHETIC_ESTIMATED_LLM_CALLS = 10_000;
export const MAX_SYNTHETIC_INTERACTIONS_PER_PARTICIPANT = 100;

export const PersonaSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  runCount: z.number().int().min(1).max(MAX_SYNTHETIC_PERSONA_RUN_COUNT),
});

export type SyntheticPersona = z.infer<typeof PersonaSchema>;

/** A configuration problem that makes the run impossible; reported as 400 before claiming. */
export class SyntheticRunConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyntheticRunConfigError';
  }
}

export const OPENROUTER_KEY_REQUIRED_MESSAGE = 'Enter your OpenRouter API key (this server does not provide one)';

/** Synthetic runs always use the researcher's own key; the platform has none. */
export function resolveOpenRouterKey(suppliedApiKey: string): string {
  const researcherKey = suppliedApiKey.trim();
  if (!researcherKey) throw new SyntheticRunConfigError(OPENROUTER_KEY_REQUIRED_MESSAGE);
  return researcherKey;
}

export function totalPersonaRuns(personas: ReadonlyArray<{ runCount: number }>): number {
  return personas.reduce((sum, persona) => sum + persona.runCount, 0);
}

function configuredLineCount(value: string): number {
  return new Set(value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)).size;
}

export function configuredEntries(value: string): string[] {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** The YouTube id a researcher-typed entry names (a bare id or a YouTube URL), or null. */
export function youtubeId(value: string): string | null {
  const clean = value.split(/[\t,]/, 1)[0]?.trim() ?? '';
  if (YOUTUBE_VIDEO_ID_PATTERN.test(clean)) return clean;
  let candidate: string | null = null;
  try {
    const url = new URL(clean);
    if (url.hostname === 'youtu.be') {
      candidate = url.pathname.split('/').filter(Boolean)[0] ?? null;
    } else if (url.hostname.endsWith('youtube.com')) {
      const parts = url.pathname.split('/').filter(Boolean);
      const marker = parts.findIndex((part) => part === 'shorts' || part === 'embed');
      candidate = url.searchParams.get('v') ?? (marker >= 0 ? parts[marker + 1] ?? null : null);
    }
  } catch {
    return null;
  }
  return candidate && YOUTUBE_VIDEO_ID_PATTERN.test(candidate) ? candidate : null;
}

/**
 * Resolves a researcher-typed list (training or warm-up videos: video ids,
 * YouTube URLs, direct URLs) to experiment video rows, in list order. Rows
 * carry canonical ids (video-ids.ts): a YouTube URL resolves to the row whose
 * id is its bare YouTube id; nothing else is rewritten.
 */
export function configuredVideos<T extends {
  videoId: string;
  sourceId: string;
  providerUrl: string;
  url: string;
}>(videos: T[], value: string): T[] {
  const selected: T[] = [];
  const used = new Set<string>();
  for (const entry of configuredEntries(value)) {
    const clean = entry.split(/[\t,]/, 1)[0]?.trim() ?? entry;
    const id = youtubeId(clean);
    const match = videos.find((video) => {
      if (used.has(video.videoId)) return false;
      if (video.videoId === clean || video.sourceId === clean || video.providerUrl === clean || video.url === clean) return true;
      return id !== null && video.videoId === id;
    });
    if (match) {
      used.add(match.videoId);
      selected.push(match);
    }
  }
  return selected;
}

export interface SyntheticRunExperimentConfig {
  id: string;
  participantMode: string;
  openRouterModel: string;
  experimentPurpose: string;
  trainingVideoSelection: string;
  trainingVideoIds: string;
  syntheticPersonas: Prisma.JsonValue;
  feedbackTypes: Prisma.JsonValue;
  interactionDepth: number;
  warmupVideoIds: string;
  endFormEnabled: boolean;
  questions: Prisma.JsonValue;
}

export interface SyntheticRunPlan {
  apiKey: string;
  personas: SyntheticPersona[];
  totalRuns: number;
  feedbackTypes: SyntheticFeedbackType[];
  estimatedCalls: number;
}

export function estimateSyntheticLlmCalls(input: {
  experimentPurpose: string;
  totalRuns: number;
  interactionDepth: number;
  warmupVideoIds: string;
  endFormEnabled: boolean;
  questionCount: number;
  videoCount: number;
}): number {
  const depth = Math.min(Math.max(1, input.interactionDepth), Math.max(1, input.videoCount));
  const questionnaire = input.endFormEnabled && input.questionCount > 0 ? 1 : 0;
  const callsPerRun = input.experimentPurpose === 'training'
    ? depth + questionnaire
    : configuredLineCount(input.warmupVideoIds) + (depth * 2) + 3 + questionnaire;
  return input.totalRuns * callsPerRun;
}

/**
 * Validates every precondition of a synthetic run and returns the resolved
 * plan. Throws `SyntheticRunConfigError` with a precise message; the route
 * maps it to 400 before claiming, the runner persists it as a failed run.
 */
export function planSyntheticRun(
  experiment: SyntheticRunExperimentConfig,
  context: {
    suppliedApiKey: string;
    playableVideos: Array<{ videoId: string; sourceId: string; providerUrl: string; url: string }>;
  },
): SyntheticRunPlan {
  if (experiment.participantMode !== 'synthetic') {
    throw new SyntheticRunConfigError('This experiment is not configured for synthetic participants');
  }
  const apiKey = resolveOpenRouterKey(context.suppliedApiKey);
  if (!experiment.openRouterModel.trim()) {
    throw new SyntheticRunConfigError('Choose an OpenRouter model for the synthetic participants');
  }

  // Saved personas passed the experiment schema (unique ids, persona and
  // total-run limits); this only types the jsonb column.
  const parsedPersonas = z.array(PersonaSchema).safeParse(jsonArray(experiment.syntheticPersonas));
  if (!parsedPersonas.success) {
    const issue = parsedPersonas.error.issues[0];
    throw new SyntheticRunConfigError(
      `The synthetic persona configuration is invalid${issue ? ` (${issue.path.join('.')}: ${issue.message})` : ''}`,
    );
  }
  const personas = parsedPersonas.data;
  const totalRuns = totalPersonaRuns(personas);
  if (totalRuns === 0) throw new SyntheticRunConfigError('At least one synthetic persona is required');

  if (context.playableVideos.length === 0) {
    throw new SyntheticRunConfigError('The experiment has no playable videos');
  }
  if (
    experiment.experimentPurpose === 'training'
    && experiment.trainingVideoSelection === 'predefined'
    && configuredVideos(context.playableVideos, experiment.trainingVideoIds).length === 0
  ) {
    throw new SyntheticRunConfigError('The training experiment has no matching playable videos');
  }

  const feedbackTypes = syntheticFeedbackTypes(jsonArray(experiment.feedbackTypes));
  if (feedbackTypes.length === 0) throw new SyntheticRunConfigError('At least one feedback signal is required');

  if (experiment.interactionDepth > MAX_SYNTHETIC_INTERACTIONS_PER_PARTICIPANT) {
    throw new SyntheticRunConfigError(
      `Synthetic runs support at most ${MAX_SYNTHETIC_INTERACTIONS_PER_PARTICIPANT} interactions per participant`,
    );
  }

  const estimatedCalls = estimateSyntheticLlmCalls({
    experimentPurpose: experiment.experimentPurpose,
    totalRuns,
    interactionDepth: experiment.interactionDepth,
    warmupVideoIds: experiment.warmupVideoIds,
    endFormEnabled: experiment.endFormEnabled,
    questionCount: jsonArray(experiment.questions).length,
    videoCount: context.playableVideos.length,
  });
  if (estimatedCalls > MAX_SYNTHETIC_ESTIMATED_LLM_CALLS) {
    throw new SyntheticRunConfigError(
      `This run is estimated to require ${estimatedCalls.toLocaleString()} LLM calls; the safety limit is ${MAX_SYNTHETIC_ESTIMATED_LLM_CALLS.toLocaleString()}`,
    );
  }

  return { apiKey, personas, totalRuns, feedbackTypes, estimatedCalls };
}
