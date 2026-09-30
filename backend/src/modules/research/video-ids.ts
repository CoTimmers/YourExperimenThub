import { z } from 'zod';

// The one form of a video id (API-CONTRACT.md "Video ids"): the `videoId` of a
// row of the study's video table. A YouTube video is its bare 11-character
// YouTube id (equal to the row's `sourceId`), a direct stream `direct:<url>`,
// a platform video its platform id; other researcher-imported ids are used
// verbatim. Every id a client sends — video rows, imported and runtime
// interactions, ranking candidates — is checked here at the input boundary
// and then stored and compared exactly as sent: the `youtube:<id>` form is
// refused with 400 VALIDATION, never rewritten. The synthetic runner and the
// recommender only ever see ids read from the video table.

/** A YouTube video id. */
export const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

const PREFIXED_YOUTUBE_ID = /^\s*youtube:/i;

export const PREFIXED_VIDEO_ID_MESSAGE =
  'Video ids are the study video ids: a YouTube video is its bare 11-character id, without a "youtube:" prefix';

export const YOUTUBE_VIDEO_ROW_MESSAGE =
  'A YouTube video row has its bare 11-character YouTube id as both videoId and sourceId';

/** The `youtube:<id>` form, which is not a video id. */
export function isPrefixedYouTubeId(value: string): boolean {
  return PREFIXED_YOUTUBE_ID.test(value);
}

/** A single video id field: `schema` plus the canonical-form check. */
export function videoIdField<T extends z.ZodString>(schema: T) {
  return schema.refine((value) => !isPrefixedYouTubeId(value), PREFIXED_VIDEO_ID_MESSAGE);
}

/** A `|`-separated list of video ids (`recommendedVideoIds`). */
export function videoIdListField(maxLength: number) {
  return z.string().max(maxLength).refine(
    (value) => !value.split('|').some(isPrefixedYouTubeId),
    PREFIXED_VIDEO_ID_MESSAGE,
  );
}

/** The stored form of a `|`-separated id list: trimmed ids, no empty entries. */
export function normalizeVideoIdList(value: string): string {
  return value
    .split('|')
    .map((videoId) => videoId.trim())
    .filter(Boolean)
    .join('|');
}

export const PLATFORM_VIDEO_ROW_MESSAGE =
  'A platform video row has the platform video id as both videoId and sourceId';

/** A row of a video hosted on this platform (`source: platform`, any case). */
export function isPlatformVideoSource(source: string): boolean {
  return source.trim().toLowerCase() === 'platform';
}

export function isYouTubeSource(source: string): boolean {
  return source.trim().toLowerCase() === 'youtube';
}

/** A YouTube video row names its video by the bare id, as `sourceId` does. */
export function isCanonicalYouTubeRow(row: { videoId: string; sourceId: string }): boolean {
  return YOUTUBE_VIDEO_ID_PATTERN.test(row.videoId) && row.sourceId === row.videoId;
}
