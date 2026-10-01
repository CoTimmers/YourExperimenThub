import { Prisma } from '@prisma/client';
import { badRequest } from '../../lib/errors.js';
import { PLATFORM_FEED_VIDEO_ID, isPlatformSource } from './study-payload.js';

// A study's `platform` rows (API-CONTRACT.md "Video ids": videos hosted on this
// platform) carry a copy of the catalog's title, description, tags, thumbnail
// and channel name (the owner's display name), because every reader of the
// video table — the participant payload, the owner's tables and exports,
// shared datasets, rankings and synthetic prompts — reads the row. That copy
// is never the client's and never stale:
// - it is written only from the catalog, here: after a save wrote the rows,
//   after an enrichment, and in the same transaction as every catalog change
//   (a video's PATCH or DELETE, its owner's display name, the owner's account
//   deletion);
// - a video that is deleted or private has its copies blanked, so "private"
//   and account deletion take the video's details out of every study, its
//   shared dataset and later exports (it plays again, with its details, if
//   made public or unlisted again);
// - the catalog rows are locked FOR SHARE (in id order) while their copies are
//   written, so a concurrent visibility change or deletion waits and then
//   rewrites the copies itself: no copy can outlive the change.
// A study may add a platform video only under the picker's rules (a public
// video, or one of the study owner's own uploads that is not private):
// `assertPlatformVideosAllowed`.

/** Which copies to refresh: any combination (all given conditions apply). */
export interface PlatformCopyScope {
  videoIds?: readonly string[];
  experimentId?: string;
  /** Every copy of this account's videos (its display name is their channel name). */
  ownerId?: string;
}

function scopeCondition(scope: PlatformCopyScope): Prisma.Sql {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`lower(btrim(copy."source")) = 'platform'`,
    Prisma.sql`copy."videoId" <> ${PLATFORM_FEED_VIDEO_ID}`,
  ];
  if (scope.videoIds) conditions.push(Prisma.sql`copy."videoId" = ANY(${[...scope.videoIds]}::text[])`);
  if (scope.experimentId !== undefined) conditions.push(Prisma.sql`copy."experimentId" = ${scope.experimentId}`);
  if (scope.ownerId !== undefined) {
    conditions.push(Prisma.sql`copy."videoId" IN (SELECT "id" FROM "Video" WHERE "ownerId" = ${scope.ownerId})`);
  }
  return Prisma.join(conditions, ' AND ');
}

/**
 * Rewrites the catalog copies of the platform rows in `scope` (inside the
 * caller's transaction): the catalog's current details for a video that
 * exists and is not private, blanks otherwise. Returns the rows changed.
 */
export async function syncPlatformVideoCopies(tx: Prisma.TransactionClient, scope: PlatformCopyScope): Promise<number> {
  if (scope.videoIds && scope.videoIds.length === 0) return 0;
  const inScope = scopeCondition(scope);
  await tx.$queryRaw`
    SELECT v."id" FROM "Video" v
    WHERE v."id" IN (SELECT copy."videoId" FROM "ResearchExperimentVideo" copy WHERE ${inScope})
    ORDER BY v."id"
    FOR SHARE`;
  const filled = await tx.$executeRaw`
    UPDATE "ResearchExperimentVideo" AS copy
    SET "title" = fresh."title",
        "description" = fresh."description",
        "tags" = fresh."tags",
        "channelTitle" = fresh."channelTitle",
        "thumbnailUrl" = fresh."thumbnailUrl"
    FROM (
      SELECT v."id",
        left(v."title", 1000) AS "title",
        left(v."description", 10000) AS "description",
        left(array_to_string(v."tags", '|'), 10000) AS "tags",
        left(owner."displayName", 1000) AS "channelTitle",
        CASE WHEN COALESCE(v."thumbPath", '') = '' THEN '' ELSE '/media/videos/' || v."id" || '/thumb' END AS "thumbnailUrl"
      FROM "Video" v
      JOIN "User" owner ON owner."id" = v."ownerId"
      WHERE v."visibility" <> 'private'
    ) AS fresh
    WHERE fresh."id" = copy."videoId" AND ${inScope}
      AND (copy."title", copy."description", copy."tags", copy."channelTitle", copy."thumbnailUrl")
        IS DISTINCT FROM (fresh."title", fresh."description", fresh."tags", fresh."channelTitle", fresh."thumbnailUrl")`;
  const blanked = await tx.$executeRaw`
    UPDATE "ResearchExperimentVideo" AS copy
    SET "title" = '', "description" = '', "tags" = '', "channelTitle" = '', "thumbnailUrl" = ''
    WHERE ${inScope}
      AND NOT EXISTS (SELECT 1 FROM "Video" v WHERE v."id" = copy."videoId" AND v."visibility" <> 'private')
      AND (copy."title" <> '' OR copy."description" <> '' OR copy."tags" <> '' OR copy."channelTitle" <> ''
        OR copy."thumbnailUrl" <> '')`;
  return filled + blanked;
}

