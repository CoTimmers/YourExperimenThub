import { describe, expect, it } from 'vitest'
import { MAX_PYTHON_FILTER_LENGTH, validatePythonMethodStructure } from './pythonFilter'

describe('validatePythonMethodStructure', () => {
  it('accepts the expected entry point with helpers above it', () => {
    const source = [
      'import math',
      'THRESHOLD = 0.5',
      'def helper(x):',
      '    return x * 2',
      'def pre_filter(candidate, context):',
      '    return helper(candidate["popularity"]) > THRESHOLD',
    ].join('\n')
    expect(validatePythonMethodStructure('pre', source)).toBeNull()
  })

  it('accepts multi-line parameters with a trailing comma', () => {
    const source = 'def score_candidate(\n    candidate,\n    context,\n):\n    return 1.0'
    expect(validatePythonMethodStructure('algorithm', source)).toBeNull()
  })

  it('names the required function per stage', () => {
    expect(validatePythonMethodStructure('post', 'def pre_filter(candidate, context):\n    return 1')).toContain('post_filter')
    expect(validatePythonMethodStructure('algorithm', 'def rank(candidate, context):\n    return 1')).toContain('score_candidate')
  })

  it('rejects empty sources, renamed parameters, missing returns and oversized code', () => {
    expect(validatePythonMethodStructure('pre', '   ')).toBe('Python implementation is required.')
    expect(validatePythonMethodStructure('pre', 'def pre_filter(item, ctx):\n    return True')).toContain('def pre_filter(candidate, context)')
    expect(validatePythonMethodStructure('pre', 'def pre_filter(candidate, context):\n    pass')).toBe('The Python function needs to return a value.')
    const huge = `def pre_filter(candidate, context):\n    return True\n${'#'.repeat(MAX_PYTHON_FILTER_LENGTH)}`
    expect(validatePythonMethodStructure('pre', huge)).toContain('at most')
  })
})
