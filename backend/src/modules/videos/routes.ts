import type { FastifyInstance } from 'fastify';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { Prisma, type VideoReactionType } from '@prisma/client';
import { z } from 'zod';
import { lockRowForUpdate, prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { newId } from '../../lib/ids.js';
import { dataKey } from '../../lib/data-keys.js';
import { config } from '../../config.js';
import { requireConfirmedEmail } from '../../lib/authz.js';
import { AppError, badRequest, forbidden, notFound, payloadTooLarge, storageFull, uploadsDisabled } from '../../lib/errors.js';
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
import { toVideoCard, toVideoFull, toVideoStudio, type Reaction } from './serialize.js';
import { containsNul, NUL_MESSAGE } from '../../plugins/nul-guard.js';
import {
  MAX_SEARCH_OFFSET,
  SEARCH_MIN_LENGTH,
  SEARCH_TERMS_TOO_SHORT,
  SEARCH_TERMS_TOO_SHORT_MESSAGE,
  hasTrigramWord,
  searchVideos,
} from './search.js';
import { viewCounts } from './view-counts.js';
import { syncPlatformVideoCopies } from '../research/platform-video-copies.js';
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
  // Substring search needs a pg_trgm trigram to use its indexes (checked in
  // the route: 400 SEARCH_TERMS_TOO_SHORT, API-CONTRACT.md).
  q: z.string().trim().max(100),
  sort: z.enum(['relevance', 'date', 'views']).default('relevance'),
});

// Tags arrive as one comma-separated string (contract): ≤ 10 tags, each ≤ 30
// chars; stored as a text[] of trimmed, lowercase, unique, non-empty tags.
const TagsField = z
  .string()
  .max(1000)
  .transform((raw) => raw.split(',').map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0))
  .refine((tags) => tags.length <= 10, 'At most 10 tags')
  .refine((tags) => tags.every((t) => t.length <= 30), 'Each tag must be at most 30 characters')
  .transform((tags) => Array.from(new Set(tags)));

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

function asReaction(type: VideoReactionType | undefined): Reaction {
  return type ?? 'none';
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
const GB = 1024 ** 3;
const mediaTotalMaxBytes = BigInt(Math.floor(config.MEDIA_TOTAL_MAX_GB * GB));
const mediaMinFreeBytes = Math.floor(config.MEDIA_MIN_FREE_GB * GB);
const maxUploadBytes = config.MAX_UPLOAD_MB * 1024 * 1024;
// pg_advisory_xact_lock key that serializes media reservations platform-wide
// (every replica shares the database); an arbitrary constant owned here.
const MEDIA_RESERVATION_LOCK = 7_302_114_551_003_318_117n;

/**
 * Bytes the platform's media store accounts for: the sum of every user's
 * reserved bytes, uploads in flight included. Uploads, failed uploads and
 * deletions keep `storageUsedBytes` exact, so this reads the small User table
 * instead of every Video row (4 ms vs 53 ms at 120 000 videos).
 */
async function accountedMediaBytes(client: Pick<Prisma.TransactionClient, '$queryRaw'> = prisma): Promise<bigint> {
  const [row] = await client.$queryRaw<Array<{ used: bigint }>>`
    SELECT COALESCE(SUM("storageUsedBytes"), 0)::bigint AS "used" FROM "User"
  `;
  return row?.used ?? 0n;
}

/** 507 when `additionalBytes` more would leave less than MEDIA_MIN_FREE_GB free. */
async function assertFreeSpace(additionalBytes: number): Promise<void> {
  if (mediaMinFreeBytes <= 0) return;
  const free = await storage.freeBytes();
  if (free !== null && free - additionalBytes < mediaMinFreeBytes) throw storageFull();
}

/**
 * Early, non-binding refusal before a body is streamed to disk: the
 * platform-wide cap is already reached, or the media filesystem would drop
 * below its free-space floor with an upload of `expectedBytes`. The binding
 * checks run again once the real size is known (assertFreeSpace after
 * spooling, then reserveStorageBytes).
 */
async function assertMediaCapacity(expectedBytes: number): Promise<void> {
  await assertFreeSpace(expectedBytes);
  if ((await accountedMediaBytes()) + BigInt(expectedBytes) > mediaTotalMaxBytes) throw storageFull();
}

type Reservation = 'reserved' | 'user_quota' | 'media_full';

class MediaFull extends Error {}

/**
 * Atomically reserves `bytes` against the owner's quota and the platform-wide
 * cap. The per-user part is a conditional increment of the owner's row. The
 * platform-wide part runs under a transaction-scoped advisory lock, so
 * concurrent uploads on any replica cannot overbook MEDIA_TOTAL_MAX_GB: each
 * one sees the totals including every reservation committed before it, and
 * a total over the cap rolls its own increment back.
 */
async function reserveStorageBytes(userId: string, bytes: number): Promise<Reservation> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${MEDIA_RESERVATION_LOCK}::bigint)`;
      if (!(await reserveUserBytes(tx, userId, bytes))) return 'user_quota';
      if ((await accountedMediaBytes(tx)) > mediaTotalMaxBytes) throw new MediaFull();
      return 'reserved';
    }, { maxWait: 10_000, timeout: 15_000 });
  } catch (err) {
    if (err instanceof MediaFull) return 'media_full';
    throw err;
  }
}

/** Per-user quota: a compare-and-increment on the owner's row. */
async function reserveUserBytes(tx: Prisma.TransactionClient, userId: string, bytes: number): Promise<boolean> {
  const requested = BigInt(bytes);
  const updated = await tx.$executeRaw`
    UPDATE "User"
    SET "storageUsedBytes" = "storageUsedBytes" + ${requested}
    WHERE "id" = ${userId} AND "storageUsedBytes" + ${requested} <= ${storageQuotaBytes}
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

