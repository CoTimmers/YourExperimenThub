// Command-line entry of the deletion journal (modules/account/deletion-journal.ts),
// run inside the API image by scripts/restore.sh:
//
//   node dist/cli/deletion-journal.js replay [--since <ISO time>]   < journal
//     applies the journal read on stdin to this database: accounts a restored
//     backup brought back are locked out and deleted again, each with its
//     owner's choice. --since (the backup's time) only sorts the report into
//     deletions made after the backup and older ones.
//   node dist/cli/deletion-journal.js export
//     prints this database's journal (the format scripts/deletion-journal.sh
//     writes with SQL).
//
// The report goes to stdout, one line per replayed account and a summary;
// logs (the purge's audit lines) go to stderr. Exit status: 0 done, 1 error
// (invalid journal, database unreachable), 2 usage, 3 some purges did not
// finish (the accounts are locked out; the API's deletion supervisor finishes
// them after the start).

import Fastify from 'fastify';
import { loggerOptions } from '../lib/logging.js';
import { prisma } from '../lib/prisma.js';
import {
  DeletionJournalFormatError,
  formatDeletionJournal,
  parseDeletionJournal,
  readDeletionJournal,
  replayDeletionJournal,
} from '../modules/account/deletion-journal.js';

const USAGE = 'Usage: deletion-journal.js replay [--since <ISO time>] < journal | deletion-journal.js export';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'export' && rest.length === 0) {
    process.stdout.write(formatDeletionJournal(await readDeletionJournal()));
    return 0;
  }
  if (command !== 'replay') {
    console.error(USAGE);
    return 2;
  }
  let since: Date | null = null;
  if (rest.length > 0) {
    if (rest.length !== 2 || rest[0] !== '--since' || Number.isNaN(Date.parse(rest[1]!))) {
      console.error(USAGE);
      return 2;
    }
    since = new Date(rest[1]!);
  }
  let entries;
  try {
    entries = parseDeletionJournal(await readStdin());
  } catch (error) {
    if (error instanceof DeletionJournalFormatError) {
      console.error(`deletion journal: invalid input, nothing was changed (${error.message})`);
      return 1;
    }
    throw error;
  }
  // The purge's audit lines (no personal data) go to stderr, the report to stdout.
  const logger = Fastify({ logger: { ...loggerOptions(), stream: process.stderr } }).log;
  const report = await replayDeletionJournal(entries, { since, logger });
  for (const { entry, outcome, afterSince } of report.results) {
    if (outcome === 'absent') continue;
    console.log(`${outcome === 'deleted' ? 'deleted again' : 'locked out, purge pending'}: account ${entry.accountId} `
      + `(${entry.accountType}${entry.choice ? `, ${entry.choice}` : ''}, deletion requested ${entry.requestedAt.toISOString()}`
      + `${since && !afterSince ? ', before the backup was taken' : ''})`);
  }
  console.log(`deletion journal: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`
    + `${since ? ` (${report.afterSince} after ${since.toISOString()})` : ''}: `
    + `${report.deleted} account(s) deleted again, ${report.pending} pending, ${report.absent} already absent`);
  return report.pending > 0 ? 3 : 0;
}

main(process.argv.slice(2))
  .then(async (status) => {
    await prisma.$disconnect();
    process.exit(status);
  })
  .catch(async (error: unknown) => {
    console.error(`deletion journal: ${error instanceof Error ? error.message : String(error)}`);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
