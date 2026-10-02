// Imported participant ids as credentials (manual assignment mode, contract
// C12): a participant claims an imported row by typing its id, so the first
// person to type an id owns that row. Ids must therefore be unguessable (a
// recruitment platform's random id such as a Prolific PID, or a UUID). A save
// warns (never refuses) when ids look guessable: short, or numbered in a
// dense sequence (P001, P002, …).

/** Ids shorter than this are reported as guessable. */
export const MIN_UNGUESSABLE_PARTICIPANT_ID_LENGTH = 8;
/** A numbered family is "sequential" when its numbers span at most this many times its size. */
const SEQUENCE_DENSITY = 10;
const MAX_EXAMPLES = 5;

export interface GuessableIdReport {
  /** Ids that look short or sequential. */
  count: number;
  total: number;
  examples: string[];
}

/** The ids that look guessable, or null when none does. */
export function guessableParticipantIds(ids: readonly string[]): GuessableIdReport | null {
  const guessable = new Set<string>();
  const families = new Map<string, Array<{ id: string; number: number }>>();
  for (const id of ids) {
    if (id.length < MIN_UNGUESSABLE_PARTICIPANT_ID_LENGTH) guessable.add(id);
    const match = /^(.*?)(\d{1,15})$/.exec(id);
    if (!match) continue;
    const prefix = match[1]!;
    const family = families.get(prefix) ?? [];
    family.push({ id, number: Number(match[2]) });
    families.set(prefix, family);
  }
  for (const family of families.values()) {
    if (family.length < 2) continue;
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const member of family) {
      min = Math.min(min, member.number);
      max = Math.max(max, member.number);
    }
    if (max - min + 1 <= family.length * SEQUENCE_DENSITY) {
      for (const member of family) guessable.add(member.id);
    }
  }
  if (guessable.size === 0) return null;
  const examples = ids.filter((id) => guessable.has(id)).slice(0, MAX_EXAMPLES);
  return { count: guessable.size, total: ids.length, examples };
}

export function guessableIdsMessage(report: GuessableIdReport): string {
  const examples = report.examples.map((id) => `"${id.slice(0, 40)}"`).join(', ');
  return `${report.count} of ${report.total} imported participant ids look short or sequential (e.g. ${examples}). `
    + 'With manual assignment a participant claims a row by typing its id, so anyone who guesses an id can take '
    + `that participant's place: use long random ids (at least ${MIN_UNGUESSABLE_PARTICIPANT_ID_LENGTH} characters, `
    + 'e.g. the recruitment platform\'s participant ids or UUIDs).';
}
