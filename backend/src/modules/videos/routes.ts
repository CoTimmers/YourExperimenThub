import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockRowForUpdate, prisma } from '../../lib/prisma.js';
import { newId } from '../../lib/ids.js';
import { config } from '../../config.js';
import { AppError, badRequest, forbidden, notFound, payloadTooLarge } from '../../lib/errors.js';
import {
  clampLimit,
  cursorDate,
  cursorNumber,
  cursorOffset,
  decodeCursor,
  encodeCursor,
} from '../../lib/pagination.js';
import { mutationLimit, uploadLimit, viewLimit } from '../../lib/rate-limits.js';
import { IdParam, ListQuerySchema } from '../../lib/schemas.js';
import { readHead, storage } from '../../lib/storage.js';
import { ALLOWED_EXTENSIONS, MAGIC_HEAD_BYTES, sniffVideoKind, VIDEO_MIME } from '../../lib/magic.js';
import { generateThumbnail, probeDurationSec } from '../../lib/ffmpeg.js';
import { CARD_OWNER_SELECT, FULL_OWNER_SELECT, isVisibleTo, loadVisibleVideo } from '../../lib/videos.js';
import { parseTags, toVideoCard, toVideoFull, toVideoStudio, type Reaction } from './serialize.js';
import { containsNul, NUL_MESSAGE } from '../../plugins/nul-guard.js';
import { escapeLike, MAX_SEARCH_OFFSET, searchVideos } from './search.js';
import {
  loadRecommendationProfile,
  orderCandidatesByRank,
  rankCandidatesLocally,
  rankHomeWithRecommender,
  rankRelatedWithRecommender,
  toRecommendationCandidate,
} from '../recommendations/provider.js';

// ---------------------------------------------------------------------------
// Shared selects & schemas
// ---------------------------------------------------------------------------

const RELATED_MAX = 20;
const RECOMMENDATION_CANDIDATE_WINDOW = 250;
const RECOMMENDATION_MAX_OFFSET = 1000;

const FeedQuerySchema = ListQuerySchema.extend({
  sort: z.enum(['latest', 'popular', 'recommended']).default('latest'),
});

const SearchQuerySchema = ListQuerySchema.extend({
  q: z.string().trim().min(1, 'Search query required').max(100),
  sort: z.enum(['relevance', 'date', 'views']).default('relevance'),
});

// Tags arrive as one comma-separated string (contract): ≤ 10 tags, each ≤ 30
// chars, normalized lowercase; stored back as a comma-separated string.
const TagsField = z
  .string()
  .max(1000)
  .transform((raw) => raw.split(',').map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0))
  .refine((tags) => tags.length <= 10, 'At most 10 tags')
  .refine((tags) => tags.every((t) => t.length <= 30), 'Each tag must be at most 30 characters')
  .transform((tags) => Array.from(new Set(tags)).join(','));

const VisibilityField = z.enum(['public', 'unlisted', 'private']);

const UploadFieldsSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(100),
  description: z.string().max(5000).default(''),
  tags: TagsField.default(''),
  visibility: VisibilityField.default('public'),
});

const UpdateVideoSchema = z.object({
  title: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(5000).optional(),
  tags: TagsField.optional(),
  visibility: VisibilityField.optional(),
});

const ReactionSchema = z.object({ type: z.enum(['like', 'dislike', 'none']) });

// Declared Content-Type allowlist for the uploaded file part. The magic-byte
// sniff of the stored bytes is the authoritative check; this rejects obviously
// wrong declarations early.
const ALLOWED_DECLARED_MIME = new Set<string>([...Object.values(VIDEO_MIME), 'video/x-m4v']);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function asReaction(type: string | undefined): Reaction {
  return type === 'like' || type === 'dislike' ? type : 'none';
}

function dedupeRows<T extends { id: string }>(rows: T[], limit: number): T[] {
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    deduped.push(row);
    if (deduped.length >= limit) break;
  }
  return deduped;
}

const storageQuotaBytes = BigInt(config.USER_QUOTA_MB) * 1024n * 1024n;

