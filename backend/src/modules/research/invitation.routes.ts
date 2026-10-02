import type { FastifyInstance } from 'fastify';
import { requireConfirmedEmail, requireResearcher } from '../../lib/authz.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { invitationDeliveryConfigured, issueInvitations, listInvitations } from './invitations.js';
import { IdParam, SendInvitationsSchema } from './schemas.js';
import { invitationSendLimit } from './helpers.js';

// Owner-side invitation issuing and status listing.

export default async function invitationRoutes(app: FastifyInstance) {
  app.post(
    '/research/experiments/:id/invitations/send',
    { ...invitationSendLimit, preHandler: [app.authenticate], bodyLimit: 128 * 1024 },
    async (req) => {
      requireResearcher(req);
      requireConfirmedEmail(req);
      const { id } = IdParam.parse(req.params);
      const body = SendInvitationsSchema.parse(req.body ?? {});
      const experiment = await prisma.researchExperiment.findFirst({
        where: { id, ownerId: req.user!.id },
        select: { id: true, participantMode: true },
      });
      if (!experiment) throw notFound('Experiment not found');
      if (experiment.participantMode !== 'emailInvites') {
        throw badRequest('This experiment is not configured for email invitations');
      }
      return issueInvitations(id, { resendPending: body.resendPending, logger: app.log });
    },
  );
  app.get(
    '/research/experiments/:id/invitations',
    { preHandler: [app.authenticate] },
    async (req) => {
      requireResearcher(req);
      const { id } = IdParam.parse(req.params);
      const experiment = await prisma.researchExperiment.findFirst({
        where: { id, ownerId: req.user!.id },
        select: { id: true },
      });
      if (!experiment) throw notFound('Experiment not found');
      return { deliveryConfigured: invitationDeliveryConfigured(), invitations: await listInvitations(id) };
    },
  );
}
