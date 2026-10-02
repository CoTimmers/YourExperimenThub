import { describe, expect, it } from 'vitest'
import { customizedPromptsOf, draftSnapshot, hasUnsavedChanges, sameValue } from './draftChanges'
import type { ExperimentDraft } from './experiments'

const notCustomized = { system: false, choice: false, feedback: false, questionnaire: false }

function draft(overrides: Partial<ExperimentDraft> = {}): ExperimentDraft {
  return {
    id: 'exp-1',
    code: 'STUDY-1',
    name: 'Study',
    status: 'draft',
    videoIds: 'a\nb',
    feedbackTypes: ['rating'],
    questions: [{ id: 'q1', text: 'Q?', type: 'text' }],
    syntheticSystemPrompt: 'generated system',
    syntheticChoicePrompt: 'generated choice',
    syntheticDecisionPrompt: 'generated feedback',
    syntheticQuestionnairePrompt: 'generated questionnaire',
    syncVersion: 3,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  } as ExperimentDraft
}

describe('unsaved-changes snapshots', () => {
  it('ignores timestamps, version, status and generated prompts', () => {
    const baseline = draftSnapshot(draft(), { customizedPrompts: notCustomized, selectedDatasetId: '' })
    const later = draftSnapshot(draft({
      updatedAt: '2026-09-29T00:00:00.000Z',
      syncVersion: 4,
      status: 'published',
      syntheticSystemPrompt: 'regenerated for another configuration',
    }), { customizedPrompts: notCustomized, selectedDatasetId: '' })
    expect(hasUnsavedChanges(baseline, later)).toBe(false)
  })

  it('sees edits of fields, nested lists, customized prompts and the chosen dataset', () => {
    const base = draftSnapshot(draft(), { customizedPrompts: notCustomized, selectedDatasetId: '' })
    const edits = [
      draftSnapshot(draft({ name: 'Renamed' }), { customizedPrompts: notCustomized, selectedDatasetId: '' }),
      draftSnapshot(draft({ videoIds: 'a\nb\nc' }), { customizedPrompts: notCustomized, selectedDatasetId: '' }),
      draftSnapshot(draft({ questions: [{ id: 'q1', text: 'Q2?', type: 'text' }] }), { customizedPrompts: notCustomized, selectedDatasetId: '' }),
      draftSnapshot(draft({ feedbackTypes: ['rating', 'implicit'] }), { customizedPrompts: notCustomized, selectedDatasetId: '' }),
      draftSnapshot(draft({ syntheticChoicePrompt: 'my own prompt' }), { customizedPrompts: { ...notCustomized, choice: true }, selectedDatasetId: '' }),
      draftSnapshot(draft(), { customizedPrompts: notCustomized, selectedDatasetId: 'shared-1' }),
    ]
    for (const edited of edits) expect(hasUnsavedChanges(base, edited)).toBe(true)
    // Reverting an edit is not a change.
    expect(hasUnsavedChanges(base, draftSnapshot(draft({ name: 'Study' }), { customizedPrompts: notCustomized, selectedDatasetId: '' }))).toBe(false)
  })

  it('has nothing to lose before a baseline exists', () => {
    expect(hasUnsavedChanges(null, draftSnapshot(draft(), { customizedPrompts: notCustomized, selectedDatasetId: '' }))).toBe(false)
  })

  it('compares JSON-like values structurally', () => {
    expect(sameValue({ a: [1, { b: 'x' }] }, { a: [1, { b: 'x' }] })).toBe(true)
    expect(sameValue({ a: [1, { b: 'x' }] }, { a: [1, { b: 'y' }] })).toBe(false)
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    expect(sameValue([1, 2], [2, 1])).toBe(false)
    expect(sameValue('text', 'text')).toBe(true)
    expect(sameValue(null, {})).toBe(false)
  })
})

describe('customizedPromptsOf', () => {
  it('keeps a loaded prompt that differs from the generated default of the loaded configuration', () => {
    const generated = { system: 'generated system', choice: 'generated choice', feedback: 'generated feedback', questionnaire: 'generated questionnaire' }
    expect(customizedPromptsOf(draft({ syntheticChoicePrompt: '  generated choice \n', syntheticDecisionPrompt: 'Mine', syntheticQuestionnairePrompt: '' }), generated))
      .toEqual({ system: false, choice: false, feedback: true, questionnaire: false })
  })
})
