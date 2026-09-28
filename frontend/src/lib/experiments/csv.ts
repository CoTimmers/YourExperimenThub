import type { ExperimentDraft, ExperimentInteractionRow } from './types.ts'

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const next = text[i + 1]
    if (ch === '"' && quoted && next === '"') {
      field += '"'
      i += 1
    } else if (ch === '"') {
      quoted = !quoted
    } else if (ch === ',' && !quoted) {
      row.push(field.trim())
      field = ''
    } else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && next === '\n') i += 1
      row.push(field.trim())
      if (row.some((cell) => cell.length > 0)) rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }

  row.push(field.trim())
  if (row.some((cell) => cell.length > 0)) rows.push(row)
  return rows
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
}

export const INTERACTION_IMPORT_TEMPLATE = [
  'interaction_id,user_id,video_id,event_type,rating,liked,watch_time_ms,clicked,feedback_value,text_feedback,algorithm_id,rank,recommendation_set_id,recommended_video_ids,recommendation_latency_ms,created_at,metadata',
  '',
].join('\n')

export interface InteractionImportValidation {
  valid: boolean
  rowCount: number
  userCount: number
  videoCount: number
  errors: string[]
}

export function validateInteractionImport(text: string): InteractionImportValidation {
  const rows = parseCsv(text)
  if (rows.length === 0) {
    return { valid: false, rowCount: 0, userCount: 0, videoCount: 0, errors: ['The feedback CSV is empty.'] }
  }

  const headers = rows[0] ?? []
  const normalizedHeaders = headers.map(normalizeHeader)
  const requiredColumns = [
    { label: 'user_id', normalized: 'userid' },
    { label: 'video_id', normalized: 'videoid' },
    { label: 'event_type', normalized: 'eventtype' },
  ]
  const missingColumns = requiredColumns
    .filter((column) => !normalizedHeaders.includes(column.normalized))
    .map((column) => column.label)
  if (missingColumns.length > 0) {
    return {
      valid: false,
      rowCount: 0,
      userCount: 0,
      videoCount: 0,
      errors: [`Missing required column${missingColumns.length === 1 ? '' : 's'}: ${missingColumns.join(', ')}.`],
    }
  }

  const duplicateHeaders = normalizedHeaders.filter(
    (header, index) => header && normalizedHeaders.indexOf(header) !== index,
  )
  if (duplicateHeaders.length > 0) {
    return {
      valid: false,
      rowCount: 0,
      userCount: 0,
      videoCount: 0,
      errors: [`Duplicate CSV column${duplicateHeaders.length === 1 ? '' : 's'}: ${Array.from(new Set(duplicateHeaders)).join(', ')}.`],
    }
  }

  const userIndex = normalizedHeaders.indexOf('userid')
  const videoIndex = normalizedHeaders.indexOf('videoid')
  const eventIndex = normalizedHeaders.indexOf('eventtype')
  const interactionIdIndex = normalizedHeaders.indexOf('interactionid')
  const errors: string[] = []
  const interactionIds = new Set<string>()
  const userIds = new Set<string>()
  const videoIds = new Set<string>()
  let rowCount = 0

  rows.slice(1).forEach((row, index) => {
    const rowNumber = index + 2
    const hasValue = row.some((cell) => cell.trim())
    if (!hasValue) return

    const missingValues = [
      !row[userIndex]?.trim() ? 'user_id' : '',
      !row[videoIndex]?.trim() ? 'video_id' : '',
      !row[eventIndex]?.trim() ? 'event_type' : '',
    ].filter(Boolean)
    if (missingValues.length > 0) {
      errors.push(`Row ${rowNumber} is missing ${missingValues.join(', ')}.`)
      return
    }

    if (row.length > headers.length && row.slice(headers.length).some((cell) => cell.trim())) {
      errors.push(`Row ${rowNumber} has more values than the header.`)
      return
    }

    const interactionId = interactionIdIndex >= 0 ? row[interactionIdIndex]?.trim() ?? '' : ''
    if (interactionId && interactionIds.has(interactionId)) {
      errors.push(`Row ${rowNumber} repeats interaction_id "${interactionId}".`)
      return
    }
    if (interactionId) interactionIds.add(interactionId)
    userIds.add(row[userIndex]!.trim())
    videoIds.add(row[videoIndex]!.trim())
    rowCount += 1
  })

  if (rowCount === 0 && errors.length === 0) errors.push('The feedback CSV does not contain any interaction rows.')
  return {
    valid: errors.length === 0,
    rowCount,
    userCount: userIds.size,
    videoCount: videoIds.size,
    errors,
  }
}

