import { useEffect } from 'react'
import type {
  ExperimentDraft,
  FeedbackType,
  ParticipantInteractionSyncState,
  RecordExperimentInteractionInput,
} from './experiments.ts'

export type ExperimentLikeFeedback = 'like' | 'dislike'

export interface ExperimentFeedbackStatus {
  likeDislike?: ExperimentLikeFeedback
  rating?: number
  textDraft?: string
  textSubmitted?: string
  implicit?: boolean
  clicks?: boolean
  unavailable?: boolean
  unavailableReason?: string
  syncState?: ParticipantInteractionSyncState | 'saving'
  syncMessage?: string
}

export type RecordFeedbackEvent = (
  input: Omit<RecordExperimentInteractionInput, 'userId'>,
) => Promise<{ syncState: ParticipantInteractionSyncState; message?: string }>

export function uniqueFeedbackTypes(types: FeedbackType[]): FeedbackType[] {
  return Array.from(new Set(types))
}

function requiredTypes(experiment: Pick<ExperimentDraft, 'feedbackTypes'>): FeedbackType[] {
  return uniqueFeedbackTypes(experiment.feedbackTypes)
}

function isFeedbackTypeComplete(type: FeedbackType, status: ExperimentFeedbackStatus | undefined): boolean {
  if (type === 'likeDislike') return status?.likeDislike === 'like' || status?.likeDislike === 'dislike'
  if (type === 'rating') return typeof status?.rating === 'number' && status.rating >= 1
  if (type === 'text') return Boolean(status?.textSubmitted?.trim())
  if (type === 'implicit') return status?.implicit === true
  if (type === 'clicks') return status?.clicks === true
  return true
}

export function isExperimentFeedbackComplete(
  experiment: Pick<ExperimentDraft, 'feedbackTypes'>,
  status: ExperimentFeedbackStatus | undefined,
): boolean {
  if (status?.unavailable) return true
  if (status?.syncState === 'saving' || status?.syncState === 'failed') return false
  const required = requiredTypes(experiment)
  if (required.length === 0) return true
  return required.every((type) => isFeedbackTypeComplete(type, status))
}

function joinInstructions(instructions: string[]): string {
  if (instructions.length <= 1) return instructions[0] ?? 'complete the required feedback'
  if (instructions.length === 2) return `${instructions[0]} and ${instructions[1]}`
  return `${instructions.slice(0, -1).join(', ')}, and ${instructions.at(-1)}`
}

export function experimentFeedbackRequirementMessage(
  experiment: Pick<ExperimentDraft, 'feedbackTypes'>,
  status: ExperimentFeedbackStatus | undefined,
): string {
  const instructions = requiredTypes(experiment)
    .filter((type) => !isFeedbackTypeComplete(type, status))
    .map((type) => {
      if (type === 'rating') return 'provide a rating'
      if (type === 'text') return status?.textDraft?.trim() ? 'save your text feedback' : 'enter and save your text feedback'
      if (type === 'likeDislike') return 'choose Relevant or Not relevant'
      if (type === 'clicks') return 'make the required click choice'
      if (type === 'implicit') return 'watch the video briefly'
      return 'complete the required feedback'
    })

  return `Please ${joinInstructions(instructions)} before continuing.`
}

export function useFeedbackNavigationGuard(active: boolean, message: string): void {
  useEffect(() => {
    if (!active) return
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return
      const anchor = event.target.closest('a')
      if (!anchor) return
      event.preventDefault()
      event.stopPropagation()
      window.alert(message)
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    document.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [active, message])
}
