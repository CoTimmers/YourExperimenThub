import { Prisma } from '@prisma/client';
import { config } from '../../config.js';
import { AppError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

// Search engine seam (ARCHITECTURE.md): case-insensitive substring matching
// (ILIKE '%…%') backed by pg_trgm GIN indexes on every scanned column —
// Video.title, Video.description, video_tags_text(Video.tags) (the tags joined
// with commas, so one query can span two adjacent tags) and User.displayName /
// User.handle. The query is a $queryRaw *tagged template*: every user value is
// a bound parameter, never string-concatenated SQL.
//
// Cost bounds (API-CONTRACT.md "Videos"):
//  - at least one word of SEARCH_MIN_LENGTH letters or digits: pg_trgm
//    extracts trigrams from the words of a LIKE pattern, and a pattern made of
//    shorter words ("a b", "a-b", "!!!") yields none (or only a padded one
//    that matches almost everything), so it would scan every video;
//  - every match branch keeps only the rows the requested page can need
//    (offset + limit + 1, at most 1 000 + 50 + 1), taken in the final sort
//    order, before the union is ranked and sorted — a very common term never
//    collects, re-ranks and sorts the whole catalog, and the planner can stop
//    an ordered index walk after a few dozen matches;
//  - the statement runs under SEARCH_TIMEOUT_MS (503 SEARCH_TIMEOUT beyond).

export type SearchSort = 'relevance' | 'date' | 'views';

export const SEARCH_MIN_LENGTH = 3;
/** `400 SEARCH_TERMS_TOO_SHORT`: the terms hold no word of SEARCH_MIN_LENGTH letters or digits. */
export const SEARCH_TERMS_TOO_SHORT = 'SEARCH_TERMS_TOO_SHORT';
export const SEARCH_TERMS_TOO_SHORT_MESSAGE =
  `Search terms need at least one word of ${SEARCH_MIN_LENGTH} or more letters or digits`;

const TRIGRAM_WORD = new RegExp(`[\\p{L}\\p{N}]{${SEARCH_MIN_LENGTH},}`, 'u');

/** True when the terms contain a word pg_trgm can index (SEARCH_MIN_LENGTH letters or digits in a row). */
export function hasTrigramWord(q: string): boolean {
  return TRIGRAM_WORD.test(q);
}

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
 *
 * One branch per relevance class (title, tags, description, channel), each
 * ordered by the final tie-break — `publishedAt DESC, id DESC` for relevance
 * and date, `viewCount DESC, id DESC` for views — and capped at
 * cap = offset + limit + 1, the end of the requested window (lookahead row
 * included). Why the capped union still yields the exact first `cap` rows of
 * the uncapped query, hence the same page: the final order sorts by
 * relevance class (relevance sort only), then by the branch order. Take the
 * row at position k ≤ cap of the uncapped result and the branch of its own
 * class that matched it (title, tags, or description/channel): that branch
 * holds only rows of the same or a higher class, and each of its rows that
 * comes first in branch order also precedes the row in the final order. So at
 * most k - 1 rows precede it in that branch and it survives the cap. The capped
 * union is therefore a subset of the uncapped result that contains its first
 * `cap` rows, so both agree on those rows (the union's other rows sort later).
 */
export function searchVideosQuery(q: string, sort: SearchSort, limit: number, offset: number): Prisma.Sql {
  const pat = `%${escapeLike(q)}%`;
  const cap = offset + limit + 1;
  const branchOrder =
    sort === 'views' ? Prisma.sql`v."viewCount" DESC, v."id" DESC` : Prisma.sql`v."publishedAt" DESC, v."id" DESC`;
  const orderBy =
    sort === 'date'
      ? Prisma.sql`v."publishedAt" DESC, v."id" DESC`
      : sort === 'views'
        ? Prisma.sql`v."viewCount" DESC, v."id" DESC`
        : Prisma.sql`"rank" DESC, v."publishedAt" DESC, v."id" DESC`;

  // Public videos only — unlisted/private never appear in search results.
  // Each branch is one table's indexed ILIKE (a trigram bitmap scan) or, for
  // a very common term, an ordered index walk that stops at the cap. The
  // channel branch matches channel names only: participant accounts have no
  // channel (their generated handle and neutral name are not searchable).
  // Identifiers are quoted: PostgreSQL folds unquoted names to lower case.
  return Prisma.sql`
    WITH "matches" AS (
      (SELECT v."id" FROM "Video" v
        WHERE v."visibility" = 'public' AND v."title" ILIKE ${pat} ESCAPE '\\'
        ORDER BY ${branchOrder} LIMIT ${cap})
      UNION
      (SELECT v."id" FROM "Video" v
        WHERE v."visibility" = 'public' AND video_tags_text(v."tags") ILIKE ${pat} ESCAPE '\\'
        ORDER BY ${branchOrder} LIMIT ${cap})
      UNION
      (SELECT v."id" FROM "Video" v
        WHERE v."visibility" = 'public' AND v."description" ILIKE ${pat} ESCAPE '\\'
        ORDER BY ${branchOrder} LIMIT ${cap})
      UNION
      (SELECT v."id" FROM "User" u
        JOIN "Video" v ON v."ownerId" = u."id"
        WHERE v."visibility" = 'public'
          AND u."accountType" <> 'participant'
          AND (u."displayName" ILIKE ${pat} ESCAPE '\\' OR u."handle" ILIKE ${pat} ESCAPE '\\')
        ORDER BY ${branchOrder} LIMIT ${cap})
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

/** SQLSTATE 57014 (query_canceled): the statement hit statement_timeout. */
function isStatementTimeout(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const meta = err.meta as { code?: unknown } | undefined;
  return meta?.code === '57014' || /statement timeout/i.test(err.message);
}

/**
 * Runs a search statement in its own transaction with two local settings
 * (`set_config(…, true)` = `SET LOCAL`, gone at COMMIT, never leaking to other
 * queries on the pooled connection):
 *  - `statement_timeout`: a pathological query is cancelled by PostgreSQL
 *    instead of holding a connection and a CPU (503 SEARCH_TIMEOUT);
 *  - `plan_cache_mode = force_custom_plan`: Prisma prepares and reuses the
 *    statement, and after five executions PostgreSQL may switch to a generic
 *    plan that cannot see the pattern. Selectivity decides between a trigram
 *    bitmap scan (rare term) and an ordered index walk that stops at the cap
 *    (common term); a generic plan picks one for all patterns and is up to
 *    50x slower for the other kind. Planning costs about a millisecond.
 */
export async function runSearchQuery<T>(statement: Prisma.Sql, timeoutMs: number): Promise<T[]> {
  try {
    const [, rows] = await prisma.$transaction([
      prisma.$queryRaw`
        SELECT set_config('statement_timeout', ${`${Math.max(1, Math.floor(timeoutMs))}ms`}, true),
               set_config('plan_cache_mode', 'force_custom_plan', true)
      `,
      prisma.$queryRaw<T[]>(statement),
    ]);
    return rows;
  } catch (err) {
    if (isStatementTimeout(err)) {
      throw new AppError(503, 'SEARCH_TIMEOUT', 'Search took too long; try a more specific query');
    }
    throw err;
  }
}

export async function searchVideos(
  q: string,
  sort: SearchSort,
  limit: number,
  offset: number,
): Promise<SearchResult> {
  const rows = await runSearchQuery<{ id: string }>(
    searchVideosQuery(q, sort, limit, offset),
    config.SEARCH_TIMEOUT_MS,
  );
  const hasMore = rows.length > limit;
  return { ids: rows.slice(0, limit).map((r) => r.id), hasMore };
}
