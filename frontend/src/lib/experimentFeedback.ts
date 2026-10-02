import { useEffect } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type {
  ExperimentDraft,
  FeedbackType,
  ParticipantInteractionSyncState,
  RecordExperimentInteractionInput,
} from './experiments.ts'
import type { ParticipantLanguage } from './experimentContract.ts'
import { joinList, type ParticipantStrings } from './i18n/participant.ts'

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
  /**
   * `saving` blocks moving on (the first delivery attempt is running); `queued`
   * (kept on this device, delivered later) and `failed` (refused for good, a
   * discreet notice) do not: the participant is never stuck on a video.
   */
  syncState?: ParticipantInteractionSyncState | 'saving'
}

export function feedbackForVideo(
  feedback: Record<string, ExperimentFeedbackStatus>,
  videoId: string,
): ExperimentFeedbackStatus {
  return feedback[videoId] ?? {}
}

export function patchFeedbackForVideo(
  setFeedback: Dispatch<SetStateAction<Record<string, ExperimentFeedbackStatus>>>,
  videoId: string,
  patch: Partial<ExperimentFeedbackStatus>,
): void {
  setFeedback((current) => ({
    ...current,
    [videoId]: {
      ...(current[videoId] ?? {}),
      ...patch,
    },
  }))
}

export type RecordFeedbackEvent = (
  input: Omit<RecordExperimentInteractionInput, 'userId'>,
) => Promise<{ syncState: ParticipantInteractionSyncState }>

export function uniqueFeedbackTypes(types: FeedbackType[]): FeedbackType[] {
  return Array.from(new Set(types))
}

/**
 * The steps a participant must complete on a video before moving on — the
 * server's completion rule (`STUDY_COMPLETION`, API-CONTRACT.md "Completion"):
 * every configured feedback type, or the watch requirement (`implicit`) alone
 * when the study configures none. A warm-up video always adds the watch
 * requirement (of `warmupMinWatchSeconds`).
 */
export function requiredFeedbackTypes(
  experiment: Pick<ExperimentDraft, 'feedbackTypes'>,
  options: { warmup?: boolean } = {},
): FeedbackType[] {
  const configured = uniqueFeedbackTypes(experiment.feedbackTypes)
  if (options.warmup) return configured.includes('implicit') ? configured : [...configured, 'implicit']
  return configured.length > 0 ? configured : ['implicit']
}

function requiredTypes(experiment: Pick<ExperimentDraft, 'feedbackTypes'>): FeedbackType[] {
  return requiredFeedbackTypes(experiment)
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
  if (status?.syncState === 'saving') return false
  return requiredTypes(experiment).every((type) => isFeedbackTypeComplete(type, status))
}

/** "Please give a rating and save your comment before continuing." in the study language. */
export function experimentFeedbackRequirementMessage(
  experiment: Pick<ExperimentDraft, 'feedbackTypes'>,
  status: ExperimentFeedbackStatus | undefined,
  strings: ParticipantStrings,
  language: ParticipantLanguage,
): string {
  const requirement = strings.feedback.requirement
  const instructions = requiredTypes(experiment)
    .filter((type) => !isFeedbackTypeComplete(type, status))
    .map((type) => {
      if (type === 'rating') return requirement.rating
      if (type === 'text') return status?.textDraft?.trim() ? requirement.textSave : requirement.textEnter
      if (type === 'likeDislike') return requirement.likeDislike
      if (type === 'clicks') return requirement.clicks
      if (type === 'implicit') return requirement.implicit
      return requirement.generic
    })
  return strings.feedback.requirementSentence(joinList(language, instructions.length > 0 ? instructions : [requirement.generic]))
}

/** Pure: does following this anchor leave the current document location? */
export function anchorLeavesPage(anchor: HTMLAnchorElement, current: Location = window.location): boolean {
  const href = anchor.getAttribute('href')
  if (!href || href.startsWith('#')) return false
  if (anchor.hasAttribute('download')) return false
  if (anchor.target && anchor.target !== '_self') return false
  let destination: URL
  try {
    destination = new URL(href, current.href)
  } catch {
    return false
  }
  if (destination.protocol !== 'http:' && destination.protocol !== 'https:') return false
  return destination.origin !== current.origin
    || destination.pathname !== current.pathname
    || destination.search !== current.search
}

/**
 * While feedback for the current video is incomplete, intercepts link clicks
 * that would actually leave this page (in-page anchors, downloads and new-tab
 * links pass through) and asks the caller to show `message` inline instead of
 * a blocking alert. Also arms the browser's beforeunload prompt.
 */
export function useFeedbackNavigationGuard(
  active: boolean,
  message: string,
  onBlocked?: (message: string) => void,
): void {
  useEffect(() => {
    if (!active) return
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      if (!(event.target instanceof Element)) return
      const anchor = event.target.closest('a')
      if (!anchor || !anchorLeavesPage(anchor)) return
      event.preventDefault()
      event.stopPropagation()
      onBlocked?.(message)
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
  }, [active, message, onBlocked])
}
