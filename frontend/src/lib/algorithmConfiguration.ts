import {
  COMMON_CANDIDATE_VARIABLES,
  CONTEXT_DATA_VARIABLES,
  toBaseCandidateVariables,
  type FilterRecipe,
  type FilterSample,
  type FilterVariableDefinition,
  type PythonFilterValue,
} from './filterConfiguration.ts'

export const ALGORITHM_ONLY_VARIABLES: FilterVariableDefinition[] = [
  {
    name: 'input_position',
    accessor: 'candidate["input_position"]',
    type: 'int',
    range: '1 or higher',
    description: 'One-based position in the candidate list received by the algorithm.',
    sample: 2,
  },
  {
    name: 'position_bias',
    accessor: 'candidate["position_bias"]',
    type: 'float',
    range: '0–1',
    description: 'Stable tie-break value derived from input order; earlier candidates have larger values.',
    sample: 0.5,
  },
  {
    name: 'collaborative_score',
    accessor: 'candidate["collaborative_score"]',
    type: 'float',
    range: '0 or higher',
    description: 'Item-item collaborative score derived from positive interaction overlap.',
    sample: 2.4,
  },
  {
    name: 'exploration_score',
    accessor: 'candidate["exploration_score"]',
    type: 'float',
    range: '0–1',
    description: 'Deterministic participant-and-candidate exploration value for reproducible experiments.',
    sample: 0.72,
  },
]

export const ALGORITHM_VARIABLES: FilterVariableDefinition[] = [
  ...COMMON_CANDIDATE_VARIABLES,
  ...ALGORITHM_ONLY_VARIABLES,
]

export const ALGORITHM_CONTEXT_VARIABLES: FilterVariableDefinition[] = [
  {
    name: 'experiment_id',
    accessor: 'context["experiment_id"]',
    type: 'str',
    range: 'identifier',
    description: 'Current experiment identifier.',
    sample: 'preview-experiment',
  },
  {
    name: 'participant_id',
    accessor: 'context["participant_id"]',
    type: 'str',
    range: 'identifier',
    description: 'Participant for whom this ranking is being produced.',
    sample: 'preview-participant',
  },
  {
    name: 'algorithm_id',
    accessor: 'context["algorithm_id"]',
    type: 'str',
    range: 'identifier',
    description: 'Configured name of the current algorithm arm.',
    sample: 'my-python-ranker',
  },
  {
    name: 'candidate_count',
    accessor: 'context["candidate_count"]',
    type: 'int',
    range: '1 or higher',
    description: 'Candidates remaining after pre-filtering.',
    sample: 3,
  },
  {
    name: 'source_video_id',
    accessor: 'context["source_video_id"]',
    type: 'str',
    range: 'identifier or empty text',
    description: 'Video that opened a related-video ranking, or an empty string for feed ranking.',
    sample: '',
  },
  {
    name: 'interaction_count',
    accessor: 'context["interaction_count"]',
    type: 'int',
    range: '0 or higher',
    description: 'Number of participant interactions available to the ranking call.',
    sample: 2,
  },
  {
    name: 'positive_interaction_count',
    accessor: 'context["positive_interaction_count"]',
    type: 'int',
    range: '0 or higher',
    description: 'Participant interactions interpreted as positive preference evidence.',
    sample: 1,
  },
  ...CONTEXT_DATA_VARIABLES,
]

const SAMPLE_ALGORITHM_INTERACTIONS: Array<Record<string, string | number>> = [
  { video_id: 'history-video-1', user_id: 'preview-participant', event_type: 'like', weight: 6, watch_time_ms: 60_000, rating: 0, created_at: '2026-08-14T09:12:00.000Z' },
  { video_id: 'history-video-2', user_id: 'preview-participant', event_type: 'dislike', weight: -3, watch_time_ms: 0, rating: 0, created_at: '2026-08-16T11:02:00.000Z' },
  { video_id: 'history-video-1', user_id: 'peer-participant-1', event_type: 'like', weight: 6, watch_time_ms: 60_000, rating: 0, created_at: '2026-08-15T10:41:00.000Z' },
  { video_id: 'sample-personalized', user_id: 'peer-participant-1', event_type: 'rating', weight: 6, watch_time_ms: 30_000, rating: 5, created_at: '2026-08-15T11:03:00.000Z' },
  { video_id: 'sample-popular', user_id: 'peer-participant-2', event_type: 'watch', weight: 3, watch_time_ms: 90_000, rating: 0, created_at: '2026-08-16T18:20:00.000Z' },
]

export const DEFAULT_ALGORITHM_PYTHON = `def score_candidate(candidate, context):
    """Return a finite number; candidates with higher scores rank first."""
    return (
        0.55 * candidate["popularity"]
        + 0.30 * candidate["tag_overlap"]
        + 0.15 * candidate["freshness"]
    )`

