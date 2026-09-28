import { describe, expect, it } from 'vitest';
import {
  PROJECT_LIMITS,
  ProjectFilesSchema,
  canonicalProjectJson,
  hasProjectEntry,
  parseStoredProjectFiles,
  projectHash,
} from '../src/modules/research/project-files.js';
import { ExperimentDraftSchema } from '../src/modules/research/schemas.js';

const VALID = { 'recommender.py': 'class Recommender: ...', 'lib/util.py': 'X = 1', 'data/a/b/c.csv': '1,2' };

function issues(value: unknown): string[] {
  const result = ProjectFilesSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe('project files (contract P1)', () => {
  it('accepts relative text files up to three directories deep', () => {
    expect(issues(VALID)).toEqual([]);
    expect(hasProjectEntry(VALID)).toBe(true);
    expect(hasProjectEntry({ 'recommender.py': '   ' })).toBe(false);
  });

  it('rejects unsafe or unsupported paths', () => {
    for (const path of ['../escape.py', '/abs.py', 'a/b/c/d/e.py', 'model.pkl', '.hidden.py', 'space name.py', 'dir/', 'x.PY']) {
      expect(issues({ ...VALID, [path]: 'x' }), path).not.toEqual([]);
    }
  });

  it('enforces the count, per-file and total size limits', () => {
    const many = Object.fromEntries(Array.from({ length: PROJECT_LIMITS.filesMax + 1 }, (_, index) => [`f${index}.py`, 'x']));
    expect(issues(many)[0]).toMatch(/at most 20 files/);
    expect(issues({ 'recommender.py': 'x'.repeat(PROJECT_LIMITS.fileMaxChars + 1) })[0]).toMatch(/at most 200,000 characters/);
    const total = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`f${index}.py`, 'x'.repeat(PROJECT_LIMITS.fileMaxChars)]));
    expect(issues(total)[0]).toMatch(/500,000 characters in total/);
  });

  it('hashes the canonical (path-sorted) JSON', () => {
    const reordered = { 'lib/util.py': 'X = 1', 'data/a/b/c.csv': '1,2', 'recommender.py': 'class Recommender: ...' };
    expect(canonicalProjectJson(reordered)).toBe(canonicalProjectJson(VALID));
    expect(projectHash(reordered)).toBe(projectHash(VALID));
    expect(projectHash(VALID)).toMatch(/^[0-9a-f]{64}$/);
    expect(projectHash({ ...VALID, 'lib/util.py': 'X = 2' })).not.toBe(projectHash(VALID));
  });

  it('reads stored files tolerantly', () => {
    expect(parseStoredProjectFiles('')).toEqual({});
    expect(parseStoredProjectFiles('not json')).toEqual({});
    expect(parseStoredProjectFiles('[1]')).toEqual({});
    expect(parseStoredProjectFiles(JSON.stringify({ 'recommender.py': 'ok', '../bad.py': 'no', 'n.py': 5 }))).toEqual({ 'recommender.py': 'ok' });
  });

  it('requires a name and an entry module together in project mode', () => {
    const base = {
      id: 'exp-1',
      code: 'STUDY1',
      name: 'Study',
      status: 'draft',
      datasetMode: 'platform',
      videoFormat: 'long',
      algorithms: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const paths = (value: Record<string, unknown>) => {
      const result = ExperimentDraftSchema.safeParse({ ...base, ...value });
      return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
    };
    expect(paths({ customAlgorithmMode: 'project', customAlgorithmName: 'proj', customProjectFiles: VALID })).toEqual([]);
    expect(paths({ customAlgorithmMode: 'project', customAlgorithmName: 'proj' })).toContain('customProjectFiles');
    expect(paths({ customAlgorithmMode: 'project', customProjectFiles: VALID })).toContain('customAlgorithmName');
    // The quick-function source is ignored in project mode and does not satisfy the pairing rule.
    expect(paths({ customAlgorithmMode: 'project', customAlgorithmName: 'proj', customAlgorithmCode: 'def score_candidate(c, x): return 1' }))
      .toContain('customProjectFiles');
    expect(paths({ customAlgorithmName: 'proj', customProjectFiles: VALID })).toContain('customAlgorithmCode');
  });
});

describe('project dataset budget', () => {
  it('drops the oldest interactions until the serialized dataset fits', async () => {
    const { boundDatasetBytes } = await import('../src/modules/research/project-ranking.js');
    const interaction = (index: number) => ({
      userId: `u${index}`, videoId: 'v1', eventType: 'view', rating: '', liked: '', watchTimeMs: '',
      createdAt: `2025-01-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`, metadata: 'x'.repeat(1_000),
    });
    const dataset = { videos: [], interactions: Array.from({ length: 200 }, (_, index) => interaction(index)) };
    const bounded = boundDatasetBytes(dataset as never, 50_000);
    expect(Buffer.byteLength(JSON.stringify(bounded), 'utf8')).toBeLessThanOrEqual(50_000);
    expect(bounded.interactions.length).toBeGreaterThan(0);
    // The newest rows are kept.
    expect(bounded.interactions.at(-1)).toEqual(dataset.interactions.at(-1));
    // Small datasets are returned unchanged.
    expect(boundDatasetBytes(dataset as never)).toBe(dataset);
  });
});
