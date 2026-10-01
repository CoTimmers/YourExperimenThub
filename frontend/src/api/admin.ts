/**
 * Administration endpoints (API-CONTRACT.md "Administration"): signed-in
 * administrators only — everyone else gets the 404 of an unknown route.
 */

import { api, apiPath, qs } from './client.ts'
import type { AccountType, Page, Visibility } from './types.ts'
import type { ExperimentStatus, ParticipantMode } from '../lib/experimentContract.ts'

export interface AdminUser {
  id: string
  email: string
  handle: string
  displayName: string
  accountType: AccountType
  isAdmin: boolean
  emailVerified: boolean
  /** When an administrator suspended the account; null when it is not suspended. */
  suspendedAt: string | null
  createdAt: string
  /** Studies the account owns. */
  studies: number
  /** Videos the account uploaded. */
  videos: number
}

export interface AdminOwner {
  id: string
  handle: string
}

export interface AdminVideo {
  id: string
  title: string
  visibility: Visibility
  durationSec: number
  fileSize: number
  viewCount: number
  createdAt: string
  owner: AdminOwner
}

export interface AdminStudy {
  id: string
  code: string
  name: string
  status: ExperimentStatus
  participantMode: ParticipantMode
  participantCount: number
  shareData: boolean
  createdAt: string
  updatedAt: string
  owner: AdminOwner
}

export interface AdminListParams {
  q?: string
  cursor?: string | null
  limit?: number
}

const list = <T>(path: string, params: AdminListParams) =>
  api.get<Page<T>>(`${path}${qs({ q: params.q?.trim(), cursor: params.cursor, limit: params.limit })}`)

export const listAdminUsers = (params: AdminListParams = {}) => list<AdminUser>('/admin/users', params)
export const listAdminVideos = (params: AdminListParams = {}) => list<AdminVideo>('/admin/videos', params)
export const listAdminStudies = (params: AdminListParams = {}) => list<AdminStudy>('/admin/studies', params)

async function userAction(id: string, action: 'suspend' | 'unsuspend' | 'verify-email'): Promise<AdminUser> {
  const body = await api.post<{ user: AdminUser }>(apiPath`/admin/users/${id}/${action}`)
  return body.user
}

/** No more sign-in, refresh or token use; every session ends. */
export const suspendAdminUser = (id: string) => userAction(id, 'suspend')
export const unsuspendAdminUser = (id: string) => userAction(id, 'unsuspend')
/** Marks the address confirmed (a support case). */
export const confirmAdminUserEmail = (id: string) => userAction(id, 'verify-email')

/** Emails a password reset link (`503 EMAIL_DELIVERY_UNAVAILABLE` without email delivery). */
export async function sendAdminPasswordReset(id: string): Promise<void> {
  await api.post(apiPath`/admin/users/${id}/password-reset`)
}

/** The self-service deletion's purge (a participant's study data is withdrawn): done, or still running in the background. */
export async function deleteAdminUser(id: string): Promise<'deleted' | 'pending'> {
  const body = await api.del<{ status?: unknown } | undefined>(apiPath`/admin/users/${id}`)
  return body && typeof body === 'object' && body.status === 'pending' ? 'pending' : 'deleted'
}

/** Moderation: deletes the video (media files and rows; studies keep an unplayable row). */
export async function removeAdminVideo(id: string): Promise<void> {
  await api.del(apiPath`/admin/videos/${id}`)
}

/** Archives (unpublishes) a study and withdraws its shared dataset. */
export async function archiveAdminStudy(id: string): Promise<AdminStudy> {
  const body = await api.post<{ study: AdminStudy }>(apiPath`/admin/studies/${id}/archive`)
  return body.study
}
