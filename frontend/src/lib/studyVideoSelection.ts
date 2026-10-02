import { experimentTrainingVideoIds, type ExperimentDraft } from './experiments.ts'

function stableVideoHash(value: string): number {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/** A per-participant order that stays the same across visits (seeded by study and participant). */
export function stableVideoOrder(videoIds: readonly string[], seed: string): string[] {
  return Array.from(new Set(videoIds)).sort(
    (left, right) => stableVideoHash(`${seed}:${left}`) - stableVideoHash(`${seed}:${right}`),
  )
}

/**
 * The videos of a training (data collection) study: the researcher's
 * predefined list, or a per-participant random sample of `interactionDepth`
 * videos. Both come only from the study's own playable member videos — the
 * server refuses interactions on any other video (400), so a platform-wide
 * sample is never drawn.
 */
export function trainingVideoIds(
  experiment: Pick<ExperimentDraft, 'id' | 'datasetMode' | 'trainingVideoSelection' | 'trainingVideoIds' | 'interactionDepth'>,
  playableMemberIds: readonly string[],
  participantSeed: string,
): string[] {
  const playable = new Set(playableMemberIds)
  if (experiment.trainingVideoSelection === 'predefined') {
    return Array.from(new Set(experimentTrainingVideoIds(experiment).filter((id) => playable.has(id))))
  }
  const target = Math.max(1, experiment.interactionDepth)
  return stableVideoOrder([...playable], `${experiment.id}:${participantSeed}`).slice(0, target)
}
