import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'
import EmptyState from './EmptyState.tsx'
import Spinner from './Spinner.tsx'

/**
 * The upload page exists only where the operator enabled video uploads
 * (`GET /capabilities` → `videoUploads`; `VIDEO_UPLOADS_ENABLED` on the
 * server). Anyone reaching it on a server without uploads is told so, before
 * any sign-in. When the capabilities cannot be read the page opens and the
 * server decides (it answers 403 UPLOADS_DISABLED). "Your videos" (/studio)
 * is not gated: stored videos can still be edited, made private or deleted.
 */
export default function UploadsGate({ children }: { children: ReactNode }) {
  const { capabilities, failed } = usePlatformCapabilities()
  if (!capabilities && !failed) {
    return (
      <div className="page-fallback">
        <Spinner size={40} />
      </div>
    )
  }
  if (capabilities && !capabilities.videoUploads) {
    return (
      <EmptyState
        title="Uploads are disabled on this server"
        message="This server does not accept video uploads. Videos already on the platform can still be watched, and researchers can build studies on them or on imported videos; researchers manage the videos they already have (edit, make private, delete) under “Your videos” in the account menu. (Operators enable uploads with VIDEO_UPLOADS_ENABLED=true.)"
        action={
          <Link to="/" className="btn">
            Go home
          </Link>
        }
      />
    )
  }
  return children
}
