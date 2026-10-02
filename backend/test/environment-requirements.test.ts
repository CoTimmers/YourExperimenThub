import { describe, expect, it } from 'vitest';
import {
  ENVIRONMENT_LIMITS,
  isGpuPackage,
  normalizePackageName,
  normalizeRequirements,
  requirementsHash,
  validateRequirements,
} from '../src/modules/research/environment-requirements.js';

describe('environment requirement rules (contract P3)', () => {
  it('accepts pinned PyPI releases with optional extras and ignores comments', () => {
    const result = validateRequirements('# pinned\nrequests==2.32.3\n\nScikit_Learn[Extra1, extra2]==1.5.2\nnumpy == 2.1.1rc1\n');
    expect(result.errors).toEqual([]);
    expect(result.requirements.map((item) => [item.line, item.name, item.extras, item.version])).toEqual([
      [2, 'requests', [], '2.32.3'],
      [4, 'scikit-learn', ['Extra1', 'extra2'], '1.5.2'],
      [5, 'numpy', [], '2.1.1rc1'],
    ]);
  });

  it('names the offending line for every refused form', () => {
    const cases: Array<[string, RegExp]> = [
      ['numpy>=2', /Line 1 .*pin exactly one version with ==/],
      ['numpy', /Line 1 .*pinned version is required/],
      ['numpy==1.*', /Line 1 .*wildcard/],
      ['-e .', /Line 1 .*pip options/],
      ['--index-url https://evil.example', /Line 1 .*pip options/],
      ['numpy==2.1.1 --hash=sha256:abc', /Line 1 .*hashes are not supported/],
      ['numpy==2.1.1; python_version < "3.13"', /Line 1 .*environment markers/],
      ['pkg @ https://example.com/pkg.whl', /Line 1 .*URLs and VCS references/],
      ['git+https://github.com/org/repo', /Line 1 .*URLs and VCS references/],
      ['./local/package', /Line 1 .*local paths/],
      ['/abs/path', /Line 1 .*local paths/],
      ['numpy==2.1.1 # inline', /Line 1 .*inline comments/],
      ['not a package==1', /Line 1 .*expected name==version/],
      ['numpy==2.1.1\nNumPy==2.1.0', /Line 2 .*already listed on line 1/],
    ];
    for (const [text, pattern] of cases) {
      const result = validateRequirements(text);
      expect(result.errors, text).toHaveLength(1);
      expect(result.errors[0], text).toMatch(pattern);
    }
  });

  it('refuses GPU packages with a clear CPU-only message', () => {
    for (const line of ['nvidia-cudnn-cu12==9.1.0', 'cupy-cuda12x==13.3.0', 'tensorflow-gpu==2.12.0', 'jax-cuda12-plugin==0.4.35', 'onnxruntime-gpu==1.19.0', 'jax[cuda12]==0.4.35', 'faiss-gpu==1.7.2', 'jaxlib==0.4.30+cuda12', 'torch==2.4.0+cu121']) {
      const result = validateRequirements(line);
      expect(result.errors, line).toHaveLength(1);
      expect(result.errors[0], line).toMatch(/GPU package.*CPU-only/);
    }
    expect(isGpuPackage('jaxlib', [])).toBe(false);
    expect(isGpuPackage('scikit-learn', [])).toBe(false);
    expect(isGpuPackage('cuda-python', [])).toBe(true);
  });

  it('warns about very large CPU wheels without refusing them', () => {
    const result = validateRequirements('torch==2.4.0');
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/torch.*size cap/);
  });

  it('enforces the line and character limits', () => {
    const tooMany = Array.from({ length: ENVIRONMENT_LIMITS.requirementLinesMax + 1 }, (_, index) => `pkg${index}==1.0`).join('\n');
    expect(validateRequirements(tooMany).errors[0]).toMatch(/At most 40 requirement lines/);
    const tooLong = 'a'.repeat(ENVIRONMENT_LIMITS.requirementsMaxChars + 1);
    expect(validateRequirements(tooLong).errors[0]).toMatch(/at most 4,000 characters/);
  });

  it('normalizes names and orders lines so identical requirements share one hash', () => {
    expect(normalizePackageName('Scikit_Learn.Extras')).toBe('scikit-learn-extras');
    const left = validateRequirements('requests==2.32.3\nnumpy[B,a]==2.1.1').requirements;
    const right = validateRequirements('# other order\nNumPy[a, b]==2.1.1\nrequests == 2.32.3').requirements;
    expect(normalizeRequirements(left)).toBe('numpy[a,b]==2.1.1\nrequests==2.32.3');
    expect(normalizeRequirements(left)).toBe(normalizeRequirements(right));
    expect(requirementsHash('scientific-cpu-1', normalizeRequirements(left))).toBe(requirementsHash('scientific-cpu-1', normalizeRequirements(right)));
    expect(requirementsHash('other-base', normalizeRequirements(left))).not.toBe(requirementsHash('scientific-cpu-1', normalizeRequirements(left)));
  });
});
