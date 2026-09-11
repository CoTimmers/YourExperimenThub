import type { FastifyRequest } from 'fastify';
import { forbidden } from './errors.js';

export function requireResearcher(req: FastifyRequest): void {
  if (req.user?.accountType !== 'researcher') {
    throw forbidden('A researcher account is required');
  }
}

export function requireParticipantOrOwner(
  req: FastifyRequest,
  ownerId: string,
): void {
  if (req.user?.id === ownerId) return;
  if (req.user?.accountType !== 'participant') {
    throw forbidden('A participant account is required');
  }
}
