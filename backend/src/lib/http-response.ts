export const DEFAULT_EXTERNAL_RESPONSE_BODY_BYTES = 2 * 1024 * 1024;
export const DEFAULT_EXTERNAL_ERROR_BODY_BYTES = 64 * 1024;

export class ExternalResponseTooLargeError extends Error {
  constructor(public readonly maxBytes: number) {
    super(`External response body exceeds the ${maxBytes}-byte limit`);
    this.name = 'ExternalResponseTooLargeError';
  }
}

function checkedLimit(maxBytes: number): number {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError('The external response byte limit must be a positive safe integer');
  }
  return maxBytes;
}

async function cancelBody(response: Response): Promise<void> {
  await (response as Partial<Response>).body?.cancel().catch(() => undefined);
}

function declaredContentLength(response: Response): bigint | null {
  const value = (response as Partial<Response>).headers?.get?.('content-length')?.trim();
  if (!value || !/^\d+$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function responseBody(response: Response): ReadableStream<Uint8Array> | null {
  const body = (response as Partial<Response>).body;
  return body && typeof body.getReader === 'function' ? body : null;
}

function isNonStreamingTestDouble(response: Response): boolean {
  return process.env.NODE_ENV === 'test'
    && typeof Response !== 'undefined'
    && !(response instanceof Response)
    && responseBody(response) === null;
}

async function readTestDoubleText(response: Response, maxBytes: number): Promise<string | null> {
  if (!isNonStreamingTestDouble(response)) return null;
  const readText = (response as Partial<Response>).text;
  if (typeof readText !== 'function') return null;
  const text = await readText.call(response);
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new ExternalResponseTooLargeError(maxBytes);
  }
  return text;
}

function combineChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Reads an external response without allowing an untrusted peer to force an
 * unbounded body allocation. Both the declared and streamed byte counts are
 * checked because Content-Length can be absent or inaccurate.
 */
export async function readExternalResponseBytes(
  response: Response,
  maxBytes = DEFAULT_EXTERNAL_RESPONSE_BODY_BYTES,
): Promise<Uint8Array> {
  const limit = checkedLimit(maxBytes);
  const declaredBytes = declaredContentLength(response);
  if (declaredBytes !== null && declaredBytes > BigInt(limit)) {
    await cancelBody(response);
    throw new ExternalResponseTooLargeError(limit);
  }
  const body = responseBody(response);
  if (!body) {
    // Vitest clients inject small Response-like doubles without Web streams.
    // Native fetch responses never enter this branch, so production reads
    // remain bounded before the complete body is allocated.
    const testDoubleText = await readTestDoubleText(response, limit);
    return testDoubleText === null ? new Uint8Array() : new TextEncoder().encode(testDoubleText);
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > limit) {
        await reader.cancel().catch(() => undefined);
        throw new ExternalResponseTooLargeError(limit);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return combineChunks(chunks, totalBytes);
}

export async function readExternalResponseText(
  response: Response,
  maxBytes = DEFAULT_EXTERNAL_RESPONSE_BODY_BYTES,
): Promise<string> {
  return new TextDecoder().decode(await readExternalResponseBytes(response, maxBytes));
}

export async function readExternalResponseJson<T>(
  response: Response,
  maxBytes = DEFAULT_EXTERNAL_RESPONSE_BODY_BYTES,
): Promise<T> {
  const limit = checkedLimit(maxBytes);
  if (isNonStreamingTestDouble(response)) {
    const readJson = (response as Partial<Response>).json;
    if (typeof readJson === 'function') {
      const value = await readJson.call(response) as T;
      const serialized = JSON.stringify(value);
      if (new TextEncoder().encode(serialized).byteLength > limit) {
        throw new ExternalResponseTooLargeError(limit);
      }
      return value;
    }
  }
  return JSON.parse(await readExternalResponseText(response, limit)) as T;
}

/**
 * Reads only a bounded diagnostic prefix and cancels the remaining body. Use
 * this for upstream error details where losing the tail is preferable to
 * allocating the complete response.
 */
export async function readExternalResponseTextPrefix(
  response: Response,
  maxBytes = DEFAULT_EXTERNAL_ERROR_BODY_BYTES,
): Promise<string> {
  const limit = checkedLimit(maxBytes);
  const body = responseBody(response);
  if (!body) {
    const testDoubleText = await readTestDoubleText(response, limit);
    return testDoubleText ?? '';
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (totalBytes < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = limit - totalBytes;
      const chunk = value.byteLength <= remaining ? value : value.subarray(0, remaining);
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
      if (value.byteLength > remaining || totalBytes === limit) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  return new TextDecoder().decode(combineChunks(chunks, totalBytes));
}
