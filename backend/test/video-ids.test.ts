import { describe, expect, it } from 'vitest';
import {
  SyncInteractionRowSchema,
  ParticipantExperimentRankSchema,
  SyncVideoRowSchema,
} from '../src/modules/research/schemas.js';
import { configuredVideos, youtubeId } from '../src/modules/research/synthetic-preconditions.js';
import {
  PLATFORM_VIDEO_ROW_MESSAGE,
  PREFIXED_VIDEO_ID_MESSAGE,
  YOUTUBE_VIDEO_ROW_MESSAGE,
  isPrefixedYouTubeId,
  normalizeVideoIdList,
} from '../src/modules/research/video-ids.js';
import { interactionRow, syncInteraction, syncVideo, videoRow } from './helpers/research.js';

// One canonical video id (API-CONTRACT.md "Video ids"): the study video row's
// id, a YouTube video being its bare 11-character id. The `youtube:<id>` form
// is refused at every input, never rewritten.

const YT = 'dQw4w9WgXcQ';
const YT2 = 'M7lc1UVf-VE';

function youtubeRow(videoId: string, overrides: Record<string, unknown> = {}) {
  return videoRow('exp-1', videoId, { source: 'youtube', sourceId: videoId, url: `https://www.youtube.com/watch?v=${videoId}`, ...overrides });
}

function issues(result: { success: boolean; error?: { issues: Array<{ path: Array<string | number>; message: string }> } }) {
  return (result.error?.issues ?? []).map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

describe('canonical video ids', () => {
  it('recognizes the youtube: form in any case, with surrounding blanks', () => {
    expect(isPrefixedYouTubeId(`youtube:${YT}`)).toBe(true);
    expect(isPrefixedYouTubeId(` YouTube:${YT}`)).toBe(true);
    expect(isPrefixedYouTubeId(YT)).toBe(false);
    expect(isPrefixedYouTubeId('direct:https://cdn.test/v.mp4')).toBe(false);
    expect(isPrefixedYouTubeId('item-youtube:1')).toBe(false);
  });

  it('keeps list ids as they are, only dropping blanks', () => {
    expect(normalizeVideoIdList(` ${YT} | video-2 || `)).toBe(`${YT}|video-2`);
    expect(normalizeVideoIdList('')).toBe('');
  });

  it('accepts canonical video rows and refuses prefixed or mismatched YouTube rows', () => {
    expect(SyncVideoRowSchema.safeParse(syncVideo(youtubeRow(YT))).success).toBe(true);
    expect(SyncVideoRowSchema.safeParse(syncVideo(videoRow('exp-1', 'platform-video-1', { source: 'platform', sourceId: 'platform-video-1' }))).success).toBe(true);
    // A platform row names its video once: availability, enrichment and the
    // catalog copies all key it by videoId, so sourceId must be the same id.
    for (const source of ['platform', ' Platform ']) {
      expect(issues(SyncVideoRowSchema.safeParse(syncVideo(videoRow('exp-1', 'platform-video-1', { source, sourceId: 'platform-video-2' })))))
        .toEqual([`sourceId: ${PLATFORM_VIDEO_ROW_MESSAGE}`]);
    }

    expect(issues(SyncVideoRowSchema.safeParse(syncVideo(youtubeRow(`youtube:${YT}`, { sourceId: YT })))))
      .toContain(`videoId: ${PREFIXED_VIDEO_ID_MESSAGE}`);
    // A YouTube row is named by its bare id, which is also its sourceId.
    for (const row of [
      youtubeRow(YT, { sourceId: `https://youtu.be/${YT}` }),
      youtubeRow('not-a-youtube-id'),
      youtubeRow(YT, { source: ' YouTube ', sourceId: YT2 }),
    ]) {
      expect(issues(SyncVideoRowSchema.safeParse(syncVideo(row)))).toEqual([`videoId: ${YOUTUBE_VIDEO_ROW_MESSAGE}`]);
    }
    // A prefixed id is refused whatever the row's source.
    expect(SyncVideoRowSchema.safeParse(syncVideo(videoRow('exp-1', `youtube:${YT}`))).success).toBe(false);
  });

  it('refuses the youtube: form in interaction rows and ranking requests', () => {
    expect(SyncInteractionRowSchema.safeParse(syncInteraction(interactionRow('exp-1', 'p-1', { videoId: YT, recommendedVideoIds: `${YT}|${YT2}` }))).success)
      .toBe(true);
    expect(issues(SyncInteractionRowSchema.safeParse(syncInteraction(interactionRow('exp-1', 'p-1', { videoId: `youtube:${YT}` })))))
      .toEqual([`videoId: ${PREFIXED_VIDEO_ID_MESSAGE}`]);
    expect(issues(SyncInteractionRowSchema.safeParse(syncInteraction(interactionRow('exp-1', 'p-1', { recommendedVideoIds: `${YT}| youtube:${YT2}` })))))
      .toEqual([`recommendedVideoIds: ${PREFIXED_VIDEO_ID_MESSAGE}`]);

    expect(ParticipantExperimentRankSchema.safeParse({ participantId: 'p-1', limit: 5, candidateIds: [YT], sourceVideoId: YT2 }).success)
      .toBe(true);
    expect(issues(ParticipantExperimentRankSchema.safeParse({ participantId: 'p-1', limit: 5, candidateIds: [YT, `youtube:${YT2}`] })))
      .toEqual([`candidateIds.1: ${PREFIXED_VIDEO_ID_MESSAGE}`]);
    expect(issues(ParticipantExperimentRankSchema.safeParse({ participantId: 'p-1', limit: 5, sourceVideoId: `youtube:${YT}` })))
      .toEqual([`sourceVideoId: ${PREFIXED_VIDEO_ID_MESSAGE}`]);
  });

  it('resolves researcher-typed training and warm-up lists to the canonical rows only', () => {
    expect(youtubeId(`https://www.youtube.com/watch?v=${YT}`)).toBe(YT);
    expect(youtubeId(`https://youtu.be/${YT2}`)).toBe(YT2);
    expect(youtubeId(`https://www.youtube.com/shorts/${YT}`)).toBe(YT);
    expect(youtubeId('https://www.youtube.com/watch?v=short')).toBeNull();
    expect(youtubeId(`youtube:${YT}`)).toBeNull();

    const direct = videoRow('exp-1', 'direct:https://cdn.test/a.mp4', { source: 'directUrl', sourceId: 'https://cdn.test/a.mp4' });
    const rows = [youtubeRow(YT), youtubeRow(YT2), direct];
    const selected = configuredVideos(rows, [
      `https://youtu.be/${YT2}`,
      `youtube:${YT}`,
      'https://cdn.test/a.mp4',
      YT,
      YT,
    ].join('\n'));
    expect(selected.map((video) => video.videoId)).toEqual([YT2, 'direct:https://cdn.test/a.mp4', YT]);
  });
});
