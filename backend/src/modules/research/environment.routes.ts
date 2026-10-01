import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { requireConfirmedEmail, requireResearcher } from '../../lib/authz.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { assertComputeBudget } from './compute-usage.js';
import { normalizeRequirements, requirementsHash, validateRequirements } from './environment-requirements.js';
import {
  ENVIRONMENT_IN_USE_CODE,
  ENVIRONMENT_QUOTA_EXCEEDED_CODE,
  buildStartData,
  environmentInUseCount,
  environmentLimits,
  executorRouteError,
  listExecutorBasesCached,
  ownerEnvironmentUsage,
  refreshEnvironment,
  refreshEnvironments,
  releaseEnvironmentImage,
  requestEnvironmentBuild,
  assertExecutorRuntimeAcceptable,
  requirePythonProjects,
  toEnvironmentPayload,
} from './environments.js';
import { rateLimited } from './helpers.js';
import { CreateEnvironmentSchema, IdParam } from './schemas.js';

// Researcher environments (contract P5): bases, list/usage, create (build),
// status, rebuild and delete. Listing, reading and deleting work without the
// executor (rows are local); anything that needs a build answers
// 400 VALIDATION while Python projects are disabled.

export const environmentBuildLimit = rateLimited(20, '1 hour');
export const environmentDeleteLimit = rateLimited(30, '1 minute');

