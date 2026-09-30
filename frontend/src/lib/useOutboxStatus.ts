import { useCallback, useSyncExternalStore } from 'react'
import { outboxSnapshot, subscribeOutbox, type OutboxStatus } from './experiments/outbox.ts'

const IDLE: OutboxStatus = { pending: 0, unstored: 0, dropped: 0, offline: false }

/** Live pending / dropped counts of one study's outbox (idle without an experiment, e.g. in an owner preview). */
export function useOutboxStatus(experimentId: string | null): OutboxStatus {
  const snapshot = useCallback(() => (experimentId ? outboxSnapshot(experimentId) : IDLE), [experimentId])
  return useSyncExternalStore(subscribeOutbox, snapshot, () => IDLE)
}
