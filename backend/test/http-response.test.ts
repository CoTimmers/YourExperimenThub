import { describe, expect, it, vi } from 'vitest';
import {
  ExternalResponseTooLargeError,
  readExternalResponseJson,
  readExternalResponseText,
  readExternalResponseTextPrefix,
} from '../src/lib/http-response.js';

function chunkedResponse(chunks: string[], onCancel?: () => void): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
    cancel: onCancel,
  }));
}

describe('bounded external HTTP response reader', () => {
  it('parses a streamed JSON response within the byte limit', async () => {
    const response = chunkedResponse(['{"items":', '[1,2,3]}']);

    await expect(readExternalResponseJson<{ items: number[] }>(response, 64)).resolves.toEqual({
      items: [1, 2, 3],
    });
  });

  it('rejects a declared oversized response before reading it', async () => {
    const cancelled = vi.fn();
    const response = new Response(new ReadableStream<Uint8Array>({ cancel: cancelled }), {
      headers: { 'Content-Length': '900719925474099999999' },
    });

    await expect(readExternalResponseText(response, 16)).rejects.toEqual(
      expect.objectContaining<Partial<ExternalResponseTooLargeError>>({
        name: 'ExternalResponseTooLargeError',
        maxBytes: 16,
      }),
    );
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('rejects a streamed response that exceeds the limit without Content-Length', async () => {
    const cancelled = vi.fn();
    const encoder = new TextEncoder();
    const chunks = ['1234', '5678', '9'];
    let index = 0;
    const response = new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(encoder.encode(chunks[index++]!));
      },
      cancel: cancelled,
    }));

    await expect(readExternalResponseText(response, 8)).rejects.toBeInstanceOf(ExternalResponseTooLargeError);
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('counts UTF-8 bytes rather than JavaScript characters', async () => {
    await expect(readExternalResponseText(new Response('éé'), 3)).rejects.toBeInstanceOf(
      ExternalResponseTooLargeError,
    );
    await expect(readExternalResponseText(new Response('éé'), 4)).resolves.toBe('éé');
  });

  it('returns a bounded diagnostic prefix and cancels the unread tail', async () => {
    const cancelled = vi.fn();
    const response = chunkedResponse(['abcd', 'efgh', 'ignored'], cancelled);

    await expect(readExternalResponseTextPrefix(response, 6)).resolves.toBe('abcdef');
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('rejects invalid limits before consuming a response', async () => {
    await expect(readExternalResponseText(new Response('body'), 0)).rejects.toBeInstanceOf(RangeError);
  });

  describe('Response-like objects without a stream body', () => {
    const double = (text: string) => ({
      headers: new Headers(),
      text: async () => text,
      json: async () => JSON.parse(text) as unknown,
    }) as unknown as Response;

    it('reads them through text()/json() and still enforces the limit', async () => {
      await expect(readExternalResponseJson(double('{"ok":true}'), 64)).resolves.toEqual({ ok: true });
      await expect(readExternalResponseText(double('hello'), 64)).resolves.toBe('hello');
      await expect(readExternalResponseTextPrefix(double('abcdefgh'), 4)).resolves.toBe('abcd');
      await expect(readExternalResponseText(double('x'.repeat(65)), 64)).rejects.toBeInstanceOf(
        ExternalResponseTooLargeError,
      );
      await expect(readExternalResponseJson(double(JSON.stringify({ big: 'x'.repeat(65) })), 64)).rejects.toBeInstanceOf(
        ExternalResponseTooLargeError,
      );
    });

    it('treats them as empty when readNonStreamingBody is disabled', async () => {
      const options = { readNonStreamingBody: false };
      await expect(readExternalResponseText(double('hello'), 64, options)).resolves.toBe('');
      await expect(readExternalResponseTextPrefix(double('hello'), 64, options)).resolves.toBe('');
      await expect(readExternalResponseJson(double('{"ok":true}'), 64, options)).rejects.toBeInstanceOf(SyntaxError);
    });

    it('does not affect native responses, which always stream', async () => {
      await expect(readExternalResponseText(new Response('native'), 64, { readNonStreamingBody: false })).resolves.toBe(
        'native',
      );
    });
  });
});
