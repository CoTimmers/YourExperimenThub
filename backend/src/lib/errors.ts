export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    /** Response headers sent with the error envelope (e.g. `retry-after`). */
    public headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (msg: string) => new AppError(400, 'VALIDATION', msg);
export const unauthorized = (msg = 'Authentication required') => new AppError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'Forbidden') => new AppError(403, 'FORBIDDEN', msg);
// Used both for genuinely missing resources and for private resources whose
// existence must not be revealed to non-owners.
export const notFound = (msg = 'Not found') => new AppError(404, 'NOT_FOUND', msg);
export const conflict = (msg: string) => new AppError(409, 'CONFLICT', msg);
/** `429 RATE_LIMITED` with a `retry-after` header (whole seconds, at least 1). */
export const rateLimited = (msg: string, retryAfterSeconds: number) =>
  new AppError(429, 'RATE_LIMITED', msg, { 'retry-after': String(Math.max(1, Math.ceil(retryAfterSeconds))) });
export const payloadTooLarge = (msg = 'File too large') => new AppError(413, 'PAYLOAD_TOO_LARGE', msg);
/** `507 STORAGE_FULL`: the platform's media store cannot take more bytes (not the caller's quota). */
export const storageFull = (msg = 'Media storage is full; uploads are temporarily disabled') =>
  new AppError(507, 'STORAGE_FULL', msg);
