export type CustomFilterStage = 'pre' | 'post'

export type PythonFilterValue =
  | string
  | number
  | boolean
  | string[]
  | Array<Record<string, PythonFilterValue>>

export interface FilterVariableDefinition {
  name: string
  accessor: string
  type: 'str' | 'int' | 'float' | 'bool' | 'list[str]' | 'list[dict]'
  range: string
  description: string
  sample: PythonFilterValue
}

export interface FilterRecipe {
  label: string
  description: string
  code: string
}

export interface FilterSample {
  label: string
  candidate: Record<string, PythonFilterValue>
  context: Record<string, PythonFilterValue>
}

export const PYTHON_RUNTIME_CAPABILITIES =
  'The isolated runtime supports loops, comprehensions, helper functions, module-level constants and caches, try/except, and imports from the allowlist: '
  + 'math, statistics, random, itertools, functools, collections, heapq, bisect, json, re, datetime, and numpy. '
  + 'Import a module with "import numpy as np" and use members as np.array(...); "from ... import ..." is not supported. '
  + 'scipy and pandas are not installed, dangerous numpy submodules (numpy.core, numpy.ctypeslib, numpy.f2py, numpy.lib.npyio, and similar) are refused, module/reflection and frame attributes are blocked, and generators (yield) are not supported. '
  + 'Each Python stage has about 3 seconds and all custom stages of one ranking call share about 8 seconds. '
  + 'Fail-safes are unchanged: a candidate whose code raises is kept by pre_filter, falls back to its deterministic popularity score in a custom algorithm, and keeps its prior score in post_filter, with a bounded warning in the response.'

export const COMMON_CANDIDATE_VARIABLES: FilterVariableDefinition[] = [
  { name: 'video_id', accessor: 'candidate["video_id"]', type: 'str', range: 'identifier', description: 'Stable video identifier.', sample: 'video-101' },
  { name: 'title', accessor: 'candidate["title"]', type: 'str', range: 'text', description: 'Video title.', sample: 'A practical introduction to recommender systems' },
  { name: 'description', accessor: 'candidate["description"]', type: 'str', range: 'possibly empty text', description: 'Video description or imported summary.', sample: 'An accessible walkthrough with practical examples.' },
  { name: 'tags', accessor: 'candidate["tags"]', type: 'list[str]', range: 'possibly empty', description: 'Normalized video tags.', sample: ['research', 'recommenders'] },
  { name: 'provider_id', accessor: 'candidate["provider_id"]', type: 'str', range: 'identifier', description: 'Channel or provider identity.', sample: 'channel-a' },
  { name: 'view_count', accessor: 'candidate["view_count"]', type: 'float', range: '0 or higher', description: 'Recorded video view count.', sample: 12_000 },
  { name: 'like_count', accessor: 'candidate["like_count"]', type: 'float', range: '0 or higher', description: 'Recorded video like count.', sample: 620 },
  { name: 'dislike_count', accessor: 'candidate["dislike_count"]', type: 'float', range: '0 or higher', description: 'Recorded video dislike count when available.', sample: 18 },
  { name: 'comment_count', accessor: 'candidate["comment_count"]', type: 'float', range: '0 or higher', description: 'Recorded video comment count.', sample: 85 },
  { name: 'engagement', accessor: 'candidate["engagement"]', type: 'float', range: '0 or higher', description: 'Views + 4 × likes + 2 × comments, including positive imported feedback.', sample: 14_650 },
  { name: 'has_engagement_data', accessor: 'candidate["has_engagement_data"]', type: 'bool', range: 'True / False', description: 'Whether engagement metadata is available rather than merely unknown.', sample: true },
  { name: 'age_days', accessor: 'candidate["age_days"]', type: 'float', range: '0 or higher', description: 'Days since publication; 0 when no date is available.', sample: 42 },
  { name: 'has_publish_date', accessor: 'candidate["has_publish_date"]', type: 'bool', range: 'True / False', description: 'Whether a valid publication date is available.', sample: true },
  { name: 'freshness', accessor: 'candidate["freshness"]', type: 'float', range: '0–1', description: 'Recency score: 1 is newest and values approach 0 with age.', sample: 0.75 },
  { name: 'popularity', accessor: 'candidate["popularity"]', type: 'float', range: '0–1', description: 'Engagement popularity normalized within the candidate pool.', sample: 0.68 },
  { name: 'tag_overlap', accessor: 'candidate["tag_overlap"]', type: 'float', range: '0 or higher', description: 'Title/tag tokens shared with positive participant history.', sample: 2 },
  { name: 'has_preference_history', accessor: 'candidate["has_preference_history"]', type: 'bool', range: 'True / False', description: 'Whether positive history exists for preference matching.', sample: true },
  { name: 'seen', accessor: 'candidate["seen"]', type: 'bool', range: 'True / False', description: 'Whether this participant already interacted with the video.', sample: false },
  { name: 'disliked', accessor: 'candidate["disliked"]', type: 'bool', range: 'True / False', description: 'Whether this participant supplied negative feedback for the video.', sample: false },
]

