import { describe, expect, it } from 'vitest'
import { ENVIRONMENT_LIMITS } from './experimentContract'
import {
  CPU_ONLY_NOTE,
  formatBytes,
  formatComputeSeconds,
  isEnvironmentSelectable,
  normalizePackageName,
  quotaUsage,
  requirementSizeWarning,
  validateEnvironmentName,
  validateRequirementLine,
  validateRequirements,
} from './environments'

describe('validateRequirementLine', () => {
  it('accepts exactly pinned packages with optional extras', () => {
    for (const line of ['numpy==1.26.4', 'scikit-learn==1.5.0', 'Requests[security,socks]==2.32.3', 'torch==2.4.0+cpu', 'pkg_a==1.0rc1']) {
      expect(validateRequirementLine(line), line).toBeNull()
    }
    expect(validateRequirementLine('')).toBeNull()
  })

  it('refuses unpinned or loosely pinned lines', () => {
    expect(validateRequirementLine('numpy')).toContain('A pinned version is required')
    expect(validateRequirementLine('numpy>=1.20')).toContain('Pin exactly one version')
    expect(validateRequirementLine('numpy~=1.20')).toContain('Pin exactly one version')
    // Same grammar as the API: spaces around == are accepted.
    expect(validateRequirementLine('numpy == 1.26.4')).toBeNull()
    expect(validateRequirementLine('numpy==')).toContain('name==version')
    expect(validateRequirementLine('numpy==1.*')).toContain('Wildcard versions')
    expect(validateRequirementLine('pkg==v1')).toContain('name==version')
    expect(validateRequirementLine('numpy==1.26.4 # pinned')).toContain('Inline comments')
  })

  it('refuses options, URLs, paths, markers and hashes', () => {
    expect(validateRequirementLine('-e .')).toContain('pip options')
    expect(validateRequirementLine('--index-url https://example.org/simple')).toContain('pip options')
    expect(validateRequirementLine('git+https://github.com/org/repo.git')).toContain('URLs')
    expect(validateRequirementLine('pkg @ https://example.org/pkg.whl')).toContain('URLs')
    expect(validateRequirementLine('./dist/pkg-1.0-py3-none-any.whl')).toContain('Local paths')
    expect(validateRequirementLine('numpy==1.26.4; python_version < "3.12"')).toContain('markers')
    expect(validateRequirementLine('numpy==1.26.4 --hash=sha256:abc')).toContain('Hashes')
  })

  it('refuses GPU packages with a clear message', () => {
    for (const line of ['nvidia-cudnn-cu12==9.1.0', 'cupy-cuda12x==13.2.0', 'tensorflow-gpu==2.12.0', 'jax-cuda12-plugin==0.4.30', 'jaxlib==0.4.30+cuda12', 'jax[cuda12]==0.4.30', 'onnxruntime-gpu==1.18.0', 'faiss-gpu==1.7.2', 'torch==2.4.0+cu121']) {
      const message = validateRequirementLine(line)
      expect(message, line).toContain('GPU')
      expect(message, line).toContain('CPU-only')
    }
    expect(validateRequirementLine('jaxlib==0.4.30')).toBeNull()
    expect(validateRequirementLine('jax==0.4.30')).toBeNull()
  })

  it('warns about packages that exceed the size cap without refusing them', () => {
    expect(validateRequirementLine('torch==2.4.0')).toBeNull()
    expect(requirementSizeWarning('torch==2.4.0')).toContain('size limit')
    expect(requirementSizeWarning('numpy==1.26.4')).toBeNull()
    expect(CPU_ONLY_NOTE).toContain('GPU packages are not supported')
    expect(CPU_ONLY_NOTE).toContain('torch')
  })
})

describe('validateRequirements', () => {
  it('collects line-numbered errors, ignores comments and blank lines, and detects duplicates', () => {
    const result = validateRequirements('# science\nnumpy==1.26.4\n\nscipy\nNumPy==1.26.4\nnvidia-nccl-cu12==2.20.5\n')
    expect(result.valid).toBe(false)
    expect(result.requirements).toEqual(['numpy==1.26.4', 'scipy', 'NumPy==1.26.4', 'nvidia-nccl-cu12==2.20.5'])
    expect(result.errors.map((issue) => issue.line)).toEqual([4, 5, 6])
    expect(result.errors[1]!.message).toBe('numpy is already pinned on line 2.')
    expect(result.errors[2]!.message).toContain('GPU')
  })

  it('bounds the line count and total length', () => {
    const many = Array.from({ length: ENVIRONMENT_LIMITS.requirementLinesMax + 1 }, (_, index) => `pkg${index}==1.0`).join('\n')
    const countResult = validateRequirements(many)
    expect(countResult.valid).toBe(false)
    expect(countResult.errors.at(-1)?.message).toContain(`at most ${ENVIRONMENT_LIMITS.requirementLinesMax} packages`)
    const long = `${'a'.repeat(ENVIRONMENT_LIMITS.requirementsMaxChars)}==1.0`
    expect(validateRequirements(long).errors[0]!.message).toContain(ENVIRONMENT_LIMITS.requirementsMaxChars.toLocaleString())
  })

  it('accepts a clean list and reports size warnings separately', () => {
    const result = validateRequirements('lightgbm==4.5.0\ntorch==2.4.0')
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toMatchObject({ line: 2, text: 'torch==2.4.0' })
    expect(validateRequirements('')).toEqual({ valid: true, errors: [], warnings: [], requirements: [] })
  })
})

