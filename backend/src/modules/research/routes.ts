import type { FastifyInstance } from 'fastify';
import syncRoutes from './sync.routes.js';
import participantRoutes from './participant.routes.js';
import invitationRoutes from './invitation.routes.js';
import syntheticRoutes from './synthetic.routes.js';
import sharedDatasetsRoutes from './shared-datasets.routes.js';
import environmentRoutes from './environment.routes.js';
import projectRoutes from './project.routes.js';
import playlistRoutes from './playlist.routes.js';

// Entry point registered by app.ts. Schemas live in ./schemas.ts (the limits
// the frontend mirrors), payload shapes in ./serializers.ts, and each route
// group in its own file.
export {
  BUILT_IN_EXPERIMENT_ALGORITHM_IDS,
  ExperimentDraftSchema,
  MAX_IMPORTED_INTERACTIONS_LENGTH,
  MAX_IMPORTED_METADATA_LENGTH,
  MAX_USER_IDS_LENGTH,
  MAX_VIDEO_IDS_LENGTH,
  MINE_PAGE_LIMIT,
} from './schemas.js';

export default async function researchRoutes(app: FastifyInstance) {
  await app.register(syncRoutes);
  await app.register(participantRoutes);
  await app.register(invitationRoutes);
  await app.register(syntheticRoutes);
  await app.register(sharedDatasetsRoutes);
  await app.register(environmentRoutes);
  await app.register(projectRoutes);
  await app.register(playlistRoutes);
}