/**
 * Atomically reserves quota on the owner's row. The aggregate fallback
 * backfills installations that already had videos before storage accounting
 * was introduced. Updating one user row also serializes concurrent uploads
 * for that user across API replicas.
 */
async function reserveStorageBytes(userId: string, bytes: number): Promise<boolean> {
  const requested = BigInt(bytes);
  const updated = await prisma.$executeRaw`
    UPDATE "User"
    SET "storageUsedBytes" =
      (CASE
        WHEN "storageUsedBytes" > COALESCE(
          (SELECT SUM("fileSize") FROM "Video" WHERE "ownerId" = ${userId}),
          0
        ) THEN "storageUsedBytes"
        ELSE COALESCE(
          (SELECT SUM("fileSize") FROM "Video" WHERE "ownerId" = ${userId}),
          0
        )
      END) + ${requested}
    WHERE "id" = ${userId}
      AND (CASE
        WHEN "storageUsedBytes" > COALESCE(
          (SELECT SUM("fileSize") FROM "Video" WHERE "ownerId" = ${userId}),
          0
        ) THEN "storageUsedBytes"
        ELSE COALESCE(
          (SELECT SUM("fileSize") FROM "Video" WHERE "ownerId" = ${userId}),
          0
        )
      END) + ${requested} <= ${storageQuotaBytes}
  `;
  return updated === 1;
}

async function releaseStorageBytes(userId: string, bytes: number): Promise<void> {
  const released = BigInt(bytes);
  await prisma.$executeRaw`
    UPDATE "User"
    SET "storageUsedBytes" = CASE
      WHEN "storageUsedBytes" >= ${released} THEN "storageUsedBytes" - ${released}
      ELSE 0
    END
    WHERE "id" = ${userId}
  `;
}

async function loadPublicRecommendationCandidates(opts: { excludeId?: string; take?: number } = {}) {
  const take = opts.take ?? RECOMMENDATION_CANDIDATE_WINDOW;
  const where: Prisma.VideoWhereInput = {
    visibility: 'public',
    ...(opts.excludeId ? { id: { not: opts.excludeId } } : {}),
  };
  const [latest, popular] = await Promise.all([
    prisma.video.findMany({
      where,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take,
      include: { owner: { select: CARD_OWNER_SELECT } },
    }),
    prisma.video.findMany({
      where,
      orderBy: [{ viewCount: 'desc' }, { id: 'desc' }],
      take,
      include: { owner: { select: CARD_OWNER_SELECT } },
    }),
  ]);
  return dedupeRows([...latest, ...popular], take);
}

