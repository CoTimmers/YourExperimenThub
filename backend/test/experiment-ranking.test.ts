import { describe, expect, it } from 'vitest';
import {
  fallbackExperimentRanking,
  intersectExperimentCandidateIds,
  sanitizePythonRanking,
} from '../src/modules/research/experiment-ranking.js';

describe('participant experiment ranking boundaries', () => {
  it('deduplicates participant candidates and intersects them with server data', () => {
    expect(intersectExperimentCandidateIds(
      [' video-a ', 'unknown', 'video-a', 'video-b'],
      new Set(['video-a', 'video-b', 'video-c']),
    )).toEqual(['video-a', 'video-b']);
  });

  it('drops unknown and duplicate IDs returned by Python while preserving rank', () => {
    const items = sanitizePythonRanking([
      { videoId: 'unknown', score: 10 },
      { videoId: 'video-b', score: 9 },
      { videoId: 'video-b', score: 8 },
      { videoId: 'video-a', score: 7 },
      { videoId: 'video-c', score: 6 },
    ], new Set(['video-a', 'video-b', 'video-c']), 2);

    expect(items).toEqual([
      { videoId: 'video-b', score: 9 },
      { videoId: 'video-a', score: 7 },
    ]);
  });

  it('creates a bounded dataset-order fallback without inventing scores', () => {
    expect(fallbackExperimentRanking(['video-a', 'video-b', 'video-c'], 2)).toEqual([
      { videoId: 'video-a' },
      { videoId: 'video-b' },
    ]);
  });
});
