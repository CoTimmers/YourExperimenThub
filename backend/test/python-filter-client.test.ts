import { describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import {
  MAX_EXPERIMENT_RANK_INTERACTIONS,
  MAX_PYTHON_FILTER_CODE_LENGTH,
  MAX_PYTHON_REQUEST_BODY_BYTES,
  MAX_PYTHON_RESPONSE_BODY_BYTES,
  PythonRecommenderClientError,
  newestSerialized,
  newestSerializedWithin,
  rankExperimentWithPython,
  serializeInteractions,
  validatePythonFilter,
  type PythonExperimentInteraction,
  type RankingHistory,
} from '../src/modules/research/python-filter-client.js';

function interaction(userId: string, videoId: string, metadata = ''): PythonExperimentInteraction {
  return { userId, videoId, eventType: 'like', rating: '', liked: 'true', watchTimeMs: '', createdAt: '2026-01-01T00:00:00Z', metadata };
}

function history(own: PythonExperimentInteraction[] = [], dataset: PythonExperimentInteraction[] = []) {
  const loadDataset = vi.fn(async () => serializeInteractions(dataset));
  const value: RankingHistory = { datasetKey: 'experiment-1:7', own: serializeInteractions(own), loadDataset };
  return { value, loadDataset };
}

const ONE_CANDIDATE = [{
  videoId: 'video-1',
  title: 'One',
  description: '',
  tags: [],
  providerId: 'provider',
  publishedAt: '',
  viewCount: 1,
  likeCount: 0,
  dislikeCount: 0,
  commentCount: 0,
  position: 1,
  hasEngagementData: true,
}];

const RANK_HEAD = {
  tenantId: 'researcher-1',
  experimentId: 'experiment-1',
  participantId: 'participant-1',
  algorithmId: 'popularity',
  limit: 1,
  preFilterMethods: [],
  postFilterMethods: [],
  customAlgorithm: null,
  customPreFilter: null,
  customPostFilter: null,
  candidates: ONE_CANDIDATE,
};

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Python filter service client', () => {
  it('validates Python source and bounded preview samples', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      valid: true,
      results: [{ id: 'sample-1', value: true }],
    }));

    const result = await validatePythonFilter({
      stage: 'pre',
      source: 'def pre_filter(candidate, context):\n    return True',
      samples: [{ id: 'sample-1', candidate: { videoId: 'video-1' }, context: { seen: false } }],
    }, {
      baseUrl: 'http://python.internal:7010',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result).toEqual({ valid: true, results: [{ id: 'sample-1', value: true }] });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('http://python.internal:7010/filters/validate');
    expect(JSON.parse(String(init?.body))).toMatchObject({ stage: 'pre', samples: [{ id: 'sample-1' }] });
  });

  it('validates researcher-defined algorithm scorers as finite numeric components', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      valid: true,
      results: [{ id: 'sample-1', value: 0.75 }],
    }));

    const result = await validatePythonFilter({
      stage: 'algorithm',
      source: 'def score_candidate(candidate, context):\n    return candidate["popularity"]',
      samples: [{ id: 'sample-1', candidate: { popularity: 0.75 }, context: {} }],
    }, {
      baseUrl: 'http://python.internal:7010',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result).toEqual({ valid: true, results: [{ id: 'sample-1', value: 0.75 }] });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({
      stage: 'algorithm',
      samples: [{ id: 'sample-1' }],
    });
  });

  it('rejects malformed or over-broad validation responses', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ valid: true, source: 'must-not-be-returned' }));
    await expect(validatePythonFilter({
      stage: 'pre',
      source: 'def pre_filter(candidate, context):\n    return True',
      samples: [],
    }, {
      baseUrl: 'http://python.internal:7010',
      fetchImpl: fetchImpl as typeof fetch,
    })).rejects.toMatchObject<Partial<PythonRecommenderClientError>>({ kind: 'invalid-response' });
  });

  it('rejects oversized Python responses before parsing, including error bodies', async () => {
    const fetchImpl = vi.fn(async () => new Response(
      'x'.repeat(MAX_PYTHON_RESPONSE_BODY_BYTES + 1),
      { status: 503, headers: { 'Content-Type': 'application/json' } },
    ));

    await expect(validatePythonFilter({
      stage: 'pre',
      source: 'def pre_filter(candidate, context):\n    return True',
      samples: [],
    }, {
      baseUrl: 'http://python.internal:7010',
      fetchImpl: fetchImpl as typeof fetch,
    })).rejects.toMatchObject<Partial<PythonRecommenderClientError>>({ kind: 'invalid-response' });
  });

  it('enforces the Python source cap before making a request', async () => {
    const fetchImpl = vi.fn();
    await expect(validatePythonFilter({
      stage: 'post',
      source: 'x'.repeat(MAX_PYTHON_FILTER_CODE_LENGTH + 1),
      samples: [],
    }, {
      baseUrl: 'http://python.internal:7010',
      fetchImpl: fetchImpl as typeof fetch,
    })).rejects.toThrow(/too_big|at most|characters/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('calls the experiment ranking endpoint and validates finite ranked items', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      items: [{ videoId: 'video-2', score: 0.9 }, { videoId: 'video-1', score: 0.4 }],
      warnings: [],
    }));
    const result = await rankExperimentWithPython({
      tenantId: 'researcher-1',
      experimentId: 'experiment-1',
      participantId: 'participant-1',
      algorithmId: 'popularity',
      limit: 2,
      preFilterMethods: [],
      postFilterMethods: [],
      customAlgorithm: null,
      customPreFilter: null,
      customPostFilter: null,
      candidates: [
        {
          videoId: 'video-1',
          title: 'One',
          description: '',
          tags: [],
          providerId: 'provider',
          publishedAt: '',
          viewCount: 1,
          likeCount: 0,
          dislikeCount: 0,
          commentCount: 0,
          position: 1,
          hasEngagementData: true,
        },
        {
          videoId: 'video-2',
          title: 'Two',
          description: '',
          tags: [],
          providerId: 'provider',
          publishedAt: '',
          viewCount: 2,
          likeCount: 0,
          dislikeCount: 0,
          commentCount: 0,
          position: 2,
          hasEngagementData: true,
        },
      ],
    }, history().value, {
      baseUrl: 'http://python.internal:7010',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.items.map((item) => item.videoId)).toEqual(['video-2', 'video-1']);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://python.internal:7010/recommendations/experiment');
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ customAlgorithm: null });
  });

  it('sends only the dataset key and the participant\'s own rows while the recommender holds the dataset', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ items: [{ videoId: 'video-1', score: 1 }] }));
    const { value, loadDataset } = history([interaction('participant-1', 'video-1')], [interaction('imported', 'video-1')]);
    await rankExperimentWithPython(RANK_HEAD, value, { baseUrl: 'http://python.internal:7010', fetchImpl: fetchImpl as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(loadDataset).not.toHaveBeenCalled();
    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body.datasetKey).toBe('experiment-1:7');
    expect(body.ownInteractions).toEqual([interaction('participant-1', 'video-1')]);
    expect(body).not.toHaveProperty('datasetInteractions');
    expect(body).not.toHaveProperty('interactions');
  });

  it('resends once with the imported history after 409 DATASET_COLD', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'DATASET_COLD', message: 'not cached' } }, 409))
      .mockResolvedValueOnce(jsonResponse({ items: [{ videoId: 'video-1', score: 1 }] }));
    const imported = [interaction('a', 'video-1'), interaction('b', 'video-1')];
    const { value, loadDataset } = history([interaction('participant-1', 'video-1')], imported);
    const result = await rankExperimentWithPython(RANK_HEAD, value, { baseUrl: 'http://python.internal:7010', fetchImpl: fetchImpl as typeof fetch });
    expect(result.items).toEqual([{ videoId: 'video-1', score: 1 }]);
    expect(loadDataset).toHaveBeenCalledOnce();
    const resent = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(resent).toMatchObject({ datasetKey: 'experiment-1:7', datasetInteractions: imported, ownInteractions: [interaction('participant-1', 'video-1')] });
    expect(resent).not.toHaveProperty('datasetPartial');
  });

  it('gives up after a second DATASET_COLD instead of looping', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { code: 'DATASET_COLD', message: 'not cached' } }, 409));
    await expect(rankExperimentWithPython(RANK_HEAD, history().value, {
      baseUrl: 'http://python.internal:7010',
      fetchImpl: fetchImpl as typeof fetch,
    })).rejects.toMatchObject<Partial<PythonRecommenderClientError>>({ kind: 'unavailable' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('sends only the imported rows it needs, uncached, when the full history would exceed the payload limit', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'DATASET_COLD', message: 'not cached' } }, 409))
      .mockResolvedValueOnce(jsonResponse({ items: [] }));
    // ~9 MB of imported rows plus 24 500 own rows (~3.7 MB): only the 500
    // newest imported rows are used beside them.
    const bulky = Array.from({ length: 2_000 }, (_, index) => interaction(`u${index}`, 'video-1', 'm'.repeat(4_500)));
    const own = Array.from({ length: MAX_EXPERIMENT_RANK_INTERACTIONS - 500 }, () => interaction('participant-1', 'video-1'));
    const { value } = history(own, bulky);
    await rankExperimentWithPython(RANK_HEAD, value, { baseUrl: 'http://python.internal:7010', fetchImpl: fetchImpl as typeof fetch });
    const body = String(fetchImpl.mock.calls[1]?.[1]?.body);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(MAX_PYTHON_REQUEST_BODY_BYTES);
    const resent = JSON.parse(body) as { datasetInteractions: PythonExperimentInteraction[]; datasetPartial: boolean };
    expect(resent.datasetPartial).toBe(true);
    expect(resent.datasetInteractions.map((row) => row.userId)).toEqual(bulky.slice(-500).map((row) => row.userId));
  });

  it('trims a partial dataset by serialized bytes, not by rows, so the resend always fits (REVIEW-1)', async () => {
    // 25 000 imported rows (the row cap) with 200-character metadata: ~9.5 MB,
    // over the 8 MiB limit although no row count is exceeded. Trimming by
    // rows alone used to resend all of it and fail with invalid-request.
    const rows = Array.from({ length: MAX_EXPERIMENT_RANK_INTERACTIONS }, (_, index) =>
      interaction(`imported-user-${index}`, `video-${index % 300}`, JSON.stringify({ note: 'x'.repeat(200) })));
    for (const [label, dataset, own] of [
      ['ascii metadata, no own rows', rows, [] as PythonExperimentInteraction[]],
      // 3 UTF-8 bytes per character: a character count would overshoot.
      ['multibyte metadata', rows.slice(0, 6_000).map((row) => ({ ...row, metadata: '\u20ac'.repeat(1_000) })), []],
      ['own rows take most of the budget', rows, Array.from({ length: 1_000 }, () => interaction('participant-1', 'video-1', 'o'.repeat(6_000)))],
    ] as const) {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse({ error: { code: 'DATASET_COLD', message: 'not cached' } }, 409))
        .mockResolvedValueOnce(jsonResponse({ items: [] }));
      const { value } = history([...own], [...dataset]);
      await rankExperimentWithPython(RANK_HEAD, value, { baseUrl: 'http://python.internal:7010', fetchImpl: fetchImpl as typeof fetch });
      const body = String(fetchImpl.mock.calls[1]?.[1]?.body);
      expect(Buffer.byteLength(body, 'utf8'), label).toBeLessThanOrEqual(MAX_PYTHON_REQUEST_BODY_BYTES);
      const resent = JSON.parse(body) as { datasetInteractions: PythonExperimentInteraction[]; datasetPartial: boolean; ownInteractions: unknown[] };
      expect(resent.datasetPartial, label).toBe(true);
      expect(resent.ownInteractions, label).toHaveLength(own.length);
      // The newest imported rows, as many as fit (it nearly fills the limit).
      const sent = resent.datasetInteractions.map((row) => row.userId);
      expect(sent.length, label).toBeGreaterThan(0);
      expect(sent, label).toEqual(dataset.slice(-sent.length).map((row) => row.userId));
      expect(Buffer.byteLength(body, 'utf8'), label).toBeGreaterThan(MAX_PYTHON_REQUEST_BODY_BYTES - 20_000);
    }
  });

  it('keeps the newest rows that fit a byte budget', () => {
    const rows = serializeInteractions([interaction('a', 'v1', 'x'.repeat(100)), interaction('b', 'v2', '\u20ac'.repeat(100)), interaction('c', 'v3')]);
    const size = (row: PythonExperimentInteraction) => Buffer.byteLength(JSON.stringify(row), 'utf8');
    const [a, b, c] = [interaction('a', 'v1', 'x'.repeat(100)), interaction('b', 'v2', '\u20ac'.repeat(100)), interaction('c', 'v3')];
    expect(newestSerializedWithin(rows, 3, size(c)).count).toBe(1);
    expect(newestSerializedWithin(rows, 3, size(c) + size(b)).count).toBe(1); // the comma needs one more byte
    expect(newestSerializedWithin(rows, 3, size(c) + size(b) + 1).count).toBe(2);
    expect(newestSerializedWithin(rows, 3, size(a) + size(b) + size(c) + 2)).toBe(rows);
    expect(newestSerializedWithin(rows, 1, 1_000_000).count).toBe(1);
    expect(newestSerializedWithin(rows, 3, 0).count).toBe(0);
  });

  it('slices the newest serialized rows by offset', () => {
    const rows = serializeInteractions([interaction('a', 'v1'), interaction('b', 'v2'), interaction('c', 'v3')]);
    const newest = newestSerialized(rows, 2);
    expect(JSON.parse(`[${newest.json}]`).map((row: PythonExperimentInteraction) => row.userId)).toEqual(['b', 'c']);
    expect(newestSerialized(newest, 1).json).toBe(JSON.stringify(interaction('c', 'v3')));
    expect(newestSerialized(rows, 0)).toEqual({ json: '', count: 0, offsets: [] });
    expect(newestSerialized(rows, 9)).toBe(rows);
  });

  it('forwards bounded custom algorithm source to the experiment ranking endpoint', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ items: [{ videoId: 'video-1', score: 0.5 }] }));
    const source = 'def score_candidate(candidate, context):\n    return 0.5';

    await rankExperimentWithPython({
      tenantId: 'researcher-1',
      experimentId: 'experiment-1',
      participantId: 'participant-1',
      algorithmId: 'researcher-score',
      limit: 1,
      preFilterMethods: [],
      postFilterMethods: [],
      customAlgorithm: { name: 'researcher-score', source },
      customPreFilter: null,
      customPostFilter: null,
      candidates: [{
        videoId: 'video-1',
        title: 'One',
        description: '',
        tags: [],
        providerId: 'provider',
        publishedAt: '',
        viewCount: 1,
        likeCount: 0,
        dislikeCount: 0,
        commentCount: 0,
        position: 1,
        hasEngagementData: true,
      }],
    }, history().value, {
      baseUrl: 'http://python.internal:7010',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({
      algorithmId: 'researcher-score',
      customAlgorithm: { name: 'researcher-score', source },
    });
  });

  it('applies the RESEARCH_PYTHON_TIMEOUT_MS default of 15000 when no override is given', async () => {
    // Research calls run researcher Python in the sandbox, so they get their
    // own budget instead of the fast-fail RECOMMENDER_TIMEOUT_MS feed deadline.
    expect(config.RESEARCH_PYTHON_TIMEOUT_MS).toBe(15_000);

    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const fetchImpl = vi.fn(async () => jsonResponse({ valid: true }));
    try {
      await validatePythonFilter({
        stage: 'pre',
        source: 'def pre_filter(candidate, context):\n    return True',
        samples: [],
      }, {
        baseUrl: 'http://python.internal:7010',
        fetchImpl: fetchImpl as typeof fetch,
      });
      expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === 15_000)).toBe(true);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('reports an unconfigured service without attempting a request', async () => {
    const fetchImpl = vi.fn();
    await expect(validatePythonFilter({
      stage: 'pre',
      source: 'def pre_filter(candidate, context):\n    return True',
      samples: [],
    }, {
      baseUrl: '',
      fetchImpl: fetchImpl as typeof fetch,
    })).rejects.toMatchObject<Partial<PythonRecommenderClientError>>({ kind: 'not-configured' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
