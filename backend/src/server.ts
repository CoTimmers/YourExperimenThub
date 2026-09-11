import { buildApp } from './app.js';
import { config, isTest } from './config.js';
import { prisma } from './lib/prisma.js';
import { startResearchVideoEnrichmentWorker } from './modules/research/enrichment.js';

const app = await buildApp();
const videoEnrichment = isTest ? null : startResearchVideoEnrichmentWorker(app.log);

// Retention: view-dedup rows only matter within their 6 h bucket, and expired
// refresh-token rows no longer contribute to rotation/reuse detection. Run at
// startup and daily; idempotent deletes are safe when N replicas execute it.
const runRetention = async () => {
  const now = new Date();
  await prisma.$transaction([
    prisma.videoView.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - 24 * 3600 * 1000) } },
    }),
    prisma.refreshToken.deleteMany({ where: { expiresAt: { lt: now } } }),
  ]);
};
void runRetention().catch((err) => app.log.warn({ err }, 'retention job failed'));
const retention = setInterval(() => {
  void runRetention().catch((err) => app.log.warn({ err }, 'retention job failed'));
}, 24 * 3600 * 1000);
retention.unref();

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  try {
    videoEnrichment?.stop();
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'error during shutdown');
    process.exit(1);
  }
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
