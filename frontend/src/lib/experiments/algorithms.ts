import {
  ALGORITHM_ASSIGNMENT_SOURCES,
  type AlgorithmAssignmentMode,
  type AlgorithmAssignmentSource,
} from '../experimentContract.ts'
import { findColumn, hasAnyHeader, parseCsv } from './csv.ts'
import type { ExperimentDraft, ExperimentUserRow } from './types.ts'

const ASSIGNMENT_SOURCES = new Set<string>(ALGORITHM_ASSIGNMENT_SOURCES)

export function isAssignmentSource(value: unknown): value is AlgorithmAssignmentSource {
  return typeof value === 'string' && ASSIGNMENT_SOURCES.has(value)
}

export function publishedAlgorithmArmId(publicationId: string): string {
  return `published:${publicationId}`
}

export function experimentAlgorithmIds(
  experiment: Pick<ExperimentDraft, 'algorithms' | 'publishedAlgorithms' | 'customAlgorithmName'>,
): string[] {
  const publishedIds = (experiment.publishedAlgorithms ?? []).map((algorithm) => publishedAlgorithmArmId(algorithm.id))
  const ids = [...experiment.algorithms, ...publishedIds, experiment.customAlgorithmName.trim()].map((id) => id.trim()).filter(Boolean)
  const unique = new Map<string, string>()
  for (const id of ids) unique.set(id.toLowerCase(), id)
  return Array.from(unique.values()).length > 0 ? Array.from(unique.values()) : ['popularity']
}

export function effectiveAlgorithmAssignmentMode(
  experiment: Pick<ExperimentDraft, 'algorithmAssignmentMode'>,
): AlgorithmAssignmentMode {
  return experiment.algorithmAssignmentMode === 'manual' ? 'manual' : 'roundRobin'
}

function canonicalAlgorithmId(value: string | undefined, algorithmIds: string[]): string {
  const clean = value?.trim() ?? ''
  if (!clean) return ''
  return algorithmIds.find((algorithmId) => algorithmId.toLowerCase() === clean.toLowerCase()) ?? clean
}

export function knownAlgorithmId(value: string | undefined, algorithmIds: string[]): string {
  const canonical = canonicalAlgorithmId(value, algorithmIds)
  return algorithmIds.some((algorithmId) => algorithmId.toLowerCase() === canonical.toLowerCase()) ? canonical : ''
}

export function parseUserRows(userIds: string, experiment: ExperimentDraft): ExperimentUserRow[] {
  const rows = parseCsv(userIds)
  if (rows.length === 0) return []

  const algorithmIds = experimentAlgorithmIds(experiment)
  const manualAssignments = effectiveAlgorithmAssignmentMode(experiment) === 'manual'
  const idColumns = ['user_id', 'userid', 'participant_id', 'participantid', 'prolific_id', 'prolificid', 'id']
  const algorithmColumns = ['algorithm_id', 'algorithmid', 'algorithm', 'recommender_id', 'recommenderid', 'recommender']
  const profileColumns = ['profile', 'description', 'metadata', 'group', 'condition']
  const firstRow = rows[0] ?? []
  const hasHeader = hasAnyHeader(firstRow, idColumns)
  const headers = hasHeader ? firstRow : []
  const dataRows = hasHeader ? rows.slice(1) : rows
  const idIndex = hasHeader ? findColumn(headers, idColumns, 0) : 0
  const algorithmIndex = hasHeader ? findColumn(headers, algorithmColumns, -1) : -1
  const profileIndex = hasHeader ? findColumn(headers, profileColumns, -1) : -1

  return dataRows
    .map((row): ExperimentUserRow | null => {
      const userId = row[idIndex]?.trim()
      if (!userId) return null
      const noHeaderAlgorithm = !hasHeader && knownAlgorithmId(row[1], algorithmIds)
      const parsedAlgorithmId = manualAssignments
        ? knownAlgorithmId(row[algorithmIndex >= 0 ? algorithmIndex : noHeaderAlgorithm ? 1 : -1], algorithmIds)
        : ''
      const fallbackProfileIndex = hasHeader ? -1 : noHeaderAlgorithm ? 2 : 1
      const parsedProfile = row[profileIndex >= 0 ? profileIndex : fallbackProfileIndex]?.trim() ?? ''
      return {
        experimentId: experiment.id,
        userId,
        source: 'imported',
        profile: parsedProfile,
        contactAgain: false,
        algorithmId: parsedAlgorithmId,
        assignmentSource: parsedAlgorithmId ? 'manual' : 'unassigned',
        joinedAt: '',
      } satisfies ExperimentUserRow
    })
    .filter((row): row is ExperimentUserRow => row !== null)
}

export interface ManualAssignmentValidation {
  valid: boolean
  rowCount: number
  errors: string[]
}

export function validateManualAlgorithmAssignments(
  userIds: string,
  algorithmIds: string[],
): ManualAssignmentValidation {
  const rows = parseCsv(userIds)
  if (rows.length === 0) return { valid: false, rowCount: 0, errors: ['Add at least one participant assignment.'] }
  const idColumns = ['user_id', 'userid', 'participant_id', 'participantid', 'prolific_id', 'prolificid', 'id']
  const algorithmColumns = ['algorithm_id', 'algorithmid', 'algorithm', 'recommender_id', 'recommenderid', 'recommender']
  const firstRow = rows[0] ?? []
  const hasHeader = hasAnyHeader(firstRow, idColumns)
  const headers = hasHeader ? firstRow : []
  const dataRows = hasHeader ? rows.slice(1) : rows
  const idIndex = hasHeader ? findColumn(headers, idColumns, -1) : 0
  const algorithmIndex = hasHeader ? findColumn(headers, algorithmColumns, -1) : 1
  const errors: string[] = []
  if (idIndex < 0) errors.push('Add a participant_id column.')
  if (algorithmIndex < 0) errors.push('Add an algorithm_id column.')
  const seen = new Set<string>()
  dataRows.forEach((row, index) => {
    const line = index + (hasHeader ? 2 : 1)
    const participantId = idIndex >= 0 ? row[idIndex]?.trim() ?? '' : ''
    const algorithmId = algorithmIndex >= 0 ? row[algorithmIndex]?.trim() ?? '' : ''
    if (!participantId) errors.push(`Row ${line} is missing participant_id.`)
    else if (seen.has(participantId.toLowerCase())) errors.push(`Row ${line} duplicates participant ${participantId}.`)
    else seen.add(participantId.toLowerCase())
    if (!algorithmId) errors.push(`Row ${line} is missing algorithm_id.`)
    else if (!knownAlgorithmId(algorithmId, algorithmIds)) errors.push(`Row ${line} uses unknown algorithm_id “${algorithmId}”.`)
  })
  return { valid: errors.length === 0 && dataRows.length > 0, rowCount: dataRows.length, errors }
}
