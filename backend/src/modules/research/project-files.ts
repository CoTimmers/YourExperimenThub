import { createHash } from 'node:crypto';
import { z } from 'zod';

// Researcher Python projects (contract P1): a bounded set of text files keyed
// by relative path, executed by the sandbox executor. The limits below are the
// ones the frontend contract mirrors (`PROJECT_LIMITS`, `PROJECT_FILE_PATH_PATTERN`).

export const CUSTOM_ALGORITHM_MODES = ['function', 'project'] as const;
export type CustomAlgorithmMode = typeof CUSTOM_ALGORITHM_MODES[number];

/** The shared read-only base image every environment extends (contract P3). */
export const DEFAULT_ENVIRONMENT_BASE_ID = 'scientific-cpu-1';

/** Entry module and class every project must define. */
export const PROJECT_ENTRY_FILE = 'recommender.py';
export const PROJECT_ENTRY_CLASS = 'Recommender';

export const PROJECT_LIMITS = {
  filesMax: 20,
  fileMaxChars: 200_000,
  totalMaxChars: 500_000,
  /** Directories + file name in one path (`a/b/c/file.py`). */
  pathSegmentsMax: 4,
  /** Characters in one path. */
  pathMaxLength: 200,
  /** Captured print()/stderr output shown during validation (executor bound). */
  outputMaxBytes: 16_384,
} as const;

/** Relative paths only: no `..`, no absolute paths, at most three directories, text extensions. */
export const PROJECT_FILE_PATH_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]*(\/[A-Za-z0-9_][A-Za-z0-9_-]*){0,3}\.(py|json|txt|csv|md)$/;
export const MAX_PROJECT_FILE_PATH_LENGTH = PROJECT_LIMITS.pathMaxLength;

/** Executor validation stages (contract P4). */
export const PROJECT_VALIDATION_STAGES = ['load', 'init', 'fit', 'rank', 'output'] as const;
export type ProjectValidationStage = typeof PROJECT_VALIDATION_STAGES[number];

export const ProjectFilesSchema = z
  .record(
    z.string().max(MAX_PROJECT_FILE_PATH_LENGTH).regex(
      PROJECT_FILE_PATH_PATTERN,
      'Project file paths are relative (no "..", no leading "/"), use letters, digits, "_" or "-", at most three directories, and end in .py, .json, .txt, .csv or .md',
    ),
    z.string().max(PROJECT_LIMITS.fileMaxChars, `Each project file holds at most ${PROJECT_LIMITS.fileMaxChars.toLocaleString()} characters`),
  )
  .superRefine((files, ctx) => {
    const paths = Object.keys(files);
    if (paths.length > PROJECT_LIMITS.filesMax) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `A project holds at most ${PROJECT_LIMITS.filesMax} files (received ${paths.length})`,
      });
    }
    const total = paths.reduce((sum, path) => sum + files[path]!.length, 0);
    if (total > PROJECT_LIMITS.totalMaxChars) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Project files hold at most ${PROJECT_LIMITS.totalMaxChars.toLocaleString()} characters in total (received ${total.toLocaleString()})`,
      });
    }
  });

export type ProjectFiles = z.infer<typeof ProjectFilesSchema>;

/** True when the project has a non-blank entry module (`recommender.py`). */
export function hasProjectEntry(files: Readonly<Record<string, string>>): boolean {
  const entry = files[PROJECT_ENTRY_FILE];
  return typeof entry === 'string' && entry.trim().length > 0;
}

/** Canonical JSON of the files (sorted paths) so identical projects hash identically. */
export function canonicalProjectJson(files: Readonly<Record<string, string>>): string {
  const sorted: Record<string, string> = {};
  for (const path of Object.keys(files).sort()) sorted[path] = files[path]!;
  return JSON.stringify(sorted);
}

/** `projectHash` sent to the executor (contract P4): sha256 of the canonical JSON of `files`. */
export function projectHash(files: Readonly<Record<string, string>>): string {
  return createHash('sha256').update(canonicalProjectJson(files)).digest('hex');
}

/**
 * Parses the stored `customProjectFiles` column. Anything but an object of
 * string values yields an empty project; the row is still readable.
 */
export function parseStoredProjectFiles(value: string): Record<string, string> {
  if (typeof value !== 'string' || !value.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const files: Record<string, string> = {};
  for (const [path, content] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof content === 'string' && PROJECT_FILE_PATH_PATTERN.test(path)) files[path] = content;
  }
  return files;
}
