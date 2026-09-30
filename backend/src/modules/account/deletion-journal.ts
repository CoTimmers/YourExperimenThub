import type { FastifyBaseLogger } from 'fastify';
import type { AccountType, DeletionChoice } from '@prisma/client';
import { config } from '../../config.js';
import { prisma } from '../../lib/prisma.js';
import { SHORT_TRANSACTION } from '../../lib/transactions.js';
import { purgeAccount } from './deletion.js';

// The deletion journal (OPERATIONS.md "The deletion journal"). Every account
// deletion leaves one row in AccountDeletionJournal — the random account id,
// the account type, the participant's choice and the time, nothing about the
// person — written in the transaction that locks the account out. A backup
// taken before a deletion still holds the account, so a restore would bring
// it back: scripts/deletion-journal.sh keeps a copy of the journal OUTSIDE
// the database (a file next to the backups, optionally off-site), and
// scripts/restore.sh feeds it to `replayDeletionJournal` (through the
// command-line entry src/cli/deletion-journal.ts) before the restored stack
// starts, deleting those accounts again with the choice their owners made.
//
// The file format (`yeh-deletion-journal/1`), one entry per line, UTF-8:
//   # yeh-deletion-journal/1 …                       (comments: '#')
//   <requestedAt>\t<accountId>\t<accountType>\t<choice or ->
// requestedAt is ISO 8601 UTC with milliseconds (2026-09-30T12:00:00.000Z).
// scripts/backup-lib.sh writes the same format from SQL.

export const DELETION_JOURNAL_FORMAT = 'yeh-deletion-journal/1';

export interface DeletionJournalEntry {
  requestedAt: Date;
  accountId: string;
  accountType: AccountType;
  choice: DeletionChoice | null;
}

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
const ACCOUNT_TYPES: readonly AccountType[] = ['researcher', 'participant'];
const CHOICES: readonly DeletionChoice[] = ['withdraw', 'anonymize'];

/** One journal line (no trailing newline). */
export function formatDeletionJournalEntry(entry: DeletionJournalEntry): string {
  return [entry.requestedAt.toISOString(), entry.accountId, entry.accountType, entry.choice ?? '-'].join('\t');
}

/** A whole journal: the format header, then the entries by time. */
export function formatDeletionJournal(entries: readonly DeletionJournalEntry[]): string {
  const sorted = [...entries].sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.accountId.localeCompare(b.accountId));
  return [`# ${DELETION_JOURNAL_FORMAT}: requestedAt, accountId, accountType, choice (tab-separated)`, ...sorted.map(formatDeletionJournalEntry)]
    .map((line) => `${line}\n`)
    .join('');
}

export class DeletionJournalFormatError extends Error {}

/**
 * Parses a journal (possibly several concatenated: the local file and a copy
 * fetched from off-site). Strict: any malformed line is an error, since a
 * silently skipped line would be a deletion not applied. The same account
 * twice keeps its earliest entry.
 */
export function parseDeletionJournal(text: string): DeletionJournalEntry[] {
  const byAccount = new Map<string, DeletionJournalEntry>();
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const fields = line.split('\t');
    const [requestedAt = '', accountId = '', accountType = '', choice = ''] = fields;
    const fail = (reason: string) => {
      throw new DeletionJournalFormatError(`line ${index + 1}: ${reason}`);
    };
    if (fields.length !== 4) fail(`expected 4 tab-separated fields, got ${fields.length}`);
    if (!TIMESTAMP.test(requestedAt) || Number.isNaN(Date.parse(requestedAt))) fail('invalid time');
    if (!ACCOUNT_ID.test(accountId)) fail('invalid account id');
    if (!ACCOUNT_TYPES.includes(accountType as AccountType)) fail('invalid account type');
    if (choice !== '-' && !CHOICES.includes(choice as DeletionChoice)) fail('invalid choice');
    if ((accountType === 'participant') !== (choice !== '-')) fail('a participant entry has a choice, a researcher entry has none');
    const entry: DeletionJournalEntry = {
      requestedAt: new Date(requestedAt),
      accountId,
      accountType: accountType as AccountType,
      choice: choice === '-' ? null : (choice as DeletionChoice),
    };
    const known = byAccount.get(accountId);
    if (!known || entry.requestedAt < known.requestedAt) byAccount.set(accountId, entry);
  });
  return [...byAccount.values()].sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.accountId.localeCompare(b.accountId));
}

