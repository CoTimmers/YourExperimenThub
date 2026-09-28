import { experimentTableRows, type ExperimentDatabase, type ExperimentTableName } from './experiments.ts'

/** Every table of an experiment database, in display order. */
export const DATABASE_TABLES: ReadonlyArray<{ id: ExperimentTableName; label: string }> = [
  { id: 'videos', label: 'Videos' },
  { id: 'users', label: 'Users' },
  { id: 'interactions', label: 'Interactions' },
  { id: 'algorithms', label: 'Algorithms' },
  { id: 'feedbackQuestions', label: 'Feedback questions' },
  { id: 'questionnaireResponses', label: 'Questionnaire responses' },
  { id: 'syntheticLlmCalls', label: 'Synthetic LLM calls' },
  { id: 'rankingEvents', label: 'Ranking events' },
]

/** Column order used by the table viewer and by CSV exports (also the header of an empty export). */
export const DATABASE_TABLE_COLUMNS: Record<ExperimentTableName, string[]> = {
  videos: [
    'experimentId',
    'videoId',
    'source',
    'sourceId',
    'title',
    'providerUrl',
    'url',
    'thumbnailUrl',
    'description',
    'channelTitle',
    'publishedAt',
    'durationSeconds',
    'viewCount',
    'likeCount',
    'commentCount',
    'tags',
    'enrichmentStatus',
    'enrichedAt',
    'enrichmentError',
    'datasetName',
    'position',
    'playable',
  ],
  users: ['experimentId', 'userId', 'source', 'profile', 'contactAgain', 'algorithmId', 'assignmentSource', 'joinedAt'],
  interactions: [
    'experimentId',
    'interactionId',
    'userId',
    'videoId',
    'eventType',
    'rating',
    'liked',
    'watchTimeMs',
    'algorithmId',
    'rank',
    'recommendationSetId',
    'recommendedVideoIds',
    'recommendationLatencyMs',
    'textFeedback',
    'createdAt',
    'source',
    'metadata',
  ],
  algorithms: ['experimentId', 'algorithmId', 'label', 'source', 'shared', 'trainBeforeStart', 'warmupInteractions'],
  feedbackQuestions: ['experimentId', 'questionId', 'text', 'type', 'position'],
  questionnaireResponses: [
    'experimentId',
    'participantId',
    'questionId',
    'questionText',
    'questionType',
    'answerText',
    'answerValue',
    'submissionId',
    'submittedAt',
  ],
  syntheticLlmCalls: [
    'experimentId',
    'callId',
    'participantId',
    'personaId',
    'personaName',
    'personaRun',
    'callType',
    'phase',
    'sequence',
    'attempt',
    'videoId',
    'recommendationSetId',
    'model',
    'systemPrompt',
    'userPrompt',
    'rawAnswer',
    'parsedAnswer',
    'status',
    'resultStatus',
    'error',
    'latencyMs',
    'createdAt',
  ],
  rankingEvents: [
    'id',
    'experimentId',
    'participantId',
    'algorithmId',
    'outcome',
    'reason',
    'warnings',
    'candidateCount',
    'returnedCount',
    'latencyMs',
    'source',
    'createdAt',
  ],
}

export function databaseTableCounts(database: ExperimentDatabase | null): Record<ExperimentTableName, number> {
  const counts = {} as Record<ExperimentTableName, number>
  for (const table of DATABASE_TABLES) counts[table.id] = database ? experimentTableRows(database, table.id).length : 0
  return counts
}

/** Brings a table section back into view after a page change (the table may be far below its pagination). */
export function scrollDatabaseTableIntoView(target: HTMLElement | null): void {
  window.requestAnimationFrame(() => target?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}
