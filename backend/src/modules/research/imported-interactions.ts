import { prisma } from '../../lib/prisma.js';
import {
  dataVersionCacheKey,
  dataVersionCachePrefix,
  dataVersionTag,
  type ExperimentDataVersion,
} from './data-version.js';
import { ByteLruCache } from './lru-cache.js';
import {
  MAX_EXPERIMENT_RANK_INTERACTIONS,
  serializeInteractions,
  type SerializedInteractions,
} from './python-filter-client.js';
import { toPythonExperimentInteraction } from './serializers.js';

// The researcher-imported interaction history of participant rankings (up to
// MAX_EXPERIMENT_RANK_INTERACTIONS rows). It only changes when the experiment
// is saved, which bumps syncVersion, so it is identified by the experiment's
// data version (id, dataEpoch, syncVersion — see data-version.ts): the
// recommender keeps it under that `datasetKey` (scoped by the owner) and asks
// for it (409 DATASET_COLD) only when it does not hold it; this replica reads
// it once per version and keeps it serialized in a bounded LRU for those
// resends. A ranking call itself queries only the participant's own recent
// history (C15 / item 12).

/** The newest imported rows, oldest first, as JSON array elements. */
export type ImportedInteractionWindow = SerializedInteractions;

const MAX_CACHED_WINDOWS = 32;
// Characters (one-byte strings in practice) kept across windows.
const MAX_CACHED_CHARACTERS = 160 * 1024 * 1024;

const windows = new ByteLruCache<ImportedInteractionWindow>(
  MAX_CACHED_WINDOWS,
  MAX_CACHED_CHARACTERS,
  (window) => window.json.length + window.offsets.length * 8,
);

/**
 * The recommender's key for an experiment version's imported history (same
 * content => same key; a recreated experiment id never reuses one):
 * `<experimentId>:<dataEpoch>:<syncVersion>`, at most 120 + 1 + 36 + 1 + 10
 * characters (the recommender accepts 200).
 */
export function importedDatasetKey(experiment: ExperimentDataVersion): string {
  return `${experiment.id}:${dataVersionTag(experiment)}`;
}

async function loadWindow(experimentId: string): Promise<ImportedInteractionWindow> {
  // Served by the (experimentId, source, createdAt DESC, interactionId DESC) index.
  const rows = await prisma.researchExperimentInteraction.findMany({
    where: { experimentId, source: 'imported' },
    orderBy: [{ createdAt: 'desc' }, { interactionId: 'desc' }],
    take: MAX_EXPERIMENT_RANK_INTERACTIONS,
    select: {
      participantId: true,
      videoId: true,
      eventType: true,
      rating: true,
      liked: true,
      watchTimeMs: true,
      createdAt: true,
      metadata: true,
    },
  });
  // Oldest first, as the recommender and projects expect.
  return serializeInteractions(rows.reverse().map(toPythonExperimentInteraction));
}

export function importedInteractionWindow(experiment: ExperimentDataVersion): Promise<ImportedInteractionWindow> {
  return windows.getOrLoad(dataVersionCacheKey(experiment), () => loadWindow(experiment.id));
}

/** Frees this replica's windows of an experiment (after a save or delete; other replicas age them out). */
export function forgetImportedInteractions(experimentId: string): void {
  const prefix = dataVersionCachePrefix(experimentId);
  windows.deleteWhere((key) => key.startsWith(prefix));
}

/** Test hook. */
export function importedInteractionCacheStats(): { entries: number; bytes: number } {
  return windows.stats();
}

export function clearImportedInteractionCache(): void {
  windows.clear();
}