// Public videos sharing at least one whole tag with `tags` (array overlap,
// `tags && …`, served by the GIN index; `art` never matches `smart`), most
// viewed first.
async function loadVideosSharingTags(excludeId: string, tags: string[]) {
  if (tags.length === 0) return [];
  return prisma.video.findMany({
    where: { visibility: 'public', id: { not: excludeId }, tags: { hasSome: tags } },
    orderBy: [{ viewCount: 'desc' }, { id: 'desc' }],
    take: RELATED_MAX,
    include: { owner: { select: CARD_OWNER_SELECT } },
  });
}

/**
 * onRequest guard of the upload route: with VIDEO_UPLOADS_ENABLED off the
 * request is refused before authentication, before any byte of the body is
 * read and before any capacity check (403 UPLOADS_DISABLED for everyone).
 */
async function rejectWhenUploadsDisabled(): Promise<void> {
  if (!config.VIDEO_UPLOADS_ENABLED) throw uploadsDisabled();
}

const isMultipartFileTooLarge = (err: unknown) =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'FST_REQ_FILE_TOO_LARGE';

/**
 * The de-duplication key of an anonymous viewer: a keyed digest of the client
 * address and user agent (kept at most 24 h, see the retention job). Keyed
 * with a key derived from DATA_KEY_SECRET, so a stored key cannot be matched against
 * candidate addresses (an unkeyed hash of an IPv4 address is reversible by
 * trying them all).
 */
const anonymousViewerKeySecret = dataKey('video-view-dedup-v1');
function anonymousViewerKey(ip: string, userAgent: string): string {
  return `a:${createHmac('sha256', anonymousViewerKeySecret).update(`${ip}|${userAgent}`).digest('hex').slice(0, 32)}`;
}

