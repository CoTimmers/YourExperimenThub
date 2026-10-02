import type { FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { AppError, forbidden } from './errors.js';
import { AUTH_ERROR_CODES } from '../modules/auth/schemas.js';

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

/**
 * Creating or publishing a study, sending invitations, uploading a video,
 * building a Python environment and importing a YouTube playlist need a
 * confirmed email address
 * (API-CONTRACT.md "Auth"): `403 EMAIL_NOT_VERIFIED` until the owner opened
 * the confirmation link, unless the operator turned the requirement off
 * (EMAIL_VERIFICATION_REQUIRED=false). Taking part in a study never needs one.
 */
export function requireConfirmedEmail(req: FastifyRequest): void {
  if (!config.EMAIL_VERIFICATION_REQUIRED || req.user?.emailVerified) return;
  throw new AppError(
    403,
    AUTH_ERROR_CODES.emailNotVerified,
    'Confirm your email address first: open the link we sent you, or send a new one from your account settings.',
  );
}