export function findColumn(headers: string[], names: string[], fallback: number): number {
  const normalizedNames = new Set(names.map(normalizeHeader))
  const found = headers.findIndex((header) => normalizedNames.has(normalizeHeader(header)))
  return found >= 0 ? found : fallback
}

export function hasAnyHeader(row: string[], names: string[]): boolean {
  const normalizedNames = new Set(names.map(normalizeHeader))
  return row.some((cell) => normalizedNames.has(normalizeHeader(cell)))
}

function csvCell(value: string | number | boolean | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function recordsToCsv<T extends Record<string, unknown>>(rows: T[], fallbackColumns: Array<keyof T & string>): string {
  const columns = rows.length > 0 ? (Object.keys(rows[0]!) as Array<keyof T & string>) : fallbackColumns
  return [
    columns.join(','),
    ...rows.map((row) => columns.map((column) => csvCell(row[column] as string | number | boolean | null | undefined)).join(',')),
  ].join('\n')
}

export function countNonEmptyLines(value: string): number {
  return value.split('\n').map((line) => line.trim()).filter(Boolean).length
}

export function csvToVideoLines(text: string): string[] {
  const rows = parseCsv(text)
  if (rows.length === 0) return []

  const idColumns = ['video_id', 'videoid', 'youtube_id', 'youtubeid', 'url', 'video_url', 'videourl', 'id']
  const titleColumns = ['title', 'video_title', 'videotitle', 'name']
  const firstRowHeaders = rows[0] ?? []
  const hasHeader = hasAnyHeader(firstRowHeaders, idColumns)
  const headers = hasHeader ? firstRowHeaders : []
  const dataRows = hasHeader ? rows.slice(1) : rows
  const idIndex = hasHeader ? findColumn(headers, idColumns, 0) : 0
  const titleIndex = hasHeader ? findColumn(headers, titleColumns, 1) : 1

  return dataRows
    .map((row) => {
      const id = row[idIndex]?.trim()
      if (!id) return null
      const title = row[titleIndex]?.trim()
      return title ? `${id} | ${title}` : id
    })
    .filter((line): line is string => line !== null)
}

function parseImportedMetadata(value: string): Record<string, unknown> {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    /* Preserve non-JSON metadata below. */
  }
  return { importedMetadata: value }
}

