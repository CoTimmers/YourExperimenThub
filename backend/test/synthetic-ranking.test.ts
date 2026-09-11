import { describe, expect, it } from 'vitest';
import { stableSyntheticVideoOrder } from '../src/modules/research/synthetic-ranking.js';

describe('synthetic training order', () => {
  it('gives each synthetic training run a stable video order', () => {
    const videos = [
      { videoId: 'a' },
      { videoId: 'b' },
      { videoId: 'c' },
      { videoId: 'd' },
    ];
    expect(stableSyntheticVideoOrder(videos, 'same-seed'))
      .toEqual(stableSyntheticVideoOrder(videos, 'same-seed'));
    expect(stableSyntheticVideoOrder(videos, 'same-seed')).toHaveLength(videos.length);
    expect(videos.map((video) => video.videoId)).toEqual(['a', 'b', 'c', 'd']);
  });
});
