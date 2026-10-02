import { afterEach, describe, expect, it, vi } from 'vitest';
import { ByteLruCache } from '../src/modules/research/lru-cache.js';
import { deterministicSample, sampleHash } from '../src/modules/research/participant-ranking.js';

// The per-replica caches of the hot paths (REVIEW-1 risk 8): bounded, single
// flight, and — for values that change without a new experiment version —
// expiring after a TTL.

describe('ByteLruCache', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads once for concurrent misses and evicts by entries and bytes', async () => {
    const cache = new ByteLruCache<string>(2, 10, (value) => value.length);
    let loads = 0;
    const load = async () => {
      loads += 1;
      return 'abc';
    };
    expect(await Promise.all([cache.getOrLoad('a', load), cache.getOrLoad('a', load)])).toEqual(['abc', 'abc']);
    expect(loads).toBe(1);
    cache.set('b', 'defg');
    cache.set('c', 'hi');
    expect(cache.get('a')).toBeUndefined();
    expect(cache.stats()).toEqual({ entries: 2, bytes: 6 });
    cache.set('huge', 'x'.repeat(11));
    expect(cache.get('huge')).toBeUndefined();
  });

  it('treats an entry older than its TTL as a miss', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00.000Z') });
    const cache = new ByteLruCache<number>(10, 1_000, () => 8, 5_000);
    let loads = 0;
    const load = async () => {
      loads += 1;
      return loads;
    };
    expect(await cache.getOrLoad('k', load)).toBe(1);
    vi.advanceTimersByTime(4_999);
    expect(await cache.getOrLoad('k', load)).toBe(1);
    vi.advanceTimersByTime(1);
    expect(await cache.getOrLoad('k', load)).toBe(2);
    expect(loads).toBe(2);
  });
});

describe('deterministic candidate sample', () => {
  it('is stable per seed, differs across seeds and keeps the pool order', () => {
    const items = Array.from({ length: 2_000 }, (_, index) => ({ videoId: `video-${index}` }));
    const first = deterministicSample(items, 500, 'participant-1\u0000');
    expect(first).toHaveLength(500);
    expect(deterministicSample(items, 500, 'participant-1\u0000')).toEqual(first);
    const other = deterministicSample(items, 500, 'participant-2\u0000');
    expect(other).not.toEqual(first);
    const positions = first.map((item) => Number(item.videoId.slice(6)));
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    // Roughly uniform: each quarter of the pool gets a fair share.
    for (let quarter = 0; quarter < 4; quarter += 1) {
      const share = positions.filter((position) => Math.floor(position / 500) === quarter).length;
      expect(share).toBeGreaterThan(90);
      expect(share).toBeLessThan(160);
    }
    expect(sampleHash('a')).not.toBe(sampleHash('b'));
    expect(Number.isSafeInteger(sampleHash('video-1', 123))).toBe(true);
  });
});
