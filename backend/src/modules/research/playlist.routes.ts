import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireConfirmedEmail, requireResearcher } from '../../lib/authz.js';
import { playlistImportLimit } from './helpers.js';
import { PlaylistImportSchema, fetchYouTubePlaylist, parsePlaylistId } from './youtube-playlist.js';

/** onRequest guard: runs before the body is read. */
async function researcherOnly(req: FastifyRequest): Promise<void> {
  requireResearcher(req);
}

// Importing a YouTube playlist into the study builder (API-CONTRACT.md
// "Importing a YouTube playlist"). Nothing is stored: the builder appends the
// returned videos to the study's video list, which a save then stores.
export default async function playlistRoutes(app: FastifyInstance) {
  app.post(
    '/research/youtube/playlist-items',
    { ...playlistImportLimit, onRequest: [app.authenticate, researcherOnly], bodyLimit: 8 * 1024 },
    async (req, reply) => {
      // The same gate as creating a study.
      requireConfirmedEmail(req);
      const body = PlaylistImportSchema.parse(req.body);
      const playlistId = parsePlaylistId(body.playlist);
      const result = await fetchYouTubePlaylist(playlistId, body.youtubeApiKey);
      reply.header('cache-control', 'no-store');
      return result;
    },
  );
}
