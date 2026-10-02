import { describe, expect, it } from 'vitest'
import type { ExperimentDraft } from './experiments'
import { stableVideoOrder, trainingVideoIds } from './studyVideoSelection'

type TrainingDraft = Pick<ExperimentDraft, 'id' | 'datasetMode' | 'trainingVideoSelection' | 'trainingVideoIds' | 'interactionDepth'>

function training(overrides: Partial<TrainingDraft> = {}): TrainingDraft {
  return { id: 'exp-1', datasetMode: 'existing', trainingVideoSelection: 'random', trainingVideoIds: '', interactionDepth: 2, ...overrides }
}

describe('training study videos (only playable study members)', () => {
  const members = ['vid-1', 'vid-2', 'vid-3', 'vid-4']

  it('samples interactionDepth videos from the playable members only, stable per participant', () => {
    const sample = trainingVideoIds(training(), members, 'p-1')
    expect(sample).toHaveLength(2)
    expect(sample.every((id) => members.includes(id))).toBe(true)
    expect(trainingVideoIds(training(), members, 'p-1')).toEqual(sample)
    expect(stableVideoOrder(members, 'exp-1:p-2')).not.toEqual(stableVideoOrder(members, 'exp-1:p-1'))
  })

  it('never samples from the platform when the study has no playable video (the server would refuse them)', () => {
    expect(trainingVideoIds(training(), [], 'p-1')).toEqual([])
  })

  it('keeps only the predefined videos that are playable members', () => {
    const predefined = training({ trainingVideoSelection: 'predefined', trainingVideoIds: 'vid-3\nnot-a-member\nvid-1\nvid-3' })
    expect(trainingVideoIds(predefined, members, 'p-1')).toEqual(['vid-3', 'vid-1'])
  })
})
