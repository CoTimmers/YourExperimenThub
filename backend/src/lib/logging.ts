/**
 * What a request log line records about the request (Fastify's `req`
 * serializer): the method and the path. No client address — nginx's access
 * log is the one place that records it, under the operator's retention — and
 * no query string, which can carry a private-media token (`?t=`) or search
 * terms. The request id is added by Fastify itself (`reqId`).
 */
export function requestLogFields(request: { method?: string; url?: string }): { method: string | undefined; url: string } {
  return { method: request.method, url: (request.url ?? '').split('?', 1)[0]! };
}
