/**
 * `GET /capabilities` (public, read before anyone signs in): what this server
 * offers, so the navigation shows only what works here. Operator
 * configuration only. Pure; the loader is `usePlatformCapabilities.ts`.
 * Mirrors backend `modules/capabilities/routes.ts` (drift-tested by the
 * backend test `platform-capabilities.test.ts`).
 */
export interface PlatformCapabilities {
  /**
   * `POST /videos` is accepted (`VIDEO_UPLOADS_ENABLED`, off by default).
   * Otherwise Upload and Studio are hidden, a direct visit explains it, and
   * the API answers `403 UPLOADS_DISABLED`; stored videos stay playable.
   */
  videoUploads: boolean
}

/** Error code of `POST /videos` on a server with uploads disabled (403). */
export const UPLOADS_DISABLED_CODE = 'UPLOADS_DISABLED'

/** What the web app assumes until the server answered (or when it could not be reached): nothing optional. */
export const DEFAULT_PLATFORM_CAPABILITIES: PlatformCapabilities = { videoUploads: false }

/** Field by field: anything but an exact `true` reads as unavailable. */
export function normalizePlatformCapabilities(value: unknown): PlatformCapabilities {
  if (!value || typeof value !== 'object') return DEFAULT_PLATFORM_CAPABILITIES
  const candidate = value as Partial<Record<keyof PlatformCapabilities, unknown>>
  return { videoUploads: candidate.videoUploads === true }
}