export default async function videoRoutes(app: FastifyInstance) {
  // onClose runs once in-flight requests are done: the views they counted
  // reach the database before the process (and its Prisma pool) goes away.
  app.addHook('onClose', async () => {
    await viewCounts.flush().catch((err) =>
      app.log.error({ err, pendingVideos: viewCounts.pendingVideos }, 'final view count flush failed'),
    );
  });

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
    // Terms without a word of SEARCH_MIN_LENGTH letters or digits ("ab",
    // "a b", "!!!") give pg_trgm nothing to look up: refused before any query.
    if (query.q.length < SEARCH_MIN_LENGTH || !hasTrigramWord(query.q)) {
      throw new AppError(400, SEARCH_TERMS_TOO_SHORT, SEARCH_TERMS_TOO_SHORT_MESSAGE);
    }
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

    const [byTags, sameChannel, candidatePool, profile] = await Promise.all([
      loadVideosSharingTags(id, video.tags),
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

  // Upload. Only when the operator enabled uploads (VIDEO_UPLOADS_ENABLED;
  // 403 UPLOADS_DISABLED before anything else otherwise). Researcher accounts
  // only (participants when
  // ALLOW_PARTICIPANT_UPLOADS=true) → early capacity check (platform cap,
  // free-space floor) before any byte is spooled. Multipart is then streamed
  // to a temp file (never buffered in memory) while text fields are collected
  // in whatever order they arrive, then: extension allowlist → declared-MIME
  // allowlist → truncation check → field validation → magic bytes → free
  // space → quota + platform cap (atomic) → move into storage → probe/thumb
  // → DB row. Any failure deletes what was written.
  app.post('/videos', { ...uploadLimit, onRequest: [rejectWhenUploadsDisabled], preHandler: [app.authenticate] }, async (req, reply) => {
    const me = req.user!.id;
    // Participants register themselves without any vetting; hosting public
    // media is reserved to researcher accounts unless the operator opts in.
    if (req.user!.accountType !== 'researcher' && !config.ALLOW_PARTICIPANT_UPLOADS) {
      throw forbidden('Only researcher accounts can upload videos');
    }
    // Hosting media needs a confirmed address (whoever uploads), before any byte is spooled.
    requireConfirmedEmail(req);
    // The multipart body is at most MAX_UPLOAD_MB plus a little framing; a
    // declared Content-Length narrows the estimate for small files.
    const declaredLength = Number(req.headers['content-length']);
    await assertMediaCapacity(
      Number.isSafeInteger(declaredLength) && declaredLength > 0 ? Math.min(declaredLength, maxUploadBytes) : maxUploadBytes,
    );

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

      // The spooled file already occupies its bytes on the media filesystem
      // (the move below is a rename); the floor must still hold now.
      await assertFreeSpace(0);

      // Per-user storage quota and platform-wide cap (thumbnails are
      // negligible and not counted). The reservation is a locked
      // compare-and-increment, not an aggregate check followed by a write, so
      // simultaneous uploads cannot overbook either.
      const reservation = await reserveStorageBytes(me, fileMeta.size);
      if (reservation === 'user_quota') throw new AppError(413, 'QUOTA_EXCEEDED', 'Storage quota exceeded');
      if (reservation === 'media_full') throw storageFull();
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

    // Studies that use the video carry a copy of its details: rewritten in the
    // same transaction (blanked when it becomes private).
    const video = await prisma.$transaction(async (tx) => {
      const updated = await tx.video.update({
        where: { id },
        data,
        include: { owner: { select: FULL_OWNER_SELECT } },
      });
      await syncPlatformVideoCopies(tx, { videoIds: [id] });
      return updated;
    }, SHORT_TRANSACTION);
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
      // Studies that used the video keep their row, without its details.
      await syncPlatformVideoCopies(tx, { videoIds: [id] });
      await tx.$executeRaw`
        UPDATE "User"
        SET "storageUsedBytes" = CASE
          WHEN "storageUsedBytes" >= ${BigInt(video.fileSize)}
            THEN "storageUsedBytes" - ${BigInt(video.fileSize)}
          ELSE 0
        END
        WHERE "id" = ${me}
      `;
    }, SHORT_TRANSACTION);
    await storage.delete(video.filePath).catch((err) => req.log.warn({ err }, 'video file delete failed'));
    if (video.thumbPath) {
      await storage.delete(video.thumbPath).catch((err) => req.log.warn({ err }, 'thumb delete failed'));
    }
    return reply.status(204).send();
  });

  // Count a view, deduped per viewer per 6 h bucket via the (videoId,
  // viewerKey, bucket) unique key: the dedup row is inserted synchronously
  // (`ON CONFLICT DO NOTHING`; no row means "already counted"), and a counted
  // view goes to this replica's buffer, which writes accumulated increments
  // in one statement every VIEW_FLUSH_INTERVAL_MS and on shutdown
  // (view-counts.ts). Authenticated viewers ALWAYS get their watch history
  // upserted — this is the single history write path.
  app.post('/videos/:id/view', { ...viewLimit, preHandler: [app.optionalAuth] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    await loadVisibleVideo(id, req.user?.id);

    const viewerKey = req.user ? `u:${req.user.id}` : anonymousViewerKey(req.ip, req.headers['user-agent'] ?? '');
    const bucket = Math.floor(Date.now() / 21_600_000); // 6 h buckets

    let counted: number;
    try {
      ({ count: counted } = await prisma.videoView.createMany({
        data: [{ videoId: id, viewerKey, bucket }],
        skipDuplicates: true,
      }));
    } catch (err) {
      // P2003: the video was deleted since the visibility check.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') throw notFound('Video not found');
      throw err;
    }
    if (counted === 1) viewCounts.add(id);

    if (req.user) {
      await prisma.watchHistory.upsert({
        where: { userId_videoId: { userId: req.user.id, videoId: id } },
        create: { userId: req.user.id, videoId: id },
        update: { watchedAt: new Date() },
      });
    }
    // `counted`: this call counted a new view (false inside the viewer's 6 h
    // window), so a client's optimistic increment can be reconciled.
    return reply.status(200).send({ counted: counted === 1 });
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
      }, SHORT_TRANSACTION);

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
