import EmptyState from '../../components/EmptyState.tsx'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'

/**
 * Participants whose ranking failed (after its automatic retries) get this
 * instead of an unrecorded client-side order: the arm's slate must come from
 * the server, so the only way forward is to try again (also automatic once
 * the browser is back online).
 */
export default function RankingRetry({ onRetry }: { onRetry: () => void }) {
  const t = useParticipantStrings()
  return (
    <EmptyState
      title={t.ranking.failedTitle}
      message={t.ranking.failedMessage}
      action={<button type="button" className="btn btn-primary" onClick={onRetry}>{t.common.tryAgain}</button>}
    />
  )
}
