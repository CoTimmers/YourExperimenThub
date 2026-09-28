import { buildApp } from './app.js';
import { config, isTest } from './config.js';
import { prisma } from './lib/prisma.js';
import { startResearchVideoEnrichmentWorker } from './modules/research/enrichment.js';
import { startEnvironmentRefreshWorker } from './modules/research/environments.js';
import { waitForInvitationDeliveries } from './modules/research/invitations.js';
import { abortActiveSyntheticRuns, startSyntheticRunSupervisor } from './modules/research/synthetic-lease.js';

// Long provider streams or a wedged dependency must never keep a replica
// from exiting; the orchestrator's stop grace period is typically 30 s.
const SHUTDOWN_DEADLINE_MS = 25_000;

const app = await buildApp();
const videoEnrichment = isTest ? null : startResearchVideoEnrichmentWorker(app.log);
// Marks synthetic runs whose heartbeat went stale (crashed process) as failed,
// at boot and periodically; conditional writes keep live runs untouched.
const syntheticRuns = isTest ? null : startSyntheticRunSupervisor(app.log);
// Mirrors executor build states for environments nobody is polling (the
// dashboard refreshes the ones it shows); a no-op without EXECUTOR_URL.
const environmentRefresh = isTest ? null : startEnvironmentRefreshWorker(app.log);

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

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  const deadline = setTimeout(() => {
    app.log.error({ signal }, `shutdown exceeded ${SHUTDOWN_DEADLINE_MS} ms; forcing exit`);
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS);
  deadline.unref();
  try {
    clearInterval(retention);
    syntheticRuns?.stop();
    environmentRefresh?.stop();
    // Let an in-flight enrichment batch release or persist its claimed rows
    // before the database connection goes away.
    await videoEnrichment?.stop();
    // Persist `Interrupted: server shutdown` for this process's synthetic
    // runs and abort their provider calls before connections are closed.
    await abortActiveSyntheticRuns('Interrupted: server shutdown', app.log);
    await app.close();
    await waitForInvitationDeliveries();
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
