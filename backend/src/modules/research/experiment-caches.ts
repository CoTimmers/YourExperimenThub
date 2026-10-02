import { forgetCompletionCaches } from './completion.js';
import { forgetImportedInteractions } from './imported-interactions.js';
import { forgetRankingCaches } from './participant-ranking.js';
import { forgetParticipantStudyPayloads } from './study-payload.js';

/**
 * Drops this replica's derived caches of an experiment after it changed or
 * was deleted (other replicas key them by version, so they never serve a
 * stale entry either).
 */
export function forgetExperimentCaches(experimentId: string): void {
  forgetImportedInteractions(experimentId);
  forgetParticipantStudyPayloads(experimentId);
  forgetCompletionCaches(experimentId);
  forgetRankingCaches(experimentId);
}