const POST_ONLY_VARIABLES: FilterVariableDefinition[] = [
  { name: 'base_score', accessor: 'candidate["base_score"]', type: 'float', range: '0–1', description: 'Current relevance derived from rank: 1 is first and 0 is last.', sample: 0.82 },
  { name: 'rank', accessor: 'candidate["rank"]', type: 'float', range: '1 or higher', description: 'One-based position before the custom post-filter runs.', sample: 3 },
  { name: 'novelty', accessor: 'candidate["novelty"]', type: 'float', range: '0–1', description: 'Inverse-popularity score; 1 represents the least exposed content.', sample: 0.55 },
  { name: 'serendipity', accessor: 'candidate["serendipity"]', type: 'float', range: '0–1', description: 'Unexpectedness relative to known participant interests.', sample: 0.4 },
  { name: 'provider_exposure', accessor: 'candidate["provider_exposure"]', type: 'float', range: '0 or higher', description: 'Earlier slate items from the same channel/provider.', sample: 1 },
]

export const PRE_FILTER_VARIABLES = COMMON_CANDIDATE_VARIABLES
export const POST_FILTER_VARIABLES = [...COMMON_CANDIDATE_VARIABLES, ...POST_ONLY_VARIABLES]

export const CONTEXT_DATA_VARIABLES: FilterVariableDefinition[] = [
  {
    name: 'candidates',
    accessor: 'context["candidates"]',
    type: 'list[dict]',
    range: 'one dict per candidate',
    description: 'The full candidate pool as first seen by the ranking pipeline, in input order, exposed as the shared base candidate variables (without stage-specific additions). It is not re-filtered per stage, so its length is the original pool size and can exceed context["candidate_count"] once earlier stages remove candidates — useful for pool-wide statistics.',
    sample: [{ video_id: 'video-101', popularity: 0.68, tag_overlap: 2, seen: false }],
  },
  {
    name: 'interactions',
    accessor: 'context["interactions"]',
    type: 'list[dict]',
    range: 'one dict per interaction',
    description: 'Recorded interaction rows across participants. Each row has video_id, user_id, event_type, weight (positive values mean preference evidence), watch_time_ms, rating, and created_at.',
    sample: [{ video_id: 'history-video-1', user_id: 'peer-participant-1', event_type: 'like', weight: 6, watch_time_ms: 60_000, rating: 0, created_at: '2026-08-15T10:41:00.000Z' }],
  },
]

const SAMPLE_FILTER_INTERACTIONS: Array<Record<string, string | number>> = [
  { video_id: 'history-video-1', user_id: 'preview-participant', event_type: 'like', weight: 6, watch_time_ms: 60_000, rating: 0, created_at: '2026-08-14T09:12:00.000Z' },
  { video_id: 'history-video-2', user_id: 'preview-participant', event_type: 'rating', weight: 5, watch_time_ms: 0, rating: 5, created_at: '2026-08-15T16:40:00.000Z' },
  { video_id: 'history-video-3', user_id: 'preview-participant', event_type: 'dislike', weight: -3, watch_time_ms: 0, rating: 0, created_at: '2026-08-16T11:02:00.000Z' },
  { video_id: 'history-video-1', user_id: 'peer-participant-1', event_type: 'watch', weight: 3, watch_time_ms: 90_000, rating: 0, created_at: '2026-08-15T10:41:00.000Z' },
]

export const FILTER_CONTEXT_VARIABLES: FilterVariableDefinition[] = [
  { name: 'experiment_id', accessor: 'context["experiment_id"]', type: 'str', range: 'identifier', description: 'Current experiment identifier.', sample: 'preview-experiment' },
  { name: 'participant_id', accessor: 'context["participant_id"]', type: 'str', range: 'identifier', description: 'Current participant identifier.', sample: 'preview-participant' },
  { name: 'algorithm_id', accessor: 'context["algorithm_id"]', type: 'str', range: 'identifier', description: 'Assigned algorithm for this ranking call.', sample: 'popularity' },
  { name: 'candidate_count', accessor: 'context["candidate_count"]', type: 'int', range: '1 or higher', description: 'Number of candidates entering this Python stage.', sample: 3 },
  { name: 'source_video_id', accessor: 'context["source_video_id"]', type: 'str', range: 'identifier or empty text', description: 'Source video for related ranking, or empty text for feed ranking.', sample: '' },
  { name: 'interaction_count', accessor: 'context["interaction_count"]', type: 'int', range: '0 or higher', description: 'Participant interactions available to this ranking call.', sample: 3 },
  { name: 'positive_interaction_count', accessor: 'context["positive_interaction_count"]', type: 'int', range: '0 or higher', description: 'Available participant interactions interpreted as positive preference evidence.', sample: 2 },
  ...CONTEXT_DATA_VARIABLES,
]

export const DEFAULT_PRE_FILTER_PYTHON = `def pre_filter(candidate, context):
    """Return True to keep this candidate before algorithm scoring."""
    return (
        not candidate["seen"]
        and (
            not candidate["has_engagement_data"]
            or candidate["engagement"] >= 10
        )
    )`

