import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { config } from '../../config.js';
import { prisma } from '../../lib/prisma.js';

export interface InvitationDelivery {
  email: string;
  inviteUrl: string;
  status: 'sent' | 'not_configured' | 'failed';
  error?: string;
}

export function invitationTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function participantId(experimentId: string, email: string): string {
  return `invite-${createHash('sha256').update(`${experimentId}:${email}`).digest('hex').slice(0, 20)}`;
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
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Email provider returned ${response.status}: ${detail}`);
  }
}

export async function createAndSendInvitations(
  experimentId: string,
): Promise<{ deliveryConfigured: boolean; invitations: InvitationDelivery[] }> {
  const experiment = await prisma.researchExperiment.findUnique({
    where: { id: experimentId },
    include: { owner: { select: { displayName: true } } },
  });
  if (!experiment) throw new Error('Experiment not found');
  if (experiment.participantMode !== 'emailInvites') {
    throw new Error('This experiment is not configured for email invitations');
  }

  const parsed = JSON.parse(experiment.participantEmails) as unknown;
  const emails = Array.isArray(parsed)
    ? Array.from(new Set(parsed.filter((email): email is string => typeof email === 'string').map((email) => email.trim().toLowerCase()).filter(Boolean)))
    : [];
  // Never accept an origin from the requesting researcher: invitation emails
  // come from the platform's trusted sender and must only link to its configured
  // public application origin.
  const baseUrl = new URL(config.PUBLIC_APP_URL);
  const deliveryConfigured = Boolean(config.RESEND_API_KEY);
  const invitations: InvitationDelivery[] = [];

  await prisma.researchExperimentInvitation.deleteMany({
    where: { experimentId, email: { notIn: emails } },
  });

  for (const email of emails) {
    const token = randomBytes(32).toString('base64url');
    const inviteUrl = new URL(`/participant/invite/${token}`, baseUrl).toString();
    await prisma.researchExperimentInvitation.upsert({
      where: { experimentId_email: { experimentId, email } },
      create: {
        id: `invite-${randomUUID()}`,
        experimentId,
        email,
        participantId: participantId(experimentId, email),
        tokenHash: invitationTokenHash(token),
      },
      update: {
        tokenHash: invitationTokenHash(token),
        sentAt: null,
        acceptedAt: null,
        acceptedByUserId: null,
      },
    });

    if (!deliveryConfigured) {
      invitations.push({ email, inviteUrl, status: 'not_configured' });
      continue;
    }
    try {
      await sendWithResend({
        to: email,
        studyName: experiment.name,
        researcherName: experiment.owner.displayName,
        inviteUrl,
      });
      await prisma.researchExperimentInvitation.update({
        where: { experimentId_email: { experimentId, email } },
        data: { sentAt: new Date() },
      });
      invitations.push({ email, inviteUrl, status: 'sent' });
    } catch (error) {
      invitations.push({
        email,
        inviteUrl,
        status: 'failed',
        error: error instanceof Error ? error.message : 'Email delivery failed',
      });
    }
  }

  return { deliveryConfigured, invitations };
}