export function parseInteractionRows(interactions: string, experiment: ExperimentDraft): ExperimentInteractionRow[] {
  const rows = parseCsv(interactions)
  if (rows.length === 0) return []

  const userColumns = [
    'user_id',
    'userid',
    'user',
    'participant_id',
    'participantid',
    'participant',
    'prolific_id',
    'prolificid',
    'subject_id',
    'subjectid',
    'subject',
  ]
  const videoColumns = [
    'video_id',
    'videoid',
    'video',
    'youtube_id',
    'youtubeid',
    'item_id',
    'itemid',
    'item',
    'content_id',
    'contentid',
    'content',
  ]
  const ratingColumns = ['rating', 'rating_value', 'ratingvalue', 'score']
  const eventColumns = ['event_type', 'eventtype', 'feedback_type', 'feedbacktype', 'interaction_type', 'interactiontype', 'action', 'type', 'event']
  const genericValueColumns = ['feedback_value', 'feedbackvalue', 'interaction_value', 'interactionvalue', 'value', 'response', 'answer']
  const watchColumns = ['watch_time_ms', 'watchtimems', 'watch_time', 'watchtime', 'duration_ms', 'durationms']
  const watchSecondsColumns = ['watch_time_seconds', 'watchtimeseconds', 'watch_seconds', 'watchseconds', 'duration_seconds', 'durationseconds', 'dwell_time_seconds', 'dwelltimeseconds']
  const likedColumns = ['liked', 'like', 'reaction']
  const clickColumns = ['clicked', 'click', 'selected', 'selection']
  const algorithmColumns = ['algorithm_id', 'algorithmid', 'algorithm', 'ranker']
  const rankColumns = ['rank', 'position']
  const recommendationSetColumns = ['recommendation_set_id', 'recommendationsetid', 'recommendation_set', 'recs_set_id']
  const recommendedIdColumns = ['recommended_video_ids', 'recommendedvideoids', 'recommended_ids', 'recommendations', 'recommended_videos']
  const latencyColumns = ['recommendation_latency_ms', 'recommendationlatencyms', 'latency_ms', 'latency']
  const textColumns = ['text_feedback', 'textfeedback', 'feedback_text', 'feedback', 'comment']
  const metadataColumns = ['metadata', 'context', 'extra']
  const timeColumns = ['created_at', 'createdat', 'timestamp', 'time']
  const interactionIdColumns = ['interaction_id', 'interactionid', 'event_id', 'eventid']
  const firstRow = rows[0] ?? []
  const knownColumns = [
    ...userColumns,
    ...videoColumns,
    ...ratingColumns,
    ...eventColumns,
    ...genericValueColumns,
    ...watchColumns,
    ...watchSecondsColumns,
    ...likedColumns,
    ...clickColumns,
    ...algorithmColumns,
    ...rankColumns,
    ...recommendationSetColumns,
    ...recommendedIdColumns,
    ...latencyColumns,
    ...textColumns,
    ...metadataColumns,
    ...timeColumns,
    ...interactionIdColumns,
  ]
  const hasHeader = hasAnyHeader(firstRow, knownColumns)
  const headers = hasHeader ? firstRow : []
  const dataRows = hasHeader ? rows.slice(1) : rows

  const userIndex = hasHeader ? findColumn(headers, userColumns, 0) : 0
  const videoIndex = hasHeader ? findColumn(headers, videoColumns, 1) : 1
  const ratingIndex = hasHeader ? findColumn(headers, ratingColumns, -1) : 2
  const eventIndex = hasHeader ? findColumn(headers, eventColumns, -1) : -1
  const genericValueIndex = hasHeader ? findColumn(headers, genericValueColumns, -1) : -1
  const watchIndex = hasHeader ? findColumn(headers, watchColumns, -1) : -1
  const watchSecondsIndex = hasHeader ? findColumn(headers, watchSecondsColumns, -1) : -1
  const likedIndex = hasHeader ? findColumn(headers, likedColumns, -1) : -1
  const clickIndex = hasHeader ? findColumn(headers, clickColumns, -1) : -1
  const algorithmIndex = hasHeader ? findColumn(headers, algorithmColumns, -1) : -1
  const rankIndex = hasHeader ? findColumn(headers, rankColumns, -1) : -1
  const recommendationSetIndex = hasHeader ? findColumn(headers, recommendationSetColumns, -1) : -1
  const recommendedIdIndex = hasHeader ? findColumn(headers, recommendedIdColumns, -1) : -1
  const latencyIndex = hasHeader ? findColumn(headers, latencyColumns, -1) : -1
  const textIndex = hasHeader ? findColumn(headers, textColumns, -1) : -1
  const metadataIndex = hasHeader ? findColumn(headers, metadataColumns, -1) : -1
  const timeIndex = hasHeader ? findColumn(headers, timeColumns, -1) : -1
  const interactionIdIndex = hasHeader ? findColumn(headers, interactionIdColumns, -1) : -1
  const mappedIndexes = new Set([
    userIndex,
    videoIndex,
    ratingIndex,
    eventIndex,
    genericValueIndex,
    watchIndex,
    watchSecondsIndex,
    likedIndex,
    clickIndex,
    algorithmIndex,
    rankIndex,
    recommendationSetIndex,
    recommendedIdIndex,
    latencyIndex,
    textIndex,
    metadataIndex,
    timeIndex,
    interactionIdIndex,
  ].filter((index) => index >= 0))

  return dataRows
    .map((row, index): ExperimentInteractionRow | null => {
      const userId = row[userIndex]?.trim() ?? ''
      const videoId = row[videoIndex]?.trim() ?? ''
      if (!userId || !videoId) return null
      const explicitEventType = eventIndex >= 0 ? row[eventIndex]?.trim() ?? '' : ''
      const genericValue = genericValueIndex >= 0 ? row[genericValueIndex]?.trim() ?? '' : ''
      const directRating = ratingIndex >= 0 ? row[ratingIndex]?.trim() ?? '' : ''
      const directLiked = likedIndex >= 0 ? row[likedIndex]?.trim() ?? '' : ''
      const directWatchTime = watchIndex >= 0 ? row[watchIndex]?.trim() ?? '' : ''
      const watchSeconds = watchSecondsIndex >= 0 ? Number(row[watchSecondsIndex]?.trim()) : Number.NaN
      const directText = textIndex >= 0 ? row[textIndex]?.trim() ?? '' : ''
      const clicked = clickIndex >= 0 ? row[clickIndex]?.trim() ?? '' : ''
      const normalizedEventType = normalizeHeader(explicitEventType)
      const eventType = explicitEventType || (
        directRating ? 'rating'
          : directLiked ? 'like_dislike'
            : directWatchTime || Number.isFinite(watchSeconds) ? 'watch_time'
              : directText ? 'text_feedback'
                : clicked ? 'click'
                  : 'feedback'
      )
      const extraMetadata = hasHeader
        ? Object.fromEntries(headers
            .map((header, columnIndex) => [header.trim(), row[columnIndex]?.trim() ?? '', columnIndex] as const)
            .filter(([header, value, columnIndex]) => header && value && !mappedIndexes.has(columnIndex))
            .map(([header, value]) => [header, value]))
        : {}
      const importedMetadata = metadataIndex >= 0 ? row[metadataIndex]?.trim() ?? '' : ''
      const metadata = {
        ...parseImportedMetadata(importedMetadata),
        ...extraMetadata,
        ...(genericValue ? { feedbackValue: genericValue } : {}),
        ...(clicked ? { clicked } : {}),
      }
      return {
        experimentId: experiment.id,
        interactionId: interactionIdIndex >= 0 ? row[interactionIdIndex]?.trim() || `imported-${index + 1}` : `imported-${index + 1}`,
        userId,
        videoId,
        eventType,
        rating: directRating || (normalizedEventType === 'rating' ? genericValue : ''),
        liked: directLiked || (
          normalizedEventType === 'like' || normalizedEventType === 'dislike'
            ? genericValue || explicitEventType
            : normalizedEventType === 'likedislike'
              ? genericValue
              : ''
        ),
        watchTimeMs: directWatchTime || (Number.isFinite(watchSeconds) ? String(Math.max(0, Math.round(watchSeconds * 1000))) : normalizedEventType === 'watchtime' ? genericValue : ''),
        algorithmId: algorithmIndex >= 0 ? row[algorithmIndex]?.trim() ?? '' : '',
        rank: rankIndex >= 0 ? row[rankIndex]?.trim() ?? '' : '',
        recommendationSetId: recommendationSetIndex >= 0 ? row[recommendationSetIndex]?.trim() ?? '' : '',
        recommendedVideoIds: normalizeRecommendedVideoIds(recommendedIdIndex >= 0 ? row[recommendedIdIndex]?.trim() ?? '' : ''),
        recommendationLatencyMs: latencyIndex >= 0 ? row[latencyIndex]?.trim() ?? '' : '',
        textFeedback: directText || (normalizedEventType === 'text' || normalizedEventType === 'textfeedback' ? genericValue : ''),
        createdAt: timeIndex >= 0 ? row[timeIndex]?.trim() ?? '' : '',
        source: 'imported',
        metadata: Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : '',
      } satisfies ExperimentInteractionRow
    })
    .filter((row): row is ExperimentInteractionRow => row !== null)
}

export function normalizeRecommendedVideoId(videoId: string): string {
  return videoId.trim().replace(/^youtube:/i, '')
}

export function normalizeRecommendedVideoIds(videoIds: string): string {
  return videoIds.split('|').map(normalizeRecommendedVideoId).filter(Boolean).join('|')
}
