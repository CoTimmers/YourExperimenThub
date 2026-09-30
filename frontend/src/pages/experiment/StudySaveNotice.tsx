import { useEffect, useState } from 'react'
import { useParticipantStrings } from '../../lib/i18n/participant.ts'
import { useOutboxStatus } from '../../lib/useOutboxStatus.ts'

/** Pending items shown as "Saving…" only after this long (a normal save is not worth a notice). */
const PENDING_NOTICE_DELAY_MS = 3_000

/**
 * A discreet, non-blocking line about the participant's data: offline (kept
 * on this device), still saving after a few seconds, or — only when the
 * server refused something for good — that some answers could not be saved.
 * Never an error detail.
 */
export default function StudySaveNotice({ experimentId }: { experimentId: string | null }) {
  const t = useParticipantStrings()
  const { pending, unstored, dropped, offline } = useOutboxStatus(experimentId)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (pending === 0) {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), PENDING_NOTICE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [pending])

  // Storage refused some answers: they would not survive closing the tab — always say so.
  const message = unstored > 0
    ? t.saving.unstored
    : offline && pending > 0
    ? t.saving.offline
    : slow && pending > 0
      ? t.saving.pending
      : dropped > 0
        ? t.saving.dropped
        : null
  if (!message) return null
  return (
    <div className="study-save-notice" role="status" style={{ margin: '0 0 12px', padding: '8px 12px', borderRadius: 8, background: 'var(--bg-raised)', border: '1px solid var(--border)', color: 'var(--text-2)', fontSize: 13 }}>
      {message}
    </div>
  )
}
