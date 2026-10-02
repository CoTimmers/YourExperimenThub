import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// Every interactive transaction states how long it may wait for a pooled
// connection and hold it (`{ maxWait, timeout }`, REVIEW-1 nit), instead of
// Prisma's defaults: a slow statement must not pin a connection indefinitely
// and a saturated pool must fail fast. Batch transactions
// (`$transaction([...])`) hold no connection across application code.

const SRC = join(import.meta.dirname, '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

/** The argument text of every `$transaction(` call (bracket-matched). */
function transactionCalls(source: string): Array<{ line: number; args: string }> {
  const calls: Array<{ line: number; args: string }> = [];
  const pattern = /\$transaction\(/g;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    let depth = 1;
    let index = match.index + match[0].length;
    while (depth > 0 && index < source.length) {
      const char = source[index]!;
      if (char === '(' || char === '[' || char === '{') depth += 1;
      else if (char === ')' || char === ']' || char === '}') depth -= 1;
      index += 1;
    }
    calls.push({ line: source.slice(0, match.index).split('\n').length, args: source.slice(match.index + match[0].length, index - 1) });
  }
  return calls;
}

/** The top-level arguments of a call's argument text. */
function topLevelArguments(args: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < args.length; index += 1) {
    const char = args[index]!;
    if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(args.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(args.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

describe('transaction bounds', () => {
  it('passes explicit maxWait/timeout options to every interactive transaction', () => {
    const unbounded: string[] = [];
    let interactive = 0;
    for (const file of sourceFiles(SRC)) {
      for (const call of transactionCalls(readFileSync(file, 'utf8'))) {
        const [callback, options] = topLevelArguments(call.args);
        if (!callback || callback.startsWith('[')) continue; // batch transaction
        interactive += 1;
        if (!options) unbounded.push(`${relative(SRC, file)}:${call.line}`);
      }
    }
    expect(interactive).toBeGreaterThan(10);
    expect(unbounded).toEqual([]);
  });
});
