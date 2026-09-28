import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { config } from '../../config.js';
import { lockRowForUpdate, prisma } from '../../lib/prisma.js';
import { mapWithConcurrency } from './shared.js';

export const INVITATION_STATUSES = ['queued', 'not_configured', 'sent', 'failed', 'accepted', 'expired'] as const;
export type InvitationStatus = typeof INVITATION_STATUSES[number];

export interface InvitationDelivery {
  email: string;
  status: InvitationStatus;
  inviteUrl?: string;
  error?: string;
}

export interface InvitationSummary {
  email: string;
  status: InvitationStatus;
  error: string;
  sentAt: string | null;
  acceptedAt: string | null;
  expiresAt: string | null;
}

type InvitationRow = Prisma.ResearchExperimentInvitationGetPayload<{}>;

const DELIVERY_CONCURRENCY = 4;
const DELIVERY_TIMEOUT_MS = 20_000;
/**
 * A `queued` delivery older than this never reported back (process died) and
 * counts as failed. It must exceed the longest legitimate batch: 250 emails /
 * 4 lanes × 20 s timeout ≈ 21 min.
 */
const QUEUED_DELIVERY_STALE_MS = 45 * 60 * 1000;
const INTERRUPTED_DELIVERY_ERROR = 'Delivery did not complete; re-send the pending invitations.';

// Deliveries started by this process; drained on shutdown so no invitation is
// left `queued` forever when the process stops mid-batch.
const inFlightDeliveries = new Map<string, Promise<void>>();

export function invitationTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function participantId(experimentId: string, email: string): string {
  return `invite-${createHash('sha256').update(`${experimentId}:${email}`).digest('hex').slice(0, 20)}`;
}

function invitationTtlMs(): number {
  return config.INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;
}

/** Legacy rows without an explicit expiry expire one TTL after creation. */
export function invitationExpiresAt(row: Pick<InvitationRow, 'expiresAt' | 'createdAt'>): Date {
  return row.expiresAt ?? new Date(row.createdAt.getTime() + invitationTtlMs());
}

export function isInvitationExpired(row: Pick<InvitationRow, 'expiresAt' | 'createdAt'>, now = new Date()): boolean {
  return invitationExpiresAt(row).getTime() <= now.getTime();
}

function deliveryState(row: InvitationRow, now: Date): { status: Exclude<InvitationStatus, 'accepted' | 'expired'>; error: string } {
  switch (row.deliveryStatus) {
    case 'queued': {
      const issuedAt = row.issuedAt ?? row.createdAt;
      if (now.getTime() - issuedAt.getTime() > QUEUED_DELIVERY_STALE_MS) {
        return { status: 'failed', error: INTERRUPTED_DELIVERY_ERROR };
      }
      return { status: 'queued', error: '' };
    }
    case 'sent':
      return { status: 'sent', error: '' };
    case 'failed':
      return { status: 'failed', error: row.deliveryError };
    case 'not_configured':
      return { status: 'not_configured', error: '' };
    default:
      // Rows written before delivery tracking existed.
      return row.sentAt ? { status: 'sent', error: '' } : { status: 'not_configured', error: '' };
  }
}

export function invitationStatus(row: InvitationRow, now = new Date()): { status: InvitationStatus; error: string } {
  if (row.acceptedAt) return { status: 'accepted', error: '' };
  if (isInvitationExpired(row, now)) return { status: 'expired', error: '' };
  return deliveryState(row, now);
}

export function toInvitationSummary(row: InvitationRow, now = new Date()): InvitationSummary {
  const { status, error } = invitationStatus(row, now);
  return {
    email: row.email,
    status,
    error,
    sentAt: row.sentAt?.toISOString() ?? null,
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    expiresAt: invitationExpiresAt(row).toISOString(),
  };
}

export function invitationDeliveryConfigured(): boolean {
  return Boolean(config.RESEND_API_KEY);
}

/** Token travels in the URL fragment so it never reaches server or proxy logs. */
export function invitationUrl(token: string): string {
  const url = new URL('/participant/invite', config.PUBLIC_APP_URL);
  url.hash = token;
  return url.toString();
}

