import { rankResearchExperiment } from '../../api/endpoints.ts'
import { flushParticipantInteractionOutbox } from './participant.ts'
import type { ExperimentDraft, ExperimentRecommendationCandidate, RecommendationVideoInput } from './types.ts'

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
