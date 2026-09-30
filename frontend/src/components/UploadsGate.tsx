import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'
import EmptyState from './EmptyState.tsx'
import Spinner from './Spinner.tsx'

/**
 * Upload and Studio exist only where the operator enabled video uploads
 * (`GET /capabilities` → `videoUploads`; `VIDEO_UPLOADS_ENABLED` on the
 * server). Anyone reaching them on a server without uploads is told so,
 * before any sign-in. When the capabilities cannot be read the page opens
 * and the server decides (it answers 403 UPLOADS_DISABLED).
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
        message="This server does not accept video uploads, so there is no upload page or studio here. Videos already on the platform can still be watched, and researchers can build studies on them or on imported videos. (Operators enable uploads with VIDEO_UPLOADS_ENABLED=true.)"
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
