import { describe, expect, it } from 'vitest';
import { MAX_PYTHON_FILTER_CODE_LENGTH } from '../src/modules/research/python-filter-client.js';
import { ExperimentDraftSchema } from '../src/modules/research/routes.js';

const baseDraft = {
  id: 'experiment-1',
  code: 'STUDY1',
  name: 'Study',
  status: 'draft',
  datasetMode: 'platform',
  videoFormat: 'long',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function issuePaths(overrides: Record<string, unknown>): string[] {
  const result = ExperimentDraftSchema.safeParse({ ...baseDraft, ...overrides });
  expect(result.success).toBe(false);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

describe('research experiment custom algorithm schema', () => {
  it('accepts a paired researcher-defined Python scorer', () => {
    const result = ExperimentDraftSchema.safeParse({
      ...baseDraft,
      customAlgorithmName: 'researcher-score',
      customAlgorithmCode: 'def score_candidate(candidate, context):\n    return 0.5',
    });

    expect(result.success).toBe(true);
  });

  it('requires the custom algorithm name and implementation as a pair', () => {
    expect(issuePaths({ customAlgorithmName: 'researcher-score' })).toContain('customAlgorithmCode');
    expect(issuePaths({
      customAlgorithmCode: 'def score_candidate(candidate, context):\n    return 0.5',
    })).toContain('customAlgorithmName');
  });

  it('caps researcher-defined algorithm source at the Python component limit', () => {
    expect(issuePaths({
      customAlgorithmName: 'researcher-score',
      customAlgorithmCode: 'x'.repeat(MAX_PYTHON_FILTER_CODE_LENGTH + 1),
    })).toContain('customAlgorithmCode');
  });

  it('rejects case-insensitive collisions with every built-in algorithm ID', () => {
    for (const name of ['POPULARITY', 'Recency', 'Content-Tags', 'ITEM-KNN', 'Epsilon-Greedy', 'Python-HTTP']) {
      expect(issuePaths({
        customAlgorithmName: name,
        customAlgorithmCode: 'def score_candidate(candidate, context):\n    return 0.5',
      })).toContain('customAlgorithmName');
    }
  });

  it('rejects duplicate and unknown built-in arm IDs', () => {
    expect(issuePaths({ algorithms: ['popularity', 'POPULARITY'] })).toContain('algorithms');
    expect(issuePaths({ algorithms: ['unregistered-ranker'] })).toContain('algorithms.0');
  });

  it('canonicalizes codes and rejects unsupported lifecycle states', () => {
    const parsed = ExperimentDraftSchema.parse({
      ...baseDraft,
      code: ' study-one ',
      algorithms: ['popularity'],
    });
    expect(parsed.code).toBe('STUDY-ONE');
    expect(ExperimentDraftSchema.safeParse({
      ...baseDraft,
      algorithms: ['popularity'],
      status: 'public-ish',
    }).success).toBe(false);
  });

  it('accepts a versioned published snapshot as a distinct recommendation arm', () => {
    const result = ExperimentDraftSchema.safeParse({
      ...baseDraft,
      publishedAlgorithms: [{
        publicationId: 'publication-1',
        name: 'Community baseline',
        version: 3,
        authorDisplayName: 'Researcher',
        description: 'Frozen version three.',
        source: 'def score_candidate(candidate, context):\n    return 0.5',
        contractVersion: 'candidate-context-v1',
        checksum: 'a'.repeat(64),
      }],
    });
    expect(result.success).toBe(true);
  });
});