export function parseParticipantEmails(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return Array.from(new Set(
    parsed
      .filter((email): email is string => typeof email === 'string')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  ));
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

async function sendWithResend(input: {
  to: string;
  studyName: string;
  researcherName: string;
  inviteUrl: string;
}): Promise<void> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: config.EMAIL_FROM,
      to: [input.to],
      subject: `Invitation to participate in ${input.studyName}`,
      text: `${input.researcherName} invited you to participate in "${input.studyName}". Open this unique link to identify yourself and start the study: ${input.inviteUrl}`,
      html: `<p>${escapeHtml(input.researcherName)} invited you to participate in <strong>${escapeHtml(input.studyName)}</strong>.</p><p><a href="${escapeHtml(input.inviteUrl)}">Open your unique participant link</a></p><p>This link is assigned to ${escapeHtml(input.to)}. Sign in with that email address to start the study.</p>`,
    }),
    signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Email provider returned ${response.status}: ${detail}`);
  }
}

interface DeliveryJob {
  invitationId: string;
  tokenHash: string;
  email: string;
  inviteUrl: string;
}

async function recordDelivery(
  job: DeliveryJob,
  data: Prisma.ResearchExperimentInvitationUpdateManyMutationInput,
): Promise<void> {
  // Conditional on the token so a re-issue racing this delivery is never
  // overwritten by the outcome of the superseded email.
  await prisma.researchExperimentInvitation.updateMany({
    where: { id: job.invitationId, tokenHash: job.tokenHash, deliveryStatus: 'queued' },
    data,
  });
}

async function deliverInvitations(
  jobs: DeliveryJob[],
  study: { studyName: string; researcherName: string },
  logger: FastifyBaseLogger | undefined,
): Promise<void> {
  await mapWithConcurrency(jobs, DELIVERY_CONCURRENCY, async (job) => {
    try {
      await sendWithResend({
        to: job.email,
        studyName: study.studyName,
        researcherName: study.researcherName,
        inviteUrl: job.inviteUrl,
      });
      await recordDelivery(job, { deliveryStatus: 'sent', deliveryError: '', sentAt: new Date() });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Email delivery failed';
      logger?.warn({ err: error, invitationId: job.invitationId }, 'invitation delivery failed');
      await recordDelivery(job, { deliveryStatus: 'failed', deliveryError: message.slice(0, 2_000) });
    }
  });
}

function shouldReissue(row: InvitationRow, resendPending: boolean, now: Date): boolean {
  if (row.acceptedAt) return false;
  if (resendPending) return true;
  const { status } = invitationStatus(row, now);
  return status === 'failed' || status === 'not_configured' || status === 'expired';
}

/**
 * Issues invitations for the experiment's current email list and returns
 * immediately; configured deliveries run in the background with bounded
 * concurrency and record their outcome per invitation.
 *
 * Accepted invitations are never modified. Unaccepted ones are re-issued
 * (token rotated, expiry extended) only when `resendPending` is set or their
 * last delivery failed, was never configured, or the link expired.
 */
export async function issueInvitations(
  experimentId: string,
  options: { resendPending?: boolean; logger?: FastifyBaseLogger } = {},
): Promise<{ deliveryConfigured: boolean; invitations: InvitationDelivery[] }> {
  const experiment = await prisma.researchExperiment.findUnique({
    where: { id: experimentId },
    include: { owner: { select: { displayName: true } } },
  });
  if (!experiment) throw new Error('Experiment not found');
  if (experiment.participantMode !== 'emailInvites') {
    throw new Error('This experiment is not configured for email invitations');
  }

  const emails = parseParticipantEmails(experiment.participantEmails);
  const deliveryConfigured = invitationDeliveryConfigured();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + invitationTtlMs());
  const resendPending = options.resendPending ?? false;

  const issued = await prisma.$transaction(async (tx) => {
    // Issuances for one experiment serialize on its row, so a concurrent
    // second request (double click) reads the rows this one wrote and does not
    // re-issue — and thereby invalidate — links that were just sent.
    await lockRowForUpdate(tx, 'ResearchExperiment', experimentId);
    await tx.researchExperimentInvitation.deleteMany({
      where: { experimentId, email: { notIn: emails } },
    });
    const existingRows = await tx.researchExperimentInvitation.findMany({ where: { experimentId } });
    const existingByEmail = new Map(existingRows.map((row) => [row.email, row]));
    const invitations: InvitationDelivery[] = [];
    const jobs: DeliveryJob[] = [];

    for (const email of emails) {
      const existing = existingByEmail.get(email);
      if (existing && !shouldReissue(existing, resendPending, now)) {
        const { status, error } = invitationStatus(existing, now);
        invitations.push({ email, status, ...(error ? { error } : {}) });
        continue;
      }
      const token = randomBytes(32).toString('base64url');
      const tokenHash = invitationTokenHash(token);
      const status: InvitationStatus = deliveryConfigured ? 'queued' : 'not_configured';
      const row = await tx.researchExperimentInvitation.upsert({
        where: { experimentId_email: { experimentId, email } },
        create: {
          id: `invite-${randomUUID()}`,
          experimentId,
          email,
          participantId: participantId(experimentId, email),
          tokenHash,
          issuedAt: now,
          expiresAt,
          deliveryStatus: status,
          deliveryError: '',
        },
        update: {
          tokenHash,
          issuedAt: now,
          expiresAt,
          deliveryStatus: status,
          deliveryError: '',
          sentAt: null,
        },
        select: { id: true },
      });
      const inviteUrl = invitationUrl(token);
      invitations.push({ email, status, inviteUrl });
      if (deliveryConfigured) jobs.push({ invitationId: row.id, tokenHash, email, inviteUrl });
    }
    return { invitations, jobs };
  }, { timeout: 30_000, maxWait: 10_000 });

  if (issued.jobs.length > 0) {
    const batchId = randomUUID();
    const delivery = deliverInvitations(
      issued.jobs,
      { studyName: experiment.name, researcherName: experiment.owner.displayName },
      options.logger,
    ).catch((err) => {
      options.logger?.warn({ err, experimentId }, 'invitation delivery batch failed');
    }).finally(() => {
      inFlightDeliveries.delete(batchId);
    });
    inFlightDeliveries.set(batchId, delivery);
  }

  return { deliveryConfigured, invitations: issued.invitations };
}

export async function listInvitations(experimentId: string): Promise<InvitationSummary[]> {
  const rows = await prisma.researchExperimentInvitation.findMany({
    where: { experimentId },
    orderBy: [{ email: 'asc' }],
  });
  const now = new Date();
  return rows.map((row) => toInvitationSummary(row, now));
}

/** Resolves once every delivery batch started by this process has reported back. */
export async function waitForInvitationDeliveries(): Promise<void> {
  await Promise.allSettled(Array.from(inFlightDeliveries.values()));
}

/** Test hook: exposes the in-flight delivery count. */
export function pendingInvitationDeliveryBatches(): number {
  return inFlightDeliveries.size;
}
