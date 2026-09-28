import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';

// Search engine seam (ARCHITECTURE.md): case-insensitive substring matching
// (ILIKE '%…%') backed by pg_trgm GIN indexes on every scanned column —
// Video.title, Video.description, video_tags_text(Video.tags) (the tags joined
// with commas, as the former text column stored them) and User.displayName /
// User.handle. The query is a $queryRaw *tagged template*: every user value is
// a bound parameter, never string-concatenated SQL.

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

/**
 * The search statement (exported so tests can EXPLAIN exactly what runs).
 * Relevance: title (3) > tags (2) > description/channel (1); ties by recency.
 */
export function searchVideosQuery(q: string, sort: SearchSort, limit: number, offset: number): Prisma.Sql {
  const pat = `%${escapeLike(q)}%`;
  const orderBy =
    sort === 'date'
      ? Prisma.sql`v."publishedAt" DESC, v."id" DESC`
      : sort === 'views'
        ? Prisma.sql`v."viewCount" DESC, v."id" DESC`
        : Prisma.sql`"rank" DESC, v."publishedAt" DESC, v."id" DESC`;

  // Public videos only — unlisted/private never appear in search results.
  // The video predicates and the channel predicates are separate UNION arms,
  // so each arm is one table's OR of indexed ILIKEs (a BitmapOr of trigram
  // index scans) instead of an OR spanning a join.
  // Identifiers are quoted: PostgreSQL folds unquoted names to lower case.
  return Prisma.sql`
    WITH "matches" AS (
      SELECT v."id"
      FROM "Video" v
      WHERE v."visibility" = 'public'
        AND (
          v."title" ILIKE ${pat} ESCAPE '\\'
          OR video_tags_text(v."tags") ILIKE ${pat} ESCAPE '\\'
          OR v."description" ILIKE ${pat} ESCAPE '\\'
        )
      UNION
      SELECT v."id"
      FROM "User" u
      JOIN "Video" v ON v."ownerId" = u."id"
      WHERE v."visibility" = 'public'
        AND (u."displayName" ILIKE ${pat} ESCAPE '\\' OR u."handle" ILIKE ${pat} ESCAPE '\\')
    )
    SELECT
      v."id",
      CASE
        WHEN v."title" ILIKE ${pat} ESCAPE '\\' THEN 3
        WHEN video_tags_text(v."tags") ILIKE ${pat} ESCAPE '\\' THEN 2
        ELSE 1
      END AS "rank"
    FROM "matches" m
    JOIN "Video" v ON v."id" = m."id"
    ORDER BY ${orderBy}
    LIMIT ${limit + 1} OFFSET ${offset}
  `;
}

export async function searchVideos(
  q: string,
  sort: SearchSort,
  limit: number,
  offset: number,
): Promise<SearchResult> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(searchVideosQuery(q, sort, limit, offset));
  const hasMore = rows.length > limit;
  return { ids: rows.slice(0, limit).map((r) => r.id), hasMore };
}