/** At most this many refused ids are named in the 400 message. */
const NAMED_REFUSALS = 5;

/**
 * A save may add platform videos only under the picker's rules (R5): a public
 * video, one of the study owner's own uploads that is not private, or an
 * unlisted video that a shared dataset already contains (its owner shared it:
 * copying that dataset must keep working). Rows the study already has are kept
 * whatever the video became (its copies follow the catalog). Locks every
 * platform video the save names FOR SHARE (in id order) until the save
 * commits, so a concurrent visibility change or deletion waits for the save
 * and then rewrites the copies the save wrote. Unknown, private and other
 * accounts' unshared unlisted videos are refused alike (no existence oracle).
 */
export async function assertPlatformVideosAllowed(
  tx: Prisma.TransactionClient,
  experimentId: string,
  ownerId: string,
  videos: ReadonlyArray<{ videoId: string; source: string }>,
): Promise<void> {
  const ids = Array.from(new Set(videos
    .filter((video) => isPlatformSource(video.source) && video.videoId !== PLATFORM_FEED_VIDEO_ID)
    .map((video) => video.videoId)));
  if (ids.length === 0) return;
  const catalog = await tx.$queryRaw<Array<{ id: string; ownerId: string; visibility: string }>>`
    SELECT "id", "ownerId", "visibility"::text AS "visibility" FROM "Video"
    WHERE "id" = ANY(${ids}::text[])
    ORDER BY "id"
    FOR SHARE`;
  const stored = await tx.researchExperimentVideo.findMany({
    where: { experimentId, videoId: { in: ids } },
    select: { videoId: true, source: true },
  });
  const kept = new Set(stored.filter((row) => isPlatformSource(row.source)).map((row) => row.videoId));
  const allowed = new Set(catalog
    .filter((video) => video.visibility === 'public' || (video.ownerId === ownerId && video.visibility !== 'private'))
    .map((video) => video.id));
  const unlistedElsewhere = catalog
    .filter((video) => video.visibility === 'unlisted' && !allowed.has(video.id))
    .map((video) => video.id);
  if (unlistedElsewhere.length > 0) {
    const shared = await tx.$queryRaw<Array<{ videoId: string }>>`
      SELECT DISTINCT v."videoId" FROM "ResearchExperimentVideo" v
      JOIN "ResearchExperiment" e ON e."id" = v."experimentId"
      WHERE e."shareData" = true AND e."status" = 'published' AND e."id" <> ${experimentId}
        AND v."videoId" = ANY(${unlistedElsewhere}::text[]) AND lower(btrim(v."source")) = 'platform'`;
    for (const row of shared) allowed.add(row.videoId);
  }
  const refused = ids.filter((id) => !kept.has(id) && !allowed.has(id));
  if (refused.length === 0) return;
  const named = refused.slice(0, NAMED_REFUSALS).join(', ');
  const more = refused.length > NAMED_REFUSALS ? ` and ${refused.length - NAMED_REFUSALS} more` : '';
  throw badRequest(
    `database.videos: A study can use public platform videos, your own unlisted uploads and videos of shared datasets only; not available: ${named}${more}`,
  );
}

/**
 * The stored `videoIds` of a `platform` study: one platform video id per line,
 * in order. Anything after a `|` (the builder's title label) is dropped, so a
 * video's title is never stored outside the catalog copies.
 */
export function platformSelectionIds(videoIds: string): string {
  return videoIds
    .split('\n')
    .map((line) => line.split('|', 1)[0]!.trim())
    .filter((id) => id && !id.startsWith('#'))
    .join('\n');
}