function formatMb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export default async function environmentRoutes(app: FastifyInstance) {
  app.get('/research/environment-bases', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    requirePythonProjects();
    try {
      return { items: await listExecutorBasesCached() };
    } catch (error) {
      throw executorRouteError(error, 'Listing environment bases');
    }
  });

  app.get('/research/environments', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const rows = await prisma.researchEnvironment.findMany({
      where: { ownerId: req.user!.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const refreshed = await refreshEnvironments(rows, app.log);
    return {
      items: refreshed.map(toEnvironmentPayload),
      usage: await ownerEnvironmentUsage(req.user!.id),
    };
  });

  app.post(
    '/research/environments',
    { ...environmentBuildLimit, preHandler: [app.authenticate], bodyLimit: 64 * 1024 },
    async (req, reply) => {
      requireResearcher(req);
      requireConfirmedEmail(req);
      requirePythonProjects();
      await assertExecutorRuntimeAcceptable();
      const ownerId = req.user!.id;
      const body = CreateEnvironmentSchema.parse(req.body);
      const validation = validateRequirements(body.requirements);
      if (validation.errors.length > 0) throw badRequest(validation.errors.join('\n'));
      if (validation.requirements.length === 0) {
        throw badRequest('List at least one pinned package (name==version); the base image is available without an environment.');
      }

      let bases;
      try {
        bases = await listExecutorBasesCached();
      } catch (error) {
        throw executorRouteError(error, 'The environment build');
      }
      if (!bases.some((base) => base.id === body.baseId)) {
        throw badRequest(`Unknown environment base "${body.baseId}". Available: ${bases.map((base) => base.id).join(', ') || 'none'}`);
      }

      const limits = environmentLimits();
      await assertComputeBudget(ownerId);
      const normalized = normalizeRequirements(validation.requirements);

      // The quota check and a reservation row are serialized per researcher
      // (transaction-scoped advisory lock), so concurrent creations cannot
      // exceed the environment count or byte quota.
      const reservationId = `env-${randomUUID()}`;
      const usage = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`research-environments:${ownerId}`}))`;
        const current = await ownerEnvironmentUsage(ownerId, tx);
        if (current.environments >= limits.maxEnvironments) {
          throw new AppError(
            409,
            ENVIRONMENT_QUOTA_EXCEEDED_CODE,
            `You already have ${current.environments} environment${current.environments === 1 ? '' : 's'} (limit ${limits.maxEnvironments}). Delete one before creating another.`,
          );
        }
        if (current.totalBytes >= limits.maxTotalBytes) {
          throw new AppError(
            409,
            ENVIRONMENT_QUOTA_EXCEEDED_CODE,
            `Your environments use ${formatMb(current.totalBytes)} of the ${formatMb(limits.maxTotalBytes)} allowed. Delete one before creating another.`,
          );
        }
        await tx.researchEnvironment.create({
          data: {
            id: reservationId,
            ownerId,
            name: body.name,
            baseId: body.baseId,
            requirements: body.requirements,
            requirementsHash: requirementsHash(body.baseId, normalized),
            status: 'building',
            refreshedAt: new Date(),
          },
        });
        return current;
      }, { maxWait: 5_000, timeout: 15_000 });

      let result;
      try {
        result = await requestEnvironmentBuild({ ownerId, baseId: body.baseId, normalizedRequirements: normalized, logger: app.log });
      } catch (error) {
        await prisma.researchEnvironment.deleteMany({ where: { id: reservationId } });
        throw executorRouteError(error, 'The environment build');
      }
      if (result.status === 'ready' && usage.totalBytes + (result.sizeBytes ?? 0) > limits.maxTotalBytes) {
        // The content-addressed image already existed, so its size is known
        // up front; refuse instead of storing an environment over quota.
        await prisma.researchEnvironment.deleteMany({ where: { id: reservationId } });
        await releaseEnvironmentImage(result.imageTag, app.log);
        throw new AppError(
          409,
          ENVIRONMENT_QUOTA_EXCEEDED_CODE,
          `This environment is ${formatMb(result.sizeBytes ?? 0)}; together with your other environments (${formatMb(usage.totalBytes)}) `
          + `it exceeds the ${formatMb(limits.maxTotalBytes)} allowed. Delete another environment or pin fewer packages.`,
        );
      }

      const started = await prisma.researchEnvironment.updateMany({
        where: { id: reservationId, status: 'building', buildId: '' },
        data: buildStartData(result),
      });
      if (started.count !== 1) {
        // Deleted (or expired) while the executor call was in flight.
        await releaseEnvironmentImage(result.imageTag, app.log);
        throw conflict('The environment was removed while its build was starting; create it again.');
      }
      const row = await prisma.researchEnvironment.findUniqueOrThrow({ where: { id: reservationId } });
      return reply.status(202).send({ environment: toEnvironmentPayload(row), warnings: validation.warnings });
    },
  );

  app.get('/research/environments/:id', { preHandler: [app.authenticate] }, async (req) => {
    requireResearcher(req);
    const { id } = IdParam.parse(req.params);
    const row = await prisma.researchEnvironment.findFirst({ where: { id, ownerId: req.user!.id } });
    if (!row) throw notFound('Environment not found');
    const refreshed = await refreshEnvironment(row, { logger: app.log });
    return { environment: toEnvironmentPayload(refreshed), log: refreshed.log };
  });

  app.post(
    '/research/environments/:id/rebuild',
    { ...environmentBuildLimit, preHandler: [app.authenticate] },
    async (req, reply) => {
      requireResearcher(req);
      requireConfirmedEmail(req);
      requirePythonProjects();
      await assertExecutorRuntimeAcceptable();
      const ownerId = req.user!.id;
      const { id } = IdParam.parse(req.params);
      const existing = await prisma.researchEnvironment.findFirst({ where: { id, ownerId } });
      if (!existing) throw notFound('Environment not found');
      const row = await refreshEnvironment(existing, { logger: app.log, force: true });
      if (row.status !== 'failed') {
        throw conflict(row.status === 'building'
          ? 'This environment is still building; wait for it to finish.'
          : 'This environment is ready; only failed builds can be rebuilt.');
      }
      const validation = validateRequirements(row.requirements);
      if (validation.errors.length > 0) {
        throw badRequest(`The saved requirements no longer pass validation. Create a new environment.\n${validation.errors.join('\n')}`);
      }
      await assertComputeBudget(ownerId);

      const normalized = normalizeRequirements(validation.requirements);
      let result;
      try {
        result = await requestEnvironmentBuild({ ownerId, baseId: row.baseId, normalizedRequirements: normalized, logger: app.log });
      } catch (error) {
        throw executorRouteError(error, 'The environment rebuild');
      }
      if (result.status === 'ready') {
        // An existing image (identical requirements elsewhere) is ready at
        // once: apply the byte quota that a finished build would face.
        const limits = environmentLimits();
        const usage = await ownerEnvironmentUsage(ownerId);
        const others = usage.totalBytes - Number(row.sizeBytes);
        if (others + (result.sizeBytes ?? 0) > limits.maxTotalBytes) {
          await releaseEnvironmentImage(result.imageTag, app.log);
          throw new AppError(
            409,
            ENVIRONMENT_QUOTA_EXCEEDED_CODE,
            `This environment is ${formatMb(result.sizeBytes ?? 0)}; together with your other environments (${formatMb(others)}) `
            + `it exceeds the ${formatMb(limits.maxTotalBytes)} allowed. Delete another environment or pin fewer packages.`,
          );
        }
      }
      const claimed = await prisma.researchEnvironment.updateMany({
        where: { id, ownerId, status: 'failed' },
        data: { ...buildStartData(result), requirementsHash: requirementsHash(row.baseId, normalized) },
      });
      if (claimed.count !== 1) throw conflict('This environment changed; refresh and try again.');
      const updated = await prisma.researchEnvironment.findUniqueOrThrow({ where: { id } });
      return reply.status(202).send({ environment: toEnvironmentPayload(updated), warnings: validation.warnings });
    },
  );

  app.delete(
    '/research/environments/:id',
    { ...environmentDeleteLimit, preHandler: [app.authenticate] },
    async (req, reply) => {
      requireResearcher(req);
      const { id } = IdParam.parse(req.params);
      const row = await prisma.researchEnvironment.findFirst({ where: { id, ownerId: req.user!.id } });
      if (!row) throw notFound('Environment not found');
      // Contract C18: an environment referenced by any experiment — archived
      // ones included — is never deleted (a silent rewrite to the base image
      // would change what an un-archived study runs). The environment row is
      // locked so a concurrent save cannot start referencing it meanwhile
      // (saves lock it too, see sync.routes.ts).
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM "ResearchEnvironment" WHERE "id" = ${id} FOR UPDATE`;
        const inUse = await environmentInUseCount(id, tx);
        if (inUse > 0) {
          throw new AppError(
            409,
            ENVIRONMENT_IN_USE_CODE,
            `This environment is used by ${inUse} experiment${inUse === 1 ? '' : 's'} (archived ones included). `
            + 'Switch those experiments to another environment or delete them first.',
          );
        }
        const removed = await tx.researchEnvironment.deleteMany({ where: { id, ownerId: req.user!.id } });
        if (removed.count === 0) throw notFound('Environment not found');
      }, { maxWait: 5_000, timeout: 15_000 });
      // Shared by identical requirements: deleted from the executor only when
      // no other row references the image.
      await releaseEnvironmentImage(row.imageTag, app.log);
      return reply.status(204).send();
    },
  );
}