// Public videos sharing at least one *whole* tag with `tags`, most viewed
// first. Tags are a normalized comma-separated string, so wrapping both sides
// in commas gives an exact-token LIKE match (`art` must not match `smart`).
async function loadVideosSharingTags(excludeId: string, tags: string[]) {
  if (tags.length === 0) return [];
  const patterns = tags.map((t) => `%,${escapeLike(t)},%`);
  const matches = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT v."id"
    FROM "Video" v
    WHERE v."visibility" = 'public'
      AND v."id" <> ${excludeId}
      AND (${Prisma.join(
        patterns.map((p) => Prisma.sql`(',' || v."tags" || ',') LIKE ${p} ESCAPE '\\'`),
        ' OR ',
      )})
    ORDER BY v."viewCount" DESC, v."id" DESC
    LIMIT ${RELATED_MAX}
  `;
  const ids = matches.map((m) => m.id);
  if (ids.length === 0) return [];
  const rows = await prisma.video.findMany({
    where: { id: { in: ids } },
    include: { owner: { select: CARD_OWNER_SELECT } },
  });
  const byId = new Map(rows.map((v) => [v.id, v]));
  return ids.flatMap((id) => {
    const v = byId.get(id);
    return v ? [v] : [];
  });
}

const isMultipartFileTooLarge = (err: unknown) =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'FST_REQ_FILE_TOO_LARGE';

export default async function videoRoutes(app: FastifyInstance) {
  // -------------------------------------------------------------------------
  // Static paths first (/videos/search, /videos/liked, /videos/mine) — the
  // router prefers static over :id anyway, but keep the intent explicit.
  // -------------------------------------------------------------------------

  // Home feed: public videos. latest/popular use DB keysets; recommended uses
  // the optional Python recommender and falls back to a local heuristic.
  app.get('/videos', { preHandler: [app.optionalAuth] }, async (req) => {
    const query = FeedQuerySchema.parse(req.query);
    const limit = clampLimit(query.limit);
    const cur = decodeCursor(query.cursor);

    if (query.sort === 'recommended') {
      const offset = cur ? cursorOffset(cur.v, RECOMMENDATION_MAX_OFFSET) : 0;

      const [profile, rows] = await Promise.all([
        loadRecommendationProfile(req.user?.id),
        loadPublicRecommendationCandidates(),
      ]);
      const candidates = rows.map((video) => toRecommendationCandidate(video));
      const externalRank = await rankHomeWithRecommender({
        profile,
        candidates,
        offset: 0,
        limit: Math.min(rows.length, offset + limit),
      });
      const ranked = externalRank ?? rankCandidatesLocally(profile, candidates);
      const ordered = orderCandidatesByRank(rows, ranked);
      const page = ordered.slice(offset, offset + limit);
      const nextOffset = offset + limit;
      const nextCursor =
        nextOffset < ordered.length && nextOffset <= RECOMMENDATION_MAX_OFFSET
          ? encodeCursor({ v: nextOffset, id: 'recommended' })
          : null;
      return { items: page.map((v) => toVideoCard(v)), nextCursor };
    }

    const where: Prisma.VideoWhereInput = { visibility: 'public' };
    let orderBy: Prisma.VideoOrderByWithRelationInput[];
    if (query.sort === 'popular') {
      orderBy = [{ viewCount: 'desc' }, { id: 'desc' }];
      if (cur) {
        const v = cursorNumber(cur.v);
        where.OR = [{ viewCount: { lt: v } }, { viewCount: v, id: { lt: cur.id } }];
      }
    } else {
      orderBy = [{ publishedAt: 'desc' }, { id: 'desc' }];
      if (cur) {
        const d = cursorDate(cur.v);
        where.OR = [{ publishedAt: { lt: d } }, { publishedAt: d, id: { lt: cur.id } }];
      }
    }

    const rows = await prisma.video.findMany({
      where,
      orderBy,
      take: limit + 1,
      include: { owner: { select: CARD_OWNER_SELECT } },
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor(
            query.sort === 'popular'
              ? { v: last.viewCount, id: last.id }
              : { v: last.publishedAt.toISOString(), id: last.id },
          )
        : null;
    return { items: page.map((v) => toVideoCard(v)), nextCursor };
  });

  // Search: capped OFFSET pagination — the opaque cursor carries the offset.
  app.get('/videos/search', { preHandler: [app.optionalAuth] }, async (req) => {
    const query = SearchQuerySchema.parse(req.query);
    const limit = clampLimit(query.limit);
    const cur = decodeCursor(query.cursor);
    const offset = cur ? cursorOffset(cur.v, MAX_SEARCH_OFFSET) : 0;

    const { ids, hasMore } = await searchVideos(query.q, query.sort, limit, offset);
    const rows = ids.length
      ? await prisma.video.findMany({
          where: { id: { in: ids } },
          include: { owner: { select: CARD_OWNER_SELECT } },
        })
      : [];
    const byId = new Map(rows.map((v) => [v.id, v]));
    const items = ids.flatMap((id) => {
      const v = byId.get(id);
      return v ? [toVideoCard(v)] : [];
    });
    const nextOffset = offset + limit;
    const nextCursor =
      hasMore && nextOffset <= MAX_SEARCH_OFFSET
        ? encodeCursor({ v: nextOffset, id: 'offset' })
        : null;
    return { items, nextCursor };
  });

  // Videos I liked: recency keyset over the reaction rows (createdAt, videoId)
  // desc; videos that stopped being visible to me are silently filtered out.
  app.get('/videos/liked', { preHandler: [app.authenticate] }, async (req) => {
    const query = ListQuerySchema.parse(req.query);
    const me = req.user!.id;
    const limit = clampLimit(query.limit);
    const cur = decodeCursor(query.cursor);

    const rows = await prisma.videoReaction.findMany({
      where: {
        userId: me,
        type: 'like',
        // Visibility convention: drop videos that went private and aren't
        // mine. Unlisted stays — I liked it via direct-link access.
        video: { OR: [{ visibility: { not: 'private' } }, { ownerId: me }] },
        ...(cur
          ? {
              OR: [
                { createdAt: { lt: cursorDate(cur.v) } },
                { createdAt: cursorDate(cur.v), videoId: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { videoId: 'desc' }],
      take: limit + 1,
      include: { video: { include: { owner: { select: CARD_OWNER_SELECT } } } },
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ v: last.createdAt.toISOString(), id: last.videoId })
        : null;
    return { items: page.map((r) => toVideoCard(r.video)), nextCursor };
  });

  // Studio list: my videos in every visibility, latest keyset, studio shape.
  app.get('/videos/mine', { preHandler: [app.authenticate] }, async (req) => {
    const query = ListQuerySchema.parse(req.query);
    const limit = clampLimit(query.limit);
    const cur = decodeCursor(query.cursor);

    const rows = await prisma.video.findMany({
      where: {
        ownerId: req.user!.id,
        ...(cur
          ? {
              OR: [
                { publishedAt: { lt: cursorDate(cur.v) } },
                { publishedAt: cursorDate(cur.v), id: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: { owner: { select: { authVersion: true } } },
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ v: last.publishedAt.toISOString(), id: last.id })
        : null;
    return { items: page.map((v) => toVideoStudio(v)), nextCursor };
  });

  // Watch page payload: full shape with viewer-specific myReaction and
  // channel.isSubscribed.
  app.get('/videos/:id', { preHandler: [app.optionalAuth] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const video = await prisma.video.findUnique({
      where: { id },
      include: { owner: { select: FULL_OWNER_SELECT } },
    });
    if (!video || !isVisibleTo(video, req.user?.id)) throw notFound('Video not found');

    const me = req.user?.id;
    const [reaction, sub] = await Promise.all([
      me
        ? prisma.videoReaction.findUnique({
            where: { userId_videoId: { userId: me, videoId: id } },
            select: { type: true },
          })
        : Promise.resolve(null),
      me
        ? prisma.subscription.findUnique({
            where: { subscriberId_channelId: { subscriberId: me, channelId: video.ownerId } },
            select: { subscriberId: true },
          })
        : Promise.resolve(null),
    ]);
    return {
      video: toVideoFull(video, { myReaction: asReaction(reaction?.type), isSubscribed: sub !== null }),
    };
  });

  // Related: Python recommender over an API-curated public candidate pool,
  // falling back to the original tag-overlap + same-channel heuristic.
  app.get('/videos/:id/related', { preHandler: [app.optionalAuth] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const video = await loadVisibleVideo(id, req.user?.id);
    const tags = parseTags(video.tags);

    const [byTags, sameChannel, candidatePool, profile] = await Promise.all([
      loadVideosSharingTags(id, tags),
      prisma.video.findMany({
        where: { id: { not: id }, visibility: 'public', ownerId: video.ownerId },
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        take: RELATED_MAX,
        include: { owner: { select: CARD_OWNER_SELECT } },
      }),
      loadPublicRecommendationCandidates({ excludeId: id }),
      loadRecommendationProfile(req.user?.id),
    ]);

    const fallback = dedupeRows([...byTags, ...sameChannel], RELATED_MAX);
    const candidates = dedupeRows([...byTags, ...sameChannel, ...candidatePool], RECOMMENDATION_CANDIDATE_WINDOW);
    const externalRank = await rankRelatedWithRecommender({
      profile,
      sourceVideo: toRecommendationCandidate(video),
      candidates: candidates.map((v) => toRecommendationCandidate(v)),
      limit: RELATED_MAX,
    });
    const merged = externalRank
      ? orderCandidatesByRank(candidates, externalRank).slice(0, RELATED_MAX)
      : fallback;
    return { items: merged.map((v) => toVideoCard(v)) };
  });

  // Upload. Multipart is streamed to a temp file (never buffered in memory)
  // while text fields are collected in whatever order they arrive, then:
  // extension allowlist → declared-MIME allowlist → truncation check →
  // field validation → magic bytes → quota → move into storage → probe/thumb
  // → DB row. Any failure deletes what was written.
  app.post('/videos', { ...uploadLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    const me = req.user!.id;
    const fields: Record<string, string> = {};
    let fileMeta: { ext: string; kind: keyof typeof VIDEO_MIME; size: number } | null = null;
    const tempKeys: string[] = []; // always removed
    const storedKeys: string[] = []; // removed only if the DB row never lands
    let tmpVideoKey: string | null = null;
    let reservedBytes = 0;

    try {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file' || fileMeta) {
            throw badRequest('Exactly one file part named "file" is expected');
          }
          const ext = path.extname(part.filename ?? '').toLowerCase();
          const kind = ALLOWED_EXTENSIONS[ext];
          if (!kind) throw badRequest('Unsupported file type — mp4/m4v/webm only');
          if (!ALLOWED_DECLARED_MIME.has(part.mimetype)) {
            throw badRequest('Unsupported content type for the file part');
          }
          tmpVideoKey = `tmp/${newId()}${ext}`;
          tempKeys.push(tmpVideoKey);
          const size = await storage.save(tmpVideoKey, part.file);
          // @fastify/multipart truncates the file stream at limits.fileSize and
          // only fails the *next* parts() step; check here so the response
          // carries our message (the catch below maps the plugin's error too).
          if (part.file.truncated) {
            throw payloadTooLarge(`File exceeds the ${config.MAX_UPLOAD_MB} MB upload limit`);
          }
          fileMeta = { ext, kind, size };
        } else {
          const value = String(part.value);
          if (containsNul(value)) throw badRequest(NUL_MESSAGE);
          fields[part.fieldname] = value;
        }
      }

      if (!fileMeta || !tmpVideoKey) throw badRequest('file is required');
      const body = UploadFieldsSchema.parse(fields);

      // Magic bytes of what was actually sent — extension and declared MIME
      // are attacker-controlled. Read through the adapter like everything else.
      const head = await readHead(storage, tmpVideoKey, MAGIC_HEAD_BYTES);
      if (sniffVideoKind(head) !== fileMeta.kind) {
        throw badRequest('File content does not match its declared type');
      }

      // Per-user storage quota (thumbnails are negligible and not counted).
      // The reservation is a DB-row compare-and-increment, not an aggregate
      // check followed by a write, so simultaneous uploads cannot overbook it.
      if (!(await reserveStorageBytes(me, fileMeta.size))) {
        throw new AppError(413, 'QUOTA_EXCEEDED', 'Storage quota exceeded');
      }
      reservedBytes = fileMeta.size;

      // Move into permanent storage under a random name, via the adapter only
      // (a rename on local disk; the adapter copies across filesystems).
      const storedId = newId();
      const fileKey = `videos/${storedId}${fileMeta.ext}`;
      storedKeys.push(fileKey);
      await storage.move(tmpVideoKey, fileKey);

      // Probe + thumbnail; ffmpeg failure degrades to durationSec 0 / no thumb.
      const absStored = storage.absolutePath(fileKey);
      const durationSec = await probeDurationSec(absStored);
      let thumbKey: string | null = null;
      const tmpThumbKey = `tmp/${storedId}.jpg`;
      tempKeys.push(tmpThumbKey);
      if (await generateThumbnail(absStored, storage.absolutePath(tmpThumbKey), durationSec >= 2 ? 1 : 0)) {
        thumbKey = `thumbs/${storedId}.jpg`;
        storedKeys.push(thumbKey);
        await storage.move(tmpThumbKey, thumbKey);
      }

      const video = await prisma.video.create({
        data: {
          id: newId(),
          ownerId: me,
          title: body.title,
          description: body.description,
          tags: body.tags,
          visibility: body.visibility,
          filePath: fileKey,
          thumbPath: thumbKey,
          mimeType: VIDEO_MIME[fileMeta.kind],
          fileSize: fileMeta.size,
          durationSec,
        },
        include: { owner: { select: FULL_OWNER_SELECT } },
      });
      reservedBytes = 0; // the new Video row now owns the accounted bytes
      storedKeys.length = 0; // the row owns the files now
      return await reply
        .status(201)
        .send({ video: toVideoFull(video, { myReaction: 'none', isSubscribed: false }) });
    } catch (err) {
      for (const key of storedKeys) await storage.delete(key).catch(() => {});
      if (reservedBytes > 0) await releaseStorageBytes(me, reservedBytes);
      if (isMultipartFileTooLarge(err)) {
        throw payloadTooLarge(`File exceeds the ${config.MAX_UPLOAD_MB} MB upload limit`);
      }
      throw err;
    } finally {
      for (const key of tempKeys) await storage.delete(key).catch(() => {});
    }
  });

  // Edit metadata (owner only). Visible-but-not-mine → 403; private-not-mine
  // → 404 per the visibility convention.
  app.patch('/videos/:id', { ...mutationLimit, preHandler: [app.authenticate] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const body = UpdateVideoSchema.parse(req.body);
    const me = req.user!.id;

    const existing = await prisma.video.findUnique({
      where: { id },
      select: { ownerId: true, visibility: true },
    });
    if (!existing || !isVisibleTo(existing, me)) throw notFound('Video not found');
    if (existing.ownerId !== me) throw forbidden('Only the owner can edit a video');

    const data: Prisma.VideoUpdateInput = {};
    if (body.title !== undefined) data.title = body.title;
    if (body.description !== undefined) data.description = body.description;
    if (body.tags !== undefined) data.tags = body.tags;
    if (body.visibility !== undefined) data.visibility = body.visibility;

    const video = await prisma.video.update({
      where: { id },
      data,
      include: { owner: { select: FULL_OWNER_SELECT } },
    });
    const reaction = await prisma.videoReaction.findUnique({
      where: { userId_videoId: { userId: me, videoId: id } },
      select: { type: true },
    });
    // isSubscribed is trivially false: you cannot subscribe to yourself.
    return { video: toVideoFull(video, { myReaction: asReaction(reaction?.type), isSubscribed: false }) };
  });

  // Delete (owner only). DB row first (cascades comments/reactions/views/
  // history), then best-effort media removal through the adapter — an orphaned
  // file beats a dangling row pointing at deleted media.
  app.delete('/videos/:id', { ...mutationLimit, preHandler: [app.authenticate] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const me = req.user!.id;
    const video = await prisma.video.findUnique({
      where: { id },
      select: { ownerId: true, visibility: true, filePath: true, thumbPath: true, fileSize: true },
    });
    if (!video || !isVisibleTo(video, me)) throw notFound('Video not found');
    if (video.ownerId !== me) throw forbidden('Only the owner can delete a video');

    await prisma.$transaction(async (tx) => {
      await tx.video.delete({ where: { id } });
      await tx.$executeRaw`
        UPDATE "User"
        SET "storageUsedBytes" = CASE
          WHEN "storageUsedBytes" >= ${BigInt(video.fileSize)}
            THEN "storageUsedBytes" - ${BigInt(video.fileSize)}
          ELSE 0
        END
        WHERE "id" = ${me}
      `;
    });
    await storage.delete(video.filePath).catch((err) => req.log.warn({ err }, 'video file delete failed'));
    if (video.thumbPath) {
      await storage.delete(video.thumbPath).catch((err) => req.log.warn({ err }, 'thumb delete failed'));
    }
    return reply.status(204).send();
  });

  // Count a view, deduped per viewer per 6 h bucket via the (videoId,
  // viewerKey, bucket) unique key: the dedup row and the atomic counter
  // increment share one transaction; a unique violation means "already
  // counted" and is swallowed. Authenticated viewers ALWAYS get their watch
  // history upserted — this is the single history write path.
  app.post('/videos/:id/view', { ...viewLimit, preHandler: [app.optionalAuth] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    await loadVisibleVideo(id, req.user?.id);

    const viewerKey = req.user
      ? `u:${req.user.id}`
      : 'a:' +
        createHash('sha256')
          .update(`${req.ip}|${req.headers['user-agent'] ?? ''}`)
          .digest('hex')
          .slice(0, 32);
    const bucket = Math.floor(Date.now() / 21_600_000); // 6 h buckets

    try {
      await prisma.$transaction([
        prisma.videoView.create({ data: { videoId: id, viewerKey, bucket } }),
        prisma.video.update({ where: { id }, data: { viewCount: { increment: 1 } } }),
      ]);
    } catch (err) {
      // P2002 = this viewer already counted in this bucket: no increment.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') throw err;
    }

    if (req.user) {
      await prisma.watchHistory.upsert({
        where: { userId_videoId: { userId: req.user.id, videoId: id } },
        create: { userId: req.user.id, videoId: id },
        update: { watchedAt: new Date() },
      });
    }
    return reply.status(204).send();
  });

  // Set-to-desired-state reaction. The previous state is read inside the
  // transaction, the reaction row changes first, then the counters move via
  // atomic increments (never read-modify-write), and the response counts are
  // read from the same transaction. The video row is locked before the read:
  // under PostgreSQL's READ COMMITTED a concurrent request by the same user
  // could otherwise change the reaction between our read and our write, and
  // the counter delta would be applied twice. Every state change updates that
  // row anyway, so the lock only moves the existing serialization point.
  app.put('/videos/:id/reaction', { ...mutationLimit, preHandler: [app.authenticate] }, async (req) => {
    const { id } = IdParam.parse(req.params);
    const { type: next } = ReactionSchema.parse(req.body);
    const me = req.user!.id;
    await loadVisibleVideo(id, me);
    const key = { userId_videoId: { userId: me, videoId: id } };

    const run = () =>
      prisma.$transaction(async (tx) => {
        await lockRowForUpdate(tx, 'Video', id);
        const prevRow = await tx.videoReaction.findUnique({ where: key, select: { type: true } });
        const prev = asReaction(prevRow?.type);
        if (prev === next) {
          return tx.video.findUniqueOrThrow({
            where: { id },
            select: { likeCount: true, dislikeCount: true },
          });
        }
        if (next === 'none') {
          await tx.videoReaction.delete({ where: key });
        } else if (prev === 'none') {
          await tx.videoReaction.create({ data: { userId: me, videoId: id, type: next } });
        } else {
          await tx.videoReaction.update({ where: key, data: { type: next, createdAt: new Date() } });
        }
        const likeDelta = (next === 'like' ? 1 : 0) - (prev === 'like' ? 1 : 0);
        const dislikeDelta = (next === 'dislike' ? 1 : 0) - (prev === 'dislike' ? 1 : 0);
        return tx.video.update({
          where: { id },
          data: {
            ...(likeDelta !== 0 ? { likeCount: { increment: likeDelta } } : {}),
            ...(dislikeDelta !== 0 ? { dislikeCount: { increment: dislikeDelta } } : {}),
          },
          select: { likeCount: true, dislikeCount: true },
        });
      });

    let counts;
    try {
      counts = await run();
    } catch (err) {
      // Defensive: a reaction row changed outside this route (create -> P2002,
      // delete/update -> P2025). State has settled; retry once.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        (err.code === 'P2002' || err.code === 'P2025')
      ) {
        counts = await run();
      } else {
        throw err;
      }
    }
    return { myReaction: next, likeCount: counts.likeCount, dislikeCount: counts.dislikeCount };
  });
}
