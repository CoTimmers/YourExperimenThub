import { buildApp } from './app.js';
import { config, isTest } from './config.js';
import { prisma } from './lib/prisma.js';
import { storage } from './lib/storage.js';
import { viewCounts } from './modules/videos/view-counts.js';
import { startAccountDeletionSupervisor } from './modules/account/deletion.js';
import { pruneDeletionJournal } from './modules/account/deletion-journal.js';
import { waitForAccountEmails } from './modules/auth/account-emails.js';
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
// Finishes account deletions a crash or a failed step interrupted (the
// accounts are already locked out); idempotent, safe on N replicas.
const accountDeletions = isTest ? null : startAccountDeletionSupervisor(app.log);

// Retention: view-dedup rows only matter within their 6 h bucket, expired
// refresh-token rows no longer contribute to rotation/reuse detection, an
// expired email link (password reset, email confirmation) is useless — and
// older than the hour its row counts toward the account's email cap — and a
// deletion-journal row is useless once every backup that could hold its
// account has expired. Run at startup and daily; idempotent deletes are safe
// when N replicas execute it.
const runRetention = async () => {
  const now = new Date();
  await prisma.$transaction([
    prisma.videoView.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - 24 * 3600 * 1000) } },
    }),
    prisma.refreshToken.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.accountToken.deleteMany({ where: { expiresAt: { lt: now } } }),
  ]);
  await pruneDeletionJournal(now);
};
void runRetention().catch((err) => app.log.warn({ err }, 'retention job failed'));
const retention = setInterval(() => {
  void runRetention().catch((err) => app.log.warn({ err }, 'retention job failed'));
}, 24 * 3600 * 1000);
retention.unref();

// Buffered view counters (modules/videos/view-counts.ts): written every
// VIEW_FLUSH_INTERVAL_MS; the final flush runs in app.close() (onClose hook in
// videos/routes.ts) once in-flight requests are done.
if (!isTest) viewCounts.start(config.VIEW_FLUSH_INTERVAL_MS, app.log);

// Upload spool files (`tmp/` in the media store) are deleted by the request
// that wrote them; a crash or kill mid-upload leaves them behind. Sweep the
// ones nobody has written to for UPLOAD_TMP_MAX_AGE_HOURS at startup and
// hourly (idempotent, safe when N replicas share the volume: an upload in
// progress keeps its file's mtime fresh).
const sweepUploadTemp = async () => {
  const removed = await storage.sweep('tmp', config.UPLOAD_TMP_MAX_AGE_HOURS * 3600 * 1000);
  if (removed > 0) app.log.info({ removed }, 'removed abandoned upload temp files');
};
void sweepUploadTemp().catch((err) => app.log.warn({ err }, 'upload temp sweep failed'));
const uploadTempSweep = setInterval(() => {
  void sweepUploadTemp().catch((err) => app.log.warn({ err }, 'upload temp sweep failed'));
}, 3600 * 1000);
uploadTempSweep.unref();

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
    clearInterval(uploadTempSweep);
    // The periodic flush stops; app.close() below performs the final one
    // after the last in-flight view request.
    viewCounts.stop();
    syntheticRuns?.stop();
    environmentRefresh?.stop();
    accountDeletions?.stop();
    // Let an in-flight enrichment batch release or persist its claimed rows
    // before the database connection goes away.
    await videoEnrichment?.stop();
    // Persist `Interrupted: server shutdown` for this process's synthetic
    // runs and abort their provider calls before connections are closed.
    await abortActiveSyntheticRuns('Interrupted: server shutdown', app.log);
    await app.close();
    await waitForInvitationDeliveries();
    await waitForAccountEmails();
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
