import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { notFound } from '../../lib/errors.js';
import { mediaLimit } from '../../lib/rate-limits.js';
import { IdParam } from '../../lib/schemas.js';
import { storage } from '../../lib/storage.js';
import { verifyMediaToken } from '../auth/tokens.js';

// Media routes (registered under /media, outside /api/v1): byte streams, not
// JSON. All file access goes through the StorageAdapter so these routes are
// untouched when local disk is swapped for S3. Visibility follows the same
// convention as GET /videos/:id — private media is a 404 to everyone but the
// owner, whether identified by Bearer (optionalAuth) or by the stateless
// ?t= media token (<video>/<img> cannot send Authorization headers).

const MediaQuery = z.object({ t: z.string().max(2048).optional() });

const MEDIA_SELECT = {
  id: true,
  ownerId: true,
  visibility: true,
  filePath: true,
  thumbPath: true,
  mimeType: true,
  fileSize: true,
  owner: { select: { authVersion: true } },
} as const;

async function loadStreamableVideo(id: string, userId: string | undefined, token: string | undefined) {
  const video = await prisma.video.findUnique({ where: { id }, select: MEDIA_SELECT });
  if (!video) throw notFound('Video not found');
  if (video.visibility === 'private') {
    const viaBearer = userId !== undefined && userId === video.ownerId;
    // The token's subject must be the owner at their current authVersion — a
    // token minted for another user/video, or before a password change,
    // never opens this one.
    const claims = token ? verifyMediaToken(token, id) : null;
    const viaToken =
      claims !== null && claims.userId === video.ownerId && claims.authVersion === video.owner.authVersion;
    if (!viaBearer && !viaToken) throw notFound('Video not found');
  }
  return video;
}

// Single-range parser: "bytes=start-end" | "bytes=start-" | "bytes=-suffix".
// Returns null for malformed or unsatisfiable ranges (→ 416). Multi-range
// requests are not supported and treated as malformed.
function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const rawStart = m[1] ?? '';
  const rawEnd = m[2] ?? '';
  if (rawStart === '' && rawEnd === '') return null;

  if (rawStart === '') {
    // Suffix form: last N bytes.
    const suffix = Number(rawEnd);
    if (suffix <= 0 || size === 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(rawStart);
  if (start >= size) return null; // unsatisfiable
  const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  if (end < start) return null;
  return { start, end };
}

export default async function mediaRoutes(app: FastifyInstance) {
  app.get('/videos/:id/stream', { ...mediaLimit, preHandler: [app.optionalAuth] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const { t } = MediaQuery.parse(req.query);
    const video = await loadStreamableVideo(id, req.user?.id, t);
    const size = video.fileSize;

    reply.header('accept-ranges', 'bytes');

    const rangeHeader = req.headers.range;
    if (rangeHeader === undefined) {
      // No Range: plain 200 with the whole file.
      return reply
        .status(200)
        .header('content-type', video.mimeType)
        .header('content-length', size)
        .header('cache-control', 'private, max-age=3600')
        .send(storage.createReadStream(video.filePath));
    }

    const range = parseRange(rangeHeader, size);
    if (!range) {
      return reply.status(416).header('content-range', `bytes */${size}`).send();
    }

    return reply
      .status(206)
      .header('content-type', video.mimeType)
      .header('content-range', `bytes ${range.start}-${range.end}/${size}`)
      .header('content-length', range.end - range.start + 1)
      .header('cache-control', 'private, max-age=3600')
      .send(storage.createReadStream(video.filePath, { start: range.start, end: range.end }));
  });

  app.get('/videos/:id/thumb', { ...mediaLimit, preHandler: [app.optionalAuth] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const { t } = MediaQuery.parse(req.query);
    const video = await loadStreamableVideo(id, req.user?.id, t);
    if (!video.thumbPath) throw notFound('Thumbnail not found');

    // Thumb size is not denormalized on the row; ask the adapter (a missing
    // file degrades to 404, the client renders its placeholder).
    const size = await storage.size(video.thumbPath).catch(() => null);
    if (size === null) throw notFound('Thumbnail not found');

    return reply
      .status(200)
      .header('content-type', 'image/jpeg')
      .header('content-length', size)
      .header('cache-control', 'private, max-age=3600')
      .send(storage.createReadStream(video.thumbPath));
  });
}
