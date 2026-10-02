import { useRef, useState } from 'react'
import { ApiError } from '../../api/client.ts'
import {
  getResearchExperimentInvitations,
  sendResearchExperimentInvitations,
  type ResearchInvitationDelivery,
  type ResearchInvitationStatusRow,
} from '../../api/endpoints.ts'
import { RESEARCH_ERROR_CODES, type InvitationStatus } from '../../lib/experimentContract.ts'
import type { ExperimentDraft } from '../../lib/experiments.ts'
import { useEmailVerificationGate } from '../../lib/emailVerificationGate.ts'
import { useModalFocus } from '../../lib/modalFocus.ts'
import { usePolling } from '../../lib/polling.ts'

const INVITATION_STATUS_LABELS: Record<InvitationStatus, string> = {
  queued: 'Queued',
  sent: 'Sent',
  not_configured: 'Email not configured',
  failed: 'Failed',
  accepted: 'Accepted',
  expired: 'Expired',
}

function formatDateTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/**
 * Owner-only invitation delivery status (contract C4). Polls while any
 * invitation is still queued; "Resend pending" re-issues every unaccepted
 * invitation and is the only moment fresh links are visible.
 */
export default function InvitationStatusPanel({ target, onClose }: { target: ExperimentDraft; onClose: () => void }) {
  const dialogRef = useRef<HTMLElement | null>(null)
  useModalFocus(dialogRef, { open: true, onClose })
  const [rows, setRows] = useState<ResearchInvitationStatusRow[]>([])
  const [deliveryConfigured, setDeliveryConfigured] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [resending, setResending] = useState(false)
  const [resent, setResent] = useState<ResearchInvitationDelivery[]>([])
  const [refreshTick, setRefreshTick] = useState(0)
  const emailGate = useEmailVerificationGate()
  const experimentId = target.id

  // Loads the list, then polls while an invitation is still queued (sequential,
  // paused in a hidden tab, backing off after failures). A resend restarts it.
  usePolling(true, `${experimentId}\u0000${refreshTick}`, {
    intervalMs: 3_000,
    run: (signal) => getResearchExperimentInvitations(experimentId, { signal }),
    onResult: (result) => {
      setRows(result.invitations)
      setDeliveryConfigured(result.deliveryConfigured)
      setError(null)
      setLoading(false)
      return result.invitations.some((row) => row.status === 'queued')
    },
    onError: (reason) => {
      setError(reason instanceof Error ? reason.message : 'Could not load invitation status.')
      setLoading(false)
    },
  })

  async function resendPending() {
    if (resending) return
    const retry = () => void resendRef.current()
    if (!emailGate.ensureVerified({ actionLabel: 'Resend pending invitations', retry })) return
    setResending(true)
    setError(null)
    try {
      const result = await sendResearchExperimentInvitations(experimentId, { resendPending: true })
      setResent(result.invitations.filter((invitation) => invitation.inviteUrl))
      setDeliveryConfigured(result.deliveryConfigured)
      setRefreshTick((value) => value + 1)
    } catch (reason) {
      if (emailGate.handleError(reason, { actionLabel: 'Resend pending invitations', retry })) return
      if (reason instanceof ApiError && reason.code === RESEARCH_ERROR_CODES.invitationQuotaExceeded) {
        // Contract C16: nothing was issued; the daily cap is per researcher and UTC day.
        setError(`${reason.message} No invitation was re-issued. Try again after midnight UTC, or resend to fewer people.`)
      } else if (reason instanceof ApiError && reason.status === 429) {
        setError('Invitations can be sent a few times per hour only. Try again later.')
      } else {
        setError(reason instanceof Error ? reason.message : 'Could not resend the pending invitations.')
      }
    } finally {
      setResending(false)
    }
  }

  const resendRef = useRef(resendPending)
  resendRef.current = resendPending

  const pendingCount = rows.filter((row) => row.status !== 'accepted').length
  const queuedCount = rows.filter((row) => row.status === 'queued').length

  return (
    <section
      ref={dialogRef}
      className="dash-modal dash-live-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="invitations-title"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="dash-live-head">
        <div>
          <h2 id="invitations-title">Invitations — {target.name}</h2>
          <p>
            Delivery status per recipient.
            {queuedCount > 0 ? ` ${queuedCount} queued; this view refreshes every few seconds.` : ''}
          </p>
        </div>
        <button type="button" className="btn btn-ghost" data-autofocus onClick={onClose}>Close</button>
      </div>
      {!deliveryConfigured && (
        <div className="dash-db-empty" style={{ marginBottom: 12 }}>
          Server email delivery is not configured (RESEND_API_KEY / EMAIL_FROM). Use “Resend pending” to generate links you can share yourself.
        </div>
      )}
      {error && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      <div className="dash-invite-toolbar">
        <button type="button" className="btn btn-primary" disabled={resending || pendingCount === 0} onClick={() => void resendPending()}>
          {resending ? 'Resending…' : `Resend pending (${pendingCount})`}
        </button>
        <span>Re-issues every invitation that has not been accepted; previously sent links stop working.</span>
      </div>
      {resent.length > 0 && (
        <div className="dash-invite-links" aria-label="Newly issued invitation links">
          {resent.map((invitation) => (
            <div className="dash-invite-link" key={invitation.email}>
              <input readOnly value={invitation.inviteUrl ?? ''} aria-label={`Invitation link for ${invitation.email}`} />
              <button type="button" className="btn" onClick={() => void navigator.clipboard.writeText(invitation.inviteUrl ?? '')}>
                Copy link
              </button>
            </div>
          ))}
        </div>
      )}
      {loading && rows.length === 0 ? (
        <div className="dash-live-empty">Loading invitation status…</div>
      ) : rows.length === 0 ? (
        <div className="dash-live-empty">No invitations have been issued yet. Publishing the study issues one per configured email address.</div>
      ) : (
        <div className="dash-invite-table-wrap dash-live-list">
          <table className="dash-invite-table">
            <thead>
              <tr>
                <th>Email</th>
                <th>Status</th>
                <th>Sent</th>
                <th>Accepted</th>
                <th>Expires</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.email}>
                  <td>{row.email}</td>
                  <td><span className={`dash-invite-status ${row.status}`}>{INVITATION_STATUS_LABELS[row.status] ?? row.status}</span></td>
                  <td>{formatDateTime(row.sentAt)}</td>
                  <td>{formatDateTime(row.acceptedAt)}</td>
                  <td>{formatDateTime(row.expiresAt)}</td>
                  <td>{row.error}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
