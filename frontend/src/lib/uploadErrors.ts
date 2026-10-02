import { ApiError } from '../api/client.ts'
import { AUTH_ERROR_CODES } from './accountLinks.ts'
import { UPLOADS_DISABLED_CODE } from './platformCapabilities.ts'

/**
 * The client-side size check of the upload page. The server's own limit
 * (`MAX_UPLOAD_MB`, operator-configurable) is authoritative: its 413 names it.
 */
export const CLIENT_MAX_UPLOAD_MB = 500

/** "File exceeds the 200 MB upload limit" → 200 (the server's configured limit). */
function limitFromMessage(message: string): number | null {
  const match = /(\d+(?:\.\d+)?)\s*MB/i.exec(message)
  if (!match) return null
  const value = Number(match[1])
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * What went wrong with an upload, in words a researcher can act on: the size
 * limit (from the server's answer, or the client limit when a proxy refused
 * the body without our JSON error), the storage quota, full media storage,
 * an unsupported or mislabelled file, uploads disabled on this server, an
 * unconfirmed email address, the account type, the hourly limit.
 */
export function uploadErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Something went wrong during the upload. Please try again.'
  if (err.status === 413) {
    if (err.code === 'QUOTA_EXCEEDED') {
      return 'You have used all of your storage quota. Delete some of your videos in Studio, then try again.'
    }
    const limit = err.code === 'PAYLOAD_TOO_LARGE' ? limitFromMessage(err.message) : null
    return `This file is too large: the upload limit is ${limit ?? CLIENT_MAX_UPLOAD_MB} MB. Choose a smaller file or compress the video.`
  }
  if (err.status === 507) {
    return 'Media storage on this server is full, so uploads are temporarily disabled. Please try again later.'
  }
  if (err.status === 415 || (err.status === 400 && /unsupported|content does not match|file type|content type/i.test(err.message))) {
    return `This file cannot be uploaded: ${err.message.replace(/\.$/, '')}. Only real MP4 and WebM videos are accepted.`
  }
  if (err.status === 403 && err.code === UPLOADS_DISABLED_CODE) {
    return 'Video uploads are disabled on this server. Videos already on the platform can still be watched and used in studies.'
  }
  if (err.status === 403 && err.code === AUTH_ERROR_CODES.emailNotVerified) {
    return 'Confirm your email address before uploading: open the link we sent you, or send a new one from the banner or your account settings.'
  }
  if (err.status === 403) return 'Only researcher accounts can upload videos.'
  if (err.status === 429) return 'Upload limit reached (10 uploads per hour). Please wait a while and try again.'
  if (err.status === 0) return `${err.message}. Check your connection and try again.`
  return err.message
}
