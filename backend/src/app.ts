import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { config, isTest } from './config.js';
import { GLOBAL_RATE_LIMIT } from './lib/rate-limits.js';
import { loggerOptions } from './lib/logging.js';
import { storage } from './lib/storage.js';
import authPlugin from './plugins/auth.js';
import errorPlugin from './plugins/errors.js';
import nulGuard from './plugins/nul-guard.js';
import accountRoutes from './modules/account/routes.js';
import adminRoutes from './modules/admin/routes.js';
import authRoutes from './modules/auth/routes.js';
import capabilityRoutes from './modules/capabilities/routes.js';
import channelRoutes from './modules/channels/routes.js';
import videoRoutes from './modules/videos/routes.js';
import mediaRoutes from './modules/videos/media.js';
import commentRoutes from './modules/comments/routes.js';
import subscriptionRoutes from './modules/subscriptions/routes.js';
import historyRoutes from './modules/history/routes.js';
import researchRoutes from './modules/research/routes.js';
import publishedAlgorithmRoutes from './modules/research/published-algorithms.js';

export interface BuildAppOptions {
  /**
   * Register @fastify/rate-limit. Defaults to on, except under NODE_ENV=test
   * where suites opt in explicitly so ordinary integration tests never trip
   * the per-user/IP budgets.
   */
  rateLimit?: boolean;
  /**
   * Where log lines go instead of stdout. Logging is off under NODE_ENV=test
   * unless a test passes a stream to inspect them.
   */
  logStream?: NodeJS.WritableStream;
}

export async function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    // Method and path only, secrets and email addresses masked in every line
    // (lib/logging.ts).
    logger: options.logStream
      ? { ...loggerOptions(), stream: options.logStream }
      : isTest ? false : loggerOptions(),
    bodyLimit: 1024 * 1024, // JSON bodies; large uploads go through multipart limits
    // Addresses/CIDRs only (validated in config.ts): nginx on the `edge` subnet.
    trustProxy: config.TRUST_PROXY,
    // nginx overwrites/mints this at the only production ingress. Fastify then
    // adopts the same value as req.id for correlated proxy and API logs.
    requestIdHeader: 'x-request-id',
  });

  await app.register(cors, {
    origin: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
    credentials: false,
  });

  // Session cookie carrier for /auth/*; the refresh token inside is random and
  // hashed at rest, so the cookie itself is not signed.
  await app.register(cookie);

  if (options.rateLimit ?? !isTest) {
    // Plugin-level policy applies to every route; per-route blocks (see
    // lib/rate-limits.ts) override max/window but inherit the per-user key.
    await app.register(rateLimit, { global: true, ...GLOBAL_RATE_LIMIT });
  }

  await app.register(multipart, {
    limits: {
      fileSize: config.MAX_UPLOAD_MB * 1024 * 1024,
      files: 1,
      fields: 10,
      fieldSize: 10 * 1024,
    },
  });

  // API answers are per user and change with every write: no browser or
  // shared cache keeps them (errors included). A route that allows
  // revalidation sets its own Cache-Control (the participant study payload:
  // `private, no-cache` + ETag), which is kept; /media sets its own too.
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    return payload;
  });

  await app.register(errorPlugin);
  await app.register(nulGuard);
  await app.register(authPlugin);

  app.get('/api/v1/healthz', async () => ({ ok: true }));

  app.get('/api/v1/readyz', async (_req, reply) => {
    const { prisma } = await import('./lib/prisma.js');
    const { ffmpegAvailable } = await import('./lib/ffmpeg.js');
    const { executorConfigured, executorReadiness } = await import('./modules/research/executor-client.js');
    const recommenderConfigured = Boolean(config.RECOMMENDER_URL);
    const executorEnabled = executorConfigured();
    const checks = {
      db: false,
      media: false,
      recommender: !recommenderConfigured,
      ffmpeg: await ffmpegAvailable(),
      // Reported only when EXECUTOR_URL is set; a disabled feature never makes
      // the API unready.
      ...(executorEnabled ? { executor: false } : {}),
    };
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.db = true;
    } catch { /* not ready */ }
    try {
      await storage.checkWritable();
      checks.media = true;
    } catch { /* not ready */ }
    if (recommenderConfigured) {
      try {
        const baseUrl = config.RECOMMENDER_URL.endsWith('/')
          ? config.RECOMMENDER_URL
          : `${config.RECOMMENDER_URL}/`;
        const response = await fetch(new URL('readyz', baseUrl), {
          signal: AbortSignal.timeout(Math.min(1_000, config.RECOMMENDER_TIMEOUT_MS)),
        });
        if (response.ok) {
          const body = await response.json() as { ready?: unknown };
          checks.recommender = body.ready === true;
        }
      } catch { /* not ready */ }
    }
    if (executorEnabled) {
      try {
        checks.executor = (await executorReadiness({ timeoutMs: 1_000 })).ready;
      } catch { /* not ready */ }
    }
    // The sandbox executor is reported but never gates readiness: Python
    // projects degrade to their documented fallback, while the rest of the
    // platform (and the compose health chain) must stay up — e.g. while the
    // executor builds its base image on first boot.
    const ready = checks.db && checks.media && checks.ffmpeg && checks.recommender;
    return reply.status(ready ? 200 : 503).send({ ready, recommenderConfigured, executorConfigured: executorEnabled, ...checks });
  });

  await app.register(capabilityRoutes, { prefix: '/api/v1' });
  await app.register(authRoutes, { prefix: '/api/v1/auth' });
  await app.register(accountRoutes, { prefix: '/api/v1' });
  await app.register(adminRoutes, { prefix: '/api/v1' });
  await app.register(channelRoutes, { prefix: '/api/v1' });
  await app.register(videoRoutes, { prefix: '/api/v1' });
  await app.register(commentRoutes, { prefix: '/api/v1' });
  await app.register(subscriptionRoutes, { prefix: '/api/v1' });
  await app.register(historyRoutes, { prefix: '/api/v1' });
  await app.register(researchRoutes, { prefix: '/api/v1' });
  await app.register(publishedAlgorithmRoutes, { prefix: '/api/v1' });
  await app.register(mediaRoutes, { prefix: '/media' });

  return app;
}