describe('environment helpers', () => {
  it('normalises package names per PEP 503', () => {
    expect(normalizePackageName('Scikit_Learn')).toBe('scikit-learn')
    expect(normalizePackageName('zope.interface')).toBe('zope-interface')
  })

  it('validates the environment name bounds', () => {
    expect(validateEnvironmentName('  ')).toBe('Give the environment a name.')
    expect(validateEnvironmentName('x'.repeat(ENVIRONMENT_LIMITS.nameMaxLength + 1))).toContain(String(ENVIRONMENT_LIMITS.nameMaxLength))
    expect(validateEnvironmentName('boosting')).toBeNull()
  })

  it('only lets ready environments back a published arm', () => {
    expect(isEnvironmentSelectable({ status: 'ready' })).toBe(true)
    expect(isEnvironmentSelectable({ status: 'building' })).toBe(false)
    expect(isEnvironmentSelectable({ status: 'failed' })).toBe(false)
    expect(isEnvironmentSelectable(null)).toBe(false)
  })

  it('formats bytes, compute seconds and quota usage', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1_536)).toBe('1.5 KB')
    expect(formatBytes(734_003_200)).toBe('700 MB')
    expect(formatBytes(1_073_741_824)).toBe('1.0 GB')
    expect(formatBytes(Number.NaN)).toBe('0 B')
    expect(formatComputeSeconds(45)).toBe('45 s')
    expect(formatComputeSeconds(125)).toBe('2 min 5 s')
    expect(formatComputeSeconds(7_200)).toBe('2 h')
    expect(formatComputeSeconds(3_660)).toBe('1 h 1 min')
    expect(quotaUsage(2, 3)).toEqual({ used: 2, limit: 3, percent: 67, exhausted: false })
    expect(quotaUsage(3, 3)).toEqual({ used: 3, limit: 3, percent: 100, exhausted: true })
    expect(quotaUsage(5, 0)).toEqual({ used: 5, limit: 0, percent: 0, exhausted: false })
  })
})

describe('sandbox request errors and environment references', () => {
  it('explains executor, quota and rate-limit failures', async () => {
    const { sandboxRequestErrorMessage } = await import('./environments')
    expect(sandboxRequestErrorMessage({ status: 503, code: 'EXECUTOR_BUSY', message: 'busy', retryAfterSeconds: 12 }, 'x')).toContain('in 12 s')
    expect(sandboxRequestErrorMessage({ status: 503, code: 'EXECUTOR_UNAVAILABLE', message: 'down' }, 'x')).toMatch(/unavailable right now.*down$/)
    // Its own code (the executor refuses work until its runtime is verified), with the Retry-After wait.
    const unverified = sandboxRequestErrorMessage({ status: 503, code: 'RUNTIME_UNVERIFIED', message: 'Project validation was refused', retryAfterSeconds: 30 }, 'x')
    expect(unverified).toContain('has not yet verified that its sandbox runtime isolates researcher code')
    expect(unverified).toContain('in 30 s')
    expect(sandboxRequestErrorMessage({ status: 503, code: 'RUNTIME_UNVERIFIED', message: '' }, 'x')).toContain('in a moment')
    expect(sandboxRequestErrorMessage({ status: 507, code: 'ENV_STORAGE_FULL', message: 'Storage is full.' }, 'x')).toBe('Storage is full.')
    expect(sandboxRequestErrorMessage({ status: 409, code: 'COMPUTE_QUOTA_EXCEEDED', message: 'Spent.' }, 'x')).toContain('midnight UTC')
    expect(sandboxRequestErrorMessage({ status: 429, code: 'RATE_LIMITED', message: 'Slow' }, 'x')).toContain('Too many requests')
    expect(sandboxRequestErrorMessage({ status: 400, code: 'VALIDATION', message: 'line 2: bad' }, 'x')).toBe('line 2: bad')
    expect(sandboxRequestErrorMessage(null, 'fallback')).toBe('fallback')
  })

  it('counts archived experiments as references (contract C18)', async () => {
    const { experimentsUsingEnvironment } = await import('./environments')
    const experiments = [
      { id: 'a', status: 'archived', customProjectEnvironmentId: 'env-1' },
      { id: 'b', status: 'published', customProjectEnvironmentId: 'env-2' },
    ]
    expect(experimentsUsingEnvironment(experiments, 'env-1').map((item) => item.id)).toEqual(['a'])
  })
})