export const ALGORITHM_RECIPES: FilterRecipe[] = [
  {
    label: 'Balanced hybrid',
    description: 'Blend popularity, preference overlap, and freshness.',
    code: DEFAULT_ALGORITHM_PYTHON,
  },
  {
    label: 'Cold-start aware',
    description: 'Use metadata for new participants and preferences after positive feedback arrives.',
    code: `def score_candidate(candidate, context):
    if context["positive_interaction_count"] == 0:
        return 0.75 * candidate["popularity"] + 0.25 * candidate["freshness"]
    return 0.65 * candidate["tag_overlap"] + 0.35 * candidate["popularity"]`,
  },
  {
    label: 'Collaborative hybrid',
    description: 'Give interaction overlap most influence while retaining a popularity prior.',
    code: `def score_candidate(candidate, context):
    return (
        candidate["collaborative_score"]
        + 0.20 * candidate["popularity"]
        + 0.01 * candidate["position_bias"]
    )`,
  },
  {
    label: 'Reproducible exploration',
    description: 'Balance exploitation with a deterministic exploration signal.',
    code: `def score_candidate(candidate, context):
    exploitation = (
        0.70 * candidate["popularity"]
        + 0.30 * candidate["tag_overlap"]
    )
    return 0.80 * exploitation + 0.20 * candidate["exploration_score"]`,
  },
  {
    label: 'Collaborative similarity (numpy)',
    description: 'Build a user-item weight model from interaction history with numpy, cache it at module level, and rank by cosine similarity to positive participant history, falling back to popularity when history is empty.',
    code: `import numpy

MODEL_CACHE = {}

def build_model(interactions, participant_id):
    """Build unit-length rater vectors per video plus the participant's positive profile."""
    user_ids = sorted(set(row["user_id"] for row in interactions))
    user_index = {user_id: position for position, user_id in enumerate(user_ids)}
    weight_rows = {}
    for row in interactions:
        if row["weight"] > 0:
            video_users = weight_rows.setdefault(row["video_id"], {})
            video_users[row["user_id"]] = video_users.get(row["user_id"], 0.0) + row["weight"]
    unit_vectors = {}
    for video_id, video_users in weight_rows.items():
        vector = numpy.zeros(len(user_ids))
        for user_id, weight in video_users.items():
            vector[user_index[user_id]] = weight
        norm = float(numpy.sqrt(numpy.dot(vector, vector)))
        if norm > 0:
            unit_vectors[video_id] = vector / norm
    profile = numpy.zeros(len(user_ids))
    for video_id, video_users in weight_rows.items():
        own_weight = video_users.get(participant_id, 0.0)
        if own_weight > 0 and video_id in unit_vectors:
            profile = profile + own_weight * unit_vectors[video_id]
    profile_norm = float(numpy.sqrt(numpy.dot(profile, profile)))
    if profile_norm > 0:
        profile = profile / profile_norm
    return {"vectors": unit_vectors, "profile": profile, "has_history": profile_norm > 0}

def score_candidate(candidate, context):
    """Cosine similarity between the candidate's rater vector and the participant's positive history."""
    cache_key = context["experiment_id"] + "/" + context["participant_id"]
    if cache_key not in MODEL_CACHE:
        MODEL_CACHE[cache_key] = build_model(context["interactions"], context["participant_id"])
    model = MODEL_CACHE[cache_key]
    if not model["has_history"]:
        return candidate["popularity"]
    similarity = 0.0
    if candidate["video_id"] in model["vectors"]:
        similarity = float(numpy.dot(model["vectors"][candidate["video_id"]], model["profile"]))
    return similarity + 0.01 * candidate["popularity"]`,
  },
]

export function sampleAlgorithmRows(): FilterSample[] {
  const baseCandidate = Object.fromEntries(
    ALGORITHM_VARIABLES.map((variable) => [variable.name, variable.sample]),
  )
  const rows: Array<{ label: string; candidate: Record<string, PythonFilterValue> }> = [
    {
      label: 'Popular tutorial',
      candidate: {
        ...baseCandidate,
        video_id: 'sample-popular',
        title: 'Popular practical tutorial',
        popularity: 0.95,
        tag_overlap: 0.4,
        freshness: 0.45,
        collaborative_score: 1.2,
        exploration_score: 0.18,
        input_position: 1,
        position_bias: 0.67,
      },
    },
    {
      label: 'Personalized research video',
      candidate: {
        ...baseCandidate,
        video_id: 'sample-personalized',
        title: 'A personalized recommender systems paper',
        popularity: 0.58,
        tag_overlap: 3,
        freshness: 0.68,
        collaborative_score: 4.2,
        exploration_score: 0.54,
        input_position: 2,
        position_bias: 0.33,
      },
    },
    {
      label: 'Fresh discovery video',
      candidate: {
        ...baseCandidate,
        video_id: 'sample-discovery',
        title: 'New and unexpected discovery',
        popularity: 0.22,
        tag_overlap: 0,
        freshness: 0.98,
        collaborative_score: 0.1,
        exploration_score: 0.91,
        input_position: 3,
        position_bias: 0,
      },
    },
  ]
  const context: Record<string, PythonFilterValue> = {
    ...Object.fromEntries(ALGORITHM_CONTEXT_VARIABLES.map((variable) => [variable.name, variable.sample])),
    candidates: rows.map((row) => toBaseCandidateVariables(row.candidate)),
    interactions: SAMPLE_ALGORITHM_INTERACTIONS,
  }
  return rows.map((row) => ({ ...row, context }))
}
