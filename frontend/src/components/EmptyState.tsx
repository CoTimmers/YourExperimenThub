import type { ReactNode } from 'react'

interface EmptyStateProps {
  title: string
  message?: string
  /** Optional inline SVG; a default "no videos" glyph is used otherwise. */
  icon?: ReactNode
  /** Optional call-to-action, e.g. a <Link className="btn"> or <button>. */
  action?: ReactNode
}

function DefaultIcon() {
  return (
    <svg width="72" height="72" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm0 2v10h16V7H4Zm6 1.75 5 3.25-5 3.25v-6.5Z" />
    </svg>
  )
}

export default function EmptyState({ title, message, icon, action }: EmptyStateProps) {
  return (
    <div className="empty-state">
      <div className="empty-state__icon">{icon ?? <DefaultIcon />}</div>
      <div className="empty-state__title">{title}</div>
      {message && <p className="empty-state__message">{message}</p>}
      {action}
    </div>
  )
}
