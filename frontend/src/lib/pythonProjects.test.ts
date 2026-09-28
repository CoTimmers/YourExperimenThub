import { describe, expect, it } from 'vitest'
import { PROJECT_ENTRY_FILE, PROJECT_LIMITS } from './experimentContract'
import {
  createProjectStarterFiles,
  definesRecommenderClass,
  normalizeProjectFiles,
  removeProjectFile,
  renameProjectFile,
  sortedProjectPaths,
  upsertProjectFile,
  validateProjectFileContent,
  validateProjectFilePath,
  validateProjectFiles,
} from './pythonProjects'

const MINIMAL_RECOMMENDER = 'class Recommender:\n    def rank(self, request):\n        return {}\n'

describe('normalizeProjectFiles', () => {
  it('defaults anything that is not a path map to an empty project', () => {
    expect(normalizeProjectFiles(undefined)).toEqual({})
    expect(normalizeProjectFiles(null)).toEqual({})
    expect(normalizeProjectFiles('recommender.py')).toEqual({})
    expect(normalizeProjectFiles(['recommender.py'])).toEqual({})
  })

  it('keeps only string contents', () => {
    expect(normalizeProjectFiles({ 'recommender.py': 'x', 'weights.json': 42, 'notes.md': null })).toEqual({ 'recommender.py': 'x' })
  })
})

describe('validateProjectFilePath', () => {
  it('accepts relative text files up to three directories deep', () => {
    for (const path of ['recommender.py', 'features.py', 'data/weights.json', 'a/b/c/d.py', 'notes-v2.md', 'x_y/z.csv', 'README.txt']) {
      expect(validateProjectFilePath(path), path).toBeNull()
    }
  })

  it('refuses empty, absolute, escaping, deep, hidden and non-text paths', () => {
    expect(validateProjectFilePath('')).toContain('Enter a file path')
    expect(validateProjectFilePath(' a.py')).toContain('spaces')
    expect(validateProjectFilePath('/etc/passwd.txt')).toContain('absolute')
    expect(validateProjectFilePath('../secrets.py')).toContain('..')
    expect(validateProjectFilePath('a/../b.py')).toContain('..')
    expect(validateProjectFilePath('a\\b.py')).toContain('backslashes')
    expect(validateProjectFilePath('a/b/c/d/e.py')).toContain(`${PROJECT_LIMITS.pathSegmentsMax - 1} directories`)
    expect(validateProjectFilePath('.hidden.py')).toContain('letters, digits')
    expect(validateProjectFilePath('-dash.py')).toContain('letters, digits')
    expect(validateProjectFilePath('model.pkl')).toContain('.py, .json, .txt, .csv or .md')
    expect(validateProjectFilePath('a//b.py')).toContain('letters, digits')
    expect(validateProjectFilePath('dir/')).toContain('letters, digits')
  })

  it('refuses duplicates except the file being renamed', () => {
    expect(validateProjectFilePath('features.py', ['recommender.py', 'features.py'])).toContain('already exists')
    expect(validateProjectFilePath('features.py', ['recommender.py', 'features.py'], 'features.py')).toBeNull()
  })
})

describe('validateProjectFileContent', () => {
  it('bounds one file by the contract', () => {
    expect(validateProjectFileContent('x'.repeat(PROJECT_LIMITS.fileMaxChars))).toBeNull()
    expect(validateProjectFileContent('x'.repeat(PROJECT_LIMITS.fileMaxChars + 1))).toContain(PROJECT_LIMITS.fileMaxChars.toLocaleString())
  })
})