/** The journal as this database holds it. */
export async function readDeletionJournal(): Promise<DeletionJournalEntry[]> {
  const rows = await prisma.accountDeletionJournal.findMany({ orderBy: [{ requestedAt: 'asc' }, { accountId: 'asc' }] });
  return rows.map((row) => ({ requestedAt: row.requestedAt, accountId: row.accountId, accountType: row.accountType, choice: row.choice }));
}

/**
 * Rows the journal no longer needs: requested more than
 * PRIVACY_BACKUP_RETENTION_DAYS + 1 days ago — every backup that could still
 * hold the account has expired by then — and whose account is gone (a
 * deletion still in progress keeps its row).
 */
export async function pruneDeletionJournal(now = new Date(), retentionDays = config.PRIVACY_BACKUP_RETENTION_DAYS): Promise<number> {
  const cutoff = new Date(now.getTime() - (retentionDays + 1) * 86_400_000);
  return prisma.$executeRaw`
    DELETE FROM "AccountDeletionJournal" AS journal
    WHERE journal."requestedAt" < ${cutoff}
      AND NOT EXISTS (SELECT 1 FROM "User" WHERE "User"."id" = journal."accountId")`;
}

export type ReplayOutcome = 'deleted' | 'absent' | 'pending';

export interface ReplayResult {
  entry: DeletionJournalEntry;
  outcome: ReplayOutcome;
  /** The entry is newer than `since` (the restored backup's time). */
  afterSince: boolean;
}

export interface ReplayReport {
  results: ReplayResult[];
  deleted: number;
  absent: number;
  pending: number;
  afterSince: number;
}

/**
 * Applies journal entries to this database: every account that still exists
 * (a restored backup brought it back) is flagged again — locked out at once,
 * with its owner's choice and original request time — and purged like a
 * self-service deletion; the journal row is (re)recorded. Idempotent: an
 * account already gone is `absent`. An account whose purge did not finish is
 * `pending`: it stays locked out and the API's deletion supervisor finishes it
 * (it resumes flagged accounts at start and every 10 minutes).
 */
export async function replayDeletionJournal(
  entries: readonly DeletionJournalEntry[],
  options: { since?: Date | null; logger?: FastifyBaseLogger } = {},
): Promise<ReplayReport> {
  const results: ReplayResult[] = [];
  for (const entry of entries) {
    const afterSince = options.since ? entry.requestedAt > options.since : true;
    // The journal of this database gets the row back (the restored one lacks
    // it), so later copies and pruning see it; a researcher/participant
    // mismatch cannot happen for random ids and is refused by the CHECK.
    await prisma.accountDeletionJournal.createMany({
      data: [{ accountId: entry.accountId, accountType: entry.accountType, choice: entry.choice, requestedAt: entry.requestedAt }],
      skipDuplicates: true,
    });
    const flagged = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: entry.accountId }, select: { id: true, deletionRequestedAt: true } });
      if (!user) return false;
      if (!user.deletionRequestedAt) {
        await tx.user.update({
          where: { id: user.id },
          data: { deletionRequestedAt: entry.requestedAt, deletionChoice: entry.choice, authVersion: { increment: 1 } },
        });
        await tx.refreshToken.deleteMany({ where: { userId: user.id } });
      }
      return true;
    }, SHORT_TRANSACTION);
    if (!flagged) {
      results.push({ entry, outcome: 'absent', afterSince });
      continue;
    }
    try {
      await purgeAccount(entry.accountId, options.logger);
      results.push({ entry, outcome: 'deleted', afterSince });
    } catch (err) {
      options.logger?.warn({ err }, 'deletion journal: an account could not be purged yet; the deletion supervisor finishes it');
      results.push({ entry, outcome: 'pending', afterSince });
    }
  }
  return {
    results,
    deleted: results.filter((result) => result.outcome === 'deleted').length,
    absent: results.filter((result) => result.outcome === 'absent').length,
    pending: results.filter((result) => result.outcome === 'pending').length,
    afterSince: results.filter((result) => result.afterSince).length,
  };
}