export const DEFAULT_POST_FILTER_PYTHON = `def post_filter(candidate, context):
    """Return a numeric score; candidates with higher scores appear first."""
    return candidate["base_score"] + 0.25 * candidate["freshness"]`

export const PRE_FILTER_RECIPES: FilterRecipe[] = [
  {
    label: 'Unseen with minimum engagement',
    description: 'Remove already-consumed candidates and require evidence of engagement when metrics exist.',
    code: DEFAULT_PRE_FILTER_PYTHON,
  },
  {
    label: 'Recent or undated',
    description: 'Keep videos from the last six months while allowing records without publication metadata.',
    code: `def pre_filter(candidate, context):
    return (
        not candidate["has_publish_date"]
        or candidate["age_days"] <= 180
    )`,
  },
  {
    label: 'Preference match',
    description: 'Require a topic overlap only when the participant has positive history.',
    code: `def pre_filter(candidate, context):
    if not candidate["has_preference_history"]:
        return True
    return candidate["tag_overlap"] > 0`,
  },
  {
    label: 'Strict quality gate',
    description: 'Combine recency, engagement, and negative-feedback suppression.',
    code: `def pre_filter(candidate, context):
    is_recent = (
        not candidate["has_publish_date"]
        or candidate["age_days"] <= 365
    )
    return (
        not candidate["disliked"]
        and candidate["engagement"] >= 100
        and is_recent
    )`,
  },
]

export const POST_FILTER_RECIPES: FilterRecipe[] = [
  {
    label: 'Balanced relevance and freshness',
    description: 'Keep relevance dominant while giving newer videos a modest lift.',
    code: DEFAULT_POST_FILTER_PYTHON,
  },
  {
    label: 'Discovery mix',
    description: 'Blend relevance with novelty and serendipity.',
    code: `def post_filter(candidate, context):
    return (
        candidate["base_score"]
        + 0.20 * candidate["novelty"]
        + 0.15 * candidate["serendipity"]
    )`,
  },
  {
    label: 'Provider-aware ranking',
    description: 'Penalize channels/providers that already appear earlier in the slate.',
    code: `def post_filter(candidate, context):
    provider_penalty = 0.20 * candidate["provider_exposure"]
    return candidate["base_score"] + 0.15 * candidate["freshness"] - provider_penalty`,
  },
  {
    label: 'Fresh long-tail discovery',
    description: 'Give freshness and low-popularity candidates stronger influence.',
    code: `def post_filter(candidate, context):
    return (
        0.55 * candidate["base_score"]
        + 0.25 * candidate["freshness"]
        + 0.20 * candidate["novelty"]
    )`,
  },
]

export function filterVariablesForStage(stage: CustomFilterStage): FilterVariableDefinition[] {
  return stage === 'pre' ? PRE_FILTER_VARIABLES : POST_FILTER_VARIABLES
}

export function filterRecipesForStage(stage: CustomFilterStage): FilterRecipe[] {
  return stage === 'pre' ? PRE_FILTER_RECIPES : POST_FILTER_RECIPES
}

export function toBaseCandidateVariables(candidate: Record<string, PythonFilterValue>): Record<string, PythonFilterValue> {
  return Object.fromEntries(
    COMMON_CANDIDATE_VARIABLES.map((variable) => [variable.name, candidate[variable.name]]),
  )
}

export function sampleFilterRows(stage: CustomFilterStage): FilterSample[] {
  const baseCandidate = Object.fromEntries(
    filterVariablesForStage(stage).map((variable) => [variable.name, variable.sample]),
  )
  const rows: Array<{ label: string; candidate: Record<string, PythonFilterValue> }> = stage === 'pre'
    ? [
        { label: 'Recent, relevant video', candidate: baseCandidate },
        { label: 'Previously seen video', candidate: { ...baseCandidate, video_id: 'video-102', seen: true, tag_overlap: 1, age_days: 12, freshness: 0.91 } },
        { label: 'Older low-engagement video', candidate: { ...baseCandidate, video_id: 'video-103', engagement: 2, popularity: 0.05, tag_overlap: 0, age_days: 540, freshness: 0.05 } },
      ]
    : [
        { label: 'Top relevant video', candidate: { ...baseCandidate, base_score: 1, rank: 1, freshness: 0.35, novelty: 0.1, provider_exposure: 0 } },
        { label: 'Fresh discovery video', candidate: { ...baseCandidate, video_id: 'video-102', base_score: 0.72, rank: 2, freshness: 0.95, novelty: 0.8, serendipity: 0.65, provider_exposure: 0 } },
        { label: 'Repeated-provider video', candidate: { ...baseCandidate, video_id: 'video-103', base_score: 0.6, rank: 3, freshness: 0.6, novelty: 0.35, provider_exposure: 2 } },
      ]
  const context: Record<string, PythonFilterValue> = {
    ...Object.fromEntries(FILTER_CONTEXT_VARIABLES.map((variable) => [variable.name, variable.sample])),
    candidates: rows.map((row) => toBaseCandidateVariables(row.candidate)),
    interactions: SAMPLE_FILTER_INTERACTIONS,
  }
  return rows.map((row) => ({ ...row, context }))
}
