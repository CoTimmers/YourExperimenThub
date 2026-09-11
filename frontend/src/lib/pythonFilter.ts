import type { CustomFilterStage } from './filterConfiguration.ts'

export const MAX_PYTHON_FILTER_LENGTH = 50_000
export type CustomPythonStage = CustomFilterStage | 'algorithm'

export function validatePythonMethodStructure(stage: CustomPythonStage, source: string): string | null {
  const expectedName = stage === 'pre' ? 'pre_filter' : stage === 'post' ? 'post_filter' : 'score_candidate'
  const trimmed = source.trim()
  if (!trimmed) return 'Python implementation is required.'
  if (source.length > MAX_PYTHON_FILTER_LENGTH) {
    return `Python implementations support at most ${MAX_PYTHON_FILTER_LENGTH.toLocaleString()} characters.`
  }

  // Module-level imports, constants, and helper functions may precede the entry
  // definition, so it only has to start a line somewhere in the source. The
  // params may span multiple lines and carry a trailing comma (as the server
  // AST validator accepts) — \s* spans newlines — but must stay exactly
  // candidate, context in order with nothing renamed or added.
  const definition = new RegExp(
    `^def\\s+${expectedName}\\s*\\(\\s*candidate\\s*,\\s*context\\s*,?\\s*\\)\\s*:`,
    'm',
  )
  if (!definition.test(source)) {
    return `Define at the top level: def ${expectedName}(candidate, context): — imports, constants, and helper functions may appear above it.`
  }
  if (!/^\s+return\b/m.test(source)) return 'The Python function needs to return a value.'
  return null
}

export function validatePythonFilterStructure(stage: CustomFilterStage, source: string): string | null {
  return validatePythonMethodStructure(stage, source)
}