describe('validateProjectFiles', () => {
  it('needs the entry module and reports per-file issues', () => {
    expect(validateProjectFiles({}).errors).toEqual([`Add at least ${PROJECT_ENTRY_FILE} to the project.`])
    const missingEntry = validateProjectFiles({ 'helpers.py': 'x = 1' })
    expect(missingEntry.valid).toBe(false)
    expect(missingEntry.errors).toEqual([`The project needs a ${PROJECT_ENTRY_FILE} entry module.`])

    const badPath = validateProjectFiles({ [PROJECT_ENTRY_FILE]: MINIMAL_RECOMMENDER, '../x.py': '' })
    expect(badPath.valid).toBe(false)
    expect(badPath.fileIssues['../x.py']).toContain('..')
    expect(badPath.errors[0]).toMatch(/^\.\.\/x\.py: /)
  })

  it('bounds the file count and the total size', () => {
    const many: Record<string, string> = { [PROJECT_ENTRY_FILE]: MINIMAL_RECOMMENDER }
    for (let index = 0; index < PROJECT_LIMITS.filesMax; index += 1) many[`m${index}.py`] = ''
    expect(validateProjectFiles(many).errors[0]).toContain(`at most ${PROJECT_LIMITS.filesMax} files`)

    const big = 'x'.repeat(PROJECT_LIMITS.fileMaxChars)
    const total = validateProjectFiles({ [PROJECT_ENTRY_FILE]: MINIMAL_RECOMMENDER, 'a.txt': big, 'b.txt': big, 'c.txt': big })
    expect(total.valid).toBe(false)
    expect(total.errors[0]).toContain('All files together')
    expect(total.totalChars).toBe(3 * PROJECT_LIMITS.fileMaxChars + MINIMAL_RECOMMENDER.length)
  })

  it('separates savable from publishable: the entry class only gates publishing', () => {
    const noClass = validateProjectFiles({ [PROJECT_ENTRY_FILE]: 'def rank(request):\n    return {}\n' })
    expect(noClass.valid).toBe(true)
    expect(noClass.publishable).toBe(false)
    expect(noClass.errors).toEqual([`${PROJECT_ENTRY_FILE} must define class Recommender with a rank(self, request) method.`])
    expect(definesRecommenderClass('class Recommender(Base):\n    pass')).toBe(true)
    expect(definesRecommenderClass('# class Recommender\nclass RecommenderImpl: pass')).toBe(false)

    const good = validateProjectFiles({ [PROJECT_ENTRY_FILE]: MINIMAL_RECOMMENDER })
    expect(good).toMatchObject({ valid: true, publishable: true, errors: [], fileCount: 1 })
  })
})

describe('starter template', () => {
  it('is a valid, publishable project with the entry module first', () => {
    const files = createProjectStarterFiles()
    expect(validateProjectFiles(files)).toMatchObject({ valid: true, publishable: true, errors: [] })
    expect(sortedProjectPaths(files)[0]).toBe(PROJECT_ENTRY_FILE)
    expect(files[PROJECT_ENTRY_FILE]).toContain('import numpy')
    expect(files[PROJECT_ENTRY_FILE]).toContain('from sklearn')
    expect(files[PROJECT_ENTRY_FILE]).toContain('def fit(self, dataset)')
    expect(files[PROJECT_ENTRY_FILE]).toContain('def rank(self, request)')
    expect(files['features.py']).toContain('def positive_video_ids')
    expect(files['README.md']).toContain('{videoId: score}')
    // Fresh copies every time so edits never leak into the template.
    expect(createProjectStarterFiles()).not.toBe(files)
  })
})

describe('project file operations', () => {
  it('never mutate the input', () => {
    const files = { [PROJECT_ENTRY_FILE]: 'a', 'b.py': 'b' }
    const added = upsertProjectFile(files, 'c.py', 'c')
    expect(added).toEqual({ ...files, 'c.py': 'c' })
    expect(files).toEqual({ [PROJECT_ENTRY_FILE]: 'a', 'b.py': 'b' })
    expect(removeProjectFile(added, 'b.py')).toEqual({ [PROJECT_ENTRY_FILE]: 'a', 'c.py': 'c' })
    expect(renameProjectFile(files, 'b.py', 'lib/b.py')).toEqual({ [PROJECT_ENTRY_FILE]: 'a', 'lib/b.py': 'b' })
    expect(renameProjectFile(files, 'missing.py', 'x.py')).toBe(files)
    expect(renameProjectFile(files, 'b.py', 'b.py')).toBe(files)
  })
})
