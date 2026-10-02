import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { storage } from '../../lib/storage.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { syncPlatformVideoCopies } from '../research/platform-video-copies.js';

/**
 * Deletes a video: its row (comments, reactions, views and history entries by
 * cascade), the copies studies keep of its details (the study rows stay,
 * unplayable and without details) and its owner's storage accounting in one
 * transaction, then its media file and thumbnail through the storage adapter
 * (best effort, logged: an orphaned file beats a row pointing at deleted
 * media). The owner's `DELETE /videos/:id` and an administrator's removal
 * (modules/admin) both go through here. False when the video no longer exists.
 */
export async function deleteVideo(id: string, logger: FastifyBaseLogger): Promise<boolean> {
  const video = await prisma.video.findUnique({
    where: { id },
    select: { ownerId: true, filePath: true, thumbPath: true, fileSize: true },
  });
  if (!video) return false;
  const deleted = await prisma.$transaction(async (tx) => {
    const removed = await tx.video.deleteMany({ where: { id } });
    if (removed.count === 0) return false;
    // Studies that used the video keep their row, without its details.
    await syncPlatformVideoCopies(tx, { videoIds: [id] });
    await tx.$executeRaw`
      UPDATE "User"
      SET "storageUsedBytes" = CASE
        WHEN "storageUsedBytes" >= ${BigInt(video.fileSize)}
          THEN "storageUsedBytes" - ${BigInt(video.fileSize)}
        ELSE 0
      END
      WHERE "id" = ${video.ownerId}
    `;
    return true;
  }, SHORT_TRANSACTION);
  if (!deleted) return false;
  await storage.delete(video.filePath).catch((err: unknown) => logger.warn({ err }, 'video file delete failed'));
  if (video.thumbPath) {
    await storage.delete(video.thumbPath).catch((err: unknown) => logger.warn({ err }, 'thumb delete failed'));
  }
  return true;
}
