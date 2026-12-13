import type { FastifyError, FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors.js';
import { isProd } from '../config.js';

export default fp(async function errorPlugin(app: FastifyInstance) {
  // Fastify 5 types the error as `unknown` by default; everything reaching
  // this handler is an Error (Fastify wraps non-Error throws), so pin the
  // generic to FastifyError for `statusCode`/`message` access.
  app.setErrorHandler<FastifyError>((err, req, reply) => {
    if (err instanceof AppError) {
      if (Object.keys(err.headers).length > 0) reply.headers(err.headers);
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      const where = first?.path.join('.') ?? '';
      return reply.status(400).send({
        error: { code: 'VALIDATION', message: `${where ? where + ': ' : ''}${first?.message ?? 'Invalid input'}` },
      });
    }
    // Fastify-generated errors that carry a meaningful status (rate limit 429,
    // multipart 413/406, bad JSON 400) keep their status with our envelope.
    const status = typeof err.statusCode === 'number' && err.statusCode >= 400 ? err.statusCode : 500;
    if (status >= 500) {
      req.log.error({ err }, 'unhandled error');
      return reply.status(500).send({
        error: { code: 'INTERNAL', message: isProd ? 'Internal server error' : err.message },
      });
    }
    const code =
      status === 429 ? 'RATE_LIMITED' :
      status === 413 ? 'PAYLOAD_TOO_LARGE' :
      'BAD_REQUEST';
    return reply.status(status).send({ error: { code, message: err.message } });
  });

  app.setNotFoundHandler((_req, reply) => {
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });
});
