import type { ResearchInvitationDelivery } from '../../api/endpoints.ts'
import { INVITATION_STATUS_LABELS } from './options.ts'

/** Per-recipient delivery outcome of the invitations issued by the last publish (contract C4). */
export default function InvitationResults({ invitationDeliveries }: { invitationDeliveries: ResearchInvitationDelivery[] }) {
  if (invitationDeliveries.length === 0) return null
  return (
    <div className="builder-invitation-result" aria-label="Invitation delivery status">
      {invitationDeliveries.map((invitation) => (
        <div className="builder-invitation-row" key={invitation.email}>
          <div className="builder-invitation-row__head">
            <strong>{invitation.email}</strong>
            <span className={`builder-invitation-status${invitation.status === 'failed' ? ' failed' : ''}`}>
              {INVITATION_STATUS_LABELS[invitation.status] ?? invitation.status}
            </span>
          </div>
          {invitation.error && <div className="builder-invitation-row__error">{invitation.error}</div>}
          {invitation.inviteUrl && (
            <div className="builder-invitation-link">
              <input
                className="input"
                value={invitation.inviteUrl}
                readOnly
                aria-label={`Invitation link for ${invitation.email}`}
              />
              <button
                type="button"
                className="btn"
                onClick={() => void navigator.clipboard.writeText(invitation.inviteUrl ?? '')}
              >
                Copy link
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
