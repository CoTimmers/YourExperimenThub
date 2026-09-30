import type { FastifyInstance } from 'fastify';
import { config } from '../../config.js';

/**
 * What this server offers, so the web app can adapt its navigation before
 * anyone signs in (API-CONTRACT.md "Capabilities"). Public: operator
 * configuration only, never anything about accounts or content.
 * Researcher-only integrations are `GET /research/capabilities`.
 */
export function platformCapabilities() {
  return {
    // POST /videos is accepted (VIDEO_UPLOADS_ENABLED). False: the route
    // answers 403 UPLOADS_DISABLED and the web app hides Upload and Studio;
    // stored videos stay playable either way.
    videoUploads: config.VIDEO_UPLOADS_ENABLED,
  };
}

export type PlatformCapabilities = ReturnType<typeof platformCapabilities>;

export default async function capabilityRoutes(app: FastifyInstance) {
  app.get('/capabilities', async () => platformCapabilities());
}
