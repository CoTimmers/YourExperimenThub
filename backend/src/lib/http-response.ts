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

export interface ExternalResponseReadOptions {
  /**
   * Response-like objects without a Web stream body (custom `fetch`
   * implementations, test doubles) cannot be read incrementally; by default
   * they are read through text()/json() and the limit is enforced after the
   * fact. Native fetch responses always stream. Set to `false` to treat such
   * objects as empty instead.
   */
  readNonStreamingBody?: boolean;
}

function isNonStreamingBody(response: Response, options: ExternalResponseReadOptions): boolean {
  return options.readNonStreamingBody !== false && responseBody(response) === null;
}

async function readNonStreamingText(
  response: Response,
  maxBytes: number,
  options: ExternalResponseReadOptions,
): Promise<string | null> {
  if (!isNonStreamingBody(response, options)) return null;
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
  options: ExternalResponseReadOptions = {},
): Promise<Uint8Array> {
  const limit = checkedLimit(maxBytes);
  const declaredBytes = declaredContentLength(response);
  if (declaredBytes !== null && declaredBytes > BigInt(limit)) {
    await cancelBody(response);
    throw new ExternalResponseTooLargeError(limit);
  }
  const body = responseBody(response);
  if (!body) {
    const text = await readNonStreamingText(response, limit, options);
    return text === null ? new Uint8Array() : new TextEncoder().encode(text);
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
  options: ExternalResponseReadOptions = {},
): Promise<string> {
  return new TextDecoder().decode(await readExternalResponseBytes(response, maxBytes, options));
}

export async function readExternalResponseJson<T>(
  response: Response,
  maxBytes = DEFAULT_EXTERNAL_RESPONSE_BODY_BYTES,
  options: ExternalResponseReadOptions = {},
): Promise<T> {
  const limit = checkedLimit(maxBytes);
  if (isNonStreamingBody(response, options)) {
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
  return JSON.parse(await readExternalResponseText(response, limit, options)) as T;
}

/**
 * Reads only a bounded diagnostic prefix and cancels the remaining body. Use
 * this for upstream error details where losing the tail is preferable to
 * allocating the complete response.
 */
export async function readExternalResponseTextPrefix(
  response: Response,
  maxBytes = DEFAULT_EXTERNAL_ERROR_BODY_BYTES,
  options: ExternalResponseReadOptions = {},
): Promise<string> {
  const limit = checkedLimit(maxBytes);
  const body = responseBody(response);
  if (!body) {
    // A non-streaming body cannot be truncated while reading; keep the prefix.
    const text = await readNonStreamingText(response, Number.MAX_SAFE_INTEGER, options);
    return text === null ? '' : new TextDecoder().decode(new TextEncoder().encode(text).subarray(0, limit));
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
