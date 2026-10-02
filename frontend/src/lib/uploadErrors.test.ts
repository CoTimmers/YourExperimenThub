import { describe, expect, it } from 'vitest'
import { ApiError } from '../api/client'
import { CLIENT_MAX_UPLOAD_MB, uploadErrorMessage } from './uploadErrors'

describe('uploadErrorMessage', () => {
  it('names the server limit for a 413 PAYLOAD_TOO_LARGE', () => {
    const message = uploadErrorMessage(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'File exceeds the 200 MB upload limit'))
    expect(message).toContain('the upload limit is 200 MB')
  })

  it('falls back to the client limit when a proxy refused the body without our error', () => {
    const message = uploadErrorMessage(new ApiError(413, 'UNKNOWN', 'Request failed (413)'))
    expect(message).toContain(`the upload limit is ${CLIENT_MAX_UPLOAD_MB} MB`)
  })

  it('explains the per-user storage quota', () => {
    expect(uploadErrorMessage(new ApiError(413, 'QUOTA_EXCEEDED', 'Storage quota exceeded'))).toMatch(/storage quota/i)
  })

  it('explains a full media store (507 STORAGE_FULL)', () => {
    const message = uploadErrorMessage(new ApiError(507, 'STORAGE_FULL', 'Media storage is full; uploads are temporarily disabled'))
    expect(message).toMatch(/storage on this server is full/i)
    expect(message).toMatch(/temporarily disabled/i)
    expect(message).toMatch(/try again later/i)
  })

  it('reports unsupported or mislabelled media with the server reason', () => {
    expect(uploadErrorMessage(new ApiError(400, 'VALIDATION', 'Unsupported file type — mp4/m4v/webm only')))
      .toBe('This file cannot be uploaded: Unsupported file type — mp4/m4v/webm only. Only real MP4 and WebM videos are accepted.')
    expect(uploadErrorMessage(new ApiError(400, 'VALIDATION', 'File content does not match its declared type')))
      .toContain('File content does not match its declared type')
  })

  it('covers the account type, the hourly limit, the network and unknown failures', () => {
    expect(uploadErrorMessage(new ApiError(403, 'FORBIDDEN', 'Only researcher accounts can upload videos'))).toBe('Only researcher accounts can upload videos.')
    expect(uploadErrorMessage(new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Confirm your email address first'))).toMatch(/^Confirm your email address before uploading/)
    expect(uploadErrorMessage(new ApiError(429, 'RATE_LIMITED', 'Too many'))).toMatch(/10 uploads per hour/)
    expect(uploadErrorMessage(new ApiError(0, 'NETWORK', 'Network error during upload'))).toBe('Network error during upload. Check your connection and try again.')
    expect(uploadErrorMessage(new ApiError(400, 'VALIDATION', 'title: Title is required'))).toBe('title: Title is required')
    expect(uploadErrorMessage(new Error('boom'))).toMatch(/Something went wrong/)
  })
})
