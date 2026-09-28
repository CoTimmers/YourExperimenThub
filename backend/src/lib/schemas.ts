import { z } from 'zod';

// Request schemas shared by several route modules.

export const IdParam = z.object({ id: z.string().min(1).max(100) });

export const HandleParamsSchema = z.object({
  handle: z.string().trim().toLowerCase().min(1).max(64),
});

// Pagination query (API-CONTRACT.md): `limit` is clamped by clampLimit, the
// cursor is opaque and bounded.
export const ListQuerySchema = z.object({
  limit: z.coerce.number().optional(),
  cursor: z.string().max(512).optional(),
});
