import type { PythonRankedItem } from './python-filter-client.js';

/** Preserve the participant-facing candidate order while removing duplicates
 * and IDs that the server did not load for this experiment. */
export function intersectExperimentCandidateIds(
  requestedIds: readonly string[],
  availableIds: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const rawId of requestedIds) {
    const videoId = rawId.trim();
    if (!videoId || seen.has(videoId) || !availableIds.has(videoId)) continue;
    seen.add(videoId);
    result.push(videoId);
  }
  return result;
}

/** Never trust IDs returned by the internal service. Unknown and duplicate
 * IDs are dropped before a result reaches a participant. */
export function sanitizePythonRanking(
  rankedItems: readonly PythonRankedItem[],
  eligibleIds: ReadonlySet<string>,
  limit: number,
): PythonRankedItem[] {
  const seen = new Set<string>();
  const result: PythonRankedItem[] = [];
  for (const item of rankedItems) {
    if (!eligibleIds.has(item.videoId) || seen.has(item.videoId)) continue;
    seen.add(item.videoId);
    result.push(item);
    if (result.length >= limit) break;
  }
  return result;
}

export function fallbackExperimentRanking(candidateIds: readonly string[], limit: number): PythonRankedItem[] {
  return candidateIds.slice(0, limit).map((videoId) => ({ videoId }));
}
