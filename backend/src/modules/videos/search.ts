import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';

// Search engine seam (ARCHITECTURE.md): a portable lower() LIKE scan today,
// swappable for pg_trgm/FTS later without touching the route. The query is a
// $queryRaw *tagged template* — every user value is a bound parameter, never
// string-concatenated SQL.

export type SearchSort = 'relevance' | 'date' | 'views';

// Search uses capped OFFSET pagination (API-CONTRACT.md): the opaque cursor
// carries the offset, and the window never exceeds this many rows.
export const MAX_SEARCH_OFFSET = 1000;

// LIKE wildcards in the user's query must match literally.
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export interface SearchResult {
  ids: string[]; // video ids in final display order
  hasMore: boolean;
}

export async function searchVideos(
  q: string,
  sort: SearchSort,
  limit: number,
  offset: number,
): Promise<SearchResult> {
  const pat = `%${escapeLike(q.toLowerCase())}%`;

  // Relevance: title (3) > tags (2) > description/channel (1); ties by recency.
  const orderBy =
    sort === 'date'
      ? Prisma.sql`v."publishedAt" DESC, v."id" DESC`
      : sort === 'views'
        ? Prisma.sql`v."viewCount" DESC, v."id" DESC`
        : Prisma.sql`"rank" DESC, v."publishedAt" DESC, v."id" DESC`;

  // Public videos only — unlisted/private never appear in search results.
  // Quoted identifiers work on both SQLite (dev) and PostgreSQL (prod).
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT
      v."id",
      CASE
        WHEN lower(v."title") LIKE ${pat} ESCAPE '\\' THEN 3
        WHEN lower(v."tags") LIKE ${pat} ESCAPE '\\' THEN 2
        ELSE 1
      END AS "rank"
    FROM "Video" v
    JOIN "User" u ON u."id" = v."ownerId"
    WHERE v."visibility" = 'public'
      AND (
        lower(v."title") LIKE ${pat} ESCAPE '\\'
        OR lower(v."tags") LIKE ${pat} ESCAPE '\\'
        OR lower(v."description") LIKE ${pat} ESCAPE '\\'
        OR lower(u."displayName") LIKE ${pat} ESCAPE '\\'
        OR lower(u."handle") LIKE ${pat} ESCAPE '\\'
      )
    ORDER BY ${orderBy}
    LIMIT ${limit + 1} OFFSET ${offset}
  `;

  const hasMore = rows.length > limit;
  return { ids: rows.slice(0, limit).map((r) => r.id), hasMore };
}
