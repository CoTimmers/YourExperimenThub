import { describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import {
  MAX_PYTHON_FILTER_CODE_LENGTH,
  MAX_PYTHON_RESPONSE_BODY_BYTES,
  PythonRecommenderClientError,
  rankExperimentWithPython,
  validatePythonFilter,
} from '../src/modules/research/python-filter-client.js';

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
      interactions: [],
    }, {
      baseUrl: 'http://python.internal:7010',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.items.map((item) => item.videoId)).toEqual(['video-2', 'video-1']);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://python.internal:7010/recommendations/experiment');
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ customAlgorithm: null });
  });

  it('forwards bounded custom algorithm source to the experiment ranking endpoint', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ items: [{ videoId: 'video-1', score: 0.5 }] }));
    const source = 'def score_candidate(candidate, context):\n    return 0.5';

    await rankExperimentWithPython({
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
      interactions: [],
    }, {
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
