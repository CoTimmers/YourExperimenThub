import type { FeedbackType, PostFilterMethod, PreFilterMethod } from '../experimentContract.ts'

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

export const FEEDBACK_OPTIONS: Array<{ id: FeedbackType; label: string }> = [
  { id: 'text', label: 'Text feedback' },
  { id: 'likeDislike', label: 'Like / dislike' },
  { id: 'rating', label: 'Rating scale' },
  { id: 'implicit', label: 'Watch time' },
  { id: 'clicks', label: 'Clicks and impressions' },
]
