import { createHash } from 'node:crypto';
import { config } from '../../config.js';

// Requirement rules for researcher environments (contract P3). The API
// validates before asking the executor to build; the executor re-validates.
// Every message names the offending line so the dashboard can point at it.

export const ENVIRONMENT_LIMITS = {
  nameMinLength: 1,
  nameMaxLength: 80,
  requirementLinesMax: 40,
  requirementsMaxChars: 4_000,
} as const;

export const ENVIRONMENT_STATUSES = ['building', 'ready', 'failed'] as const;
export type EnvironmentStatus = typeof ENVIRONMENT_STATUSES[number];

/** Package names refused because they only ship GPU builds. */
export const GPU_PACKAGE_PREFIXES = ['nvidia-', 'cupy', 'tensorflow-gpu', 'jax-cuda'] as const;

/**
 * CPU wheels far larger than the default per-environment size cap. They are
 * accepted (the executor's size cap decides) but the failure explains why.
 */
export const LARGE_PACKAGE_NAMES = ['torch', 'torchvision', 'torchaudio', 'tensorflow', 'tensorflow-cpu'] as const;

// PEP 508 name + optional extras + exact version. Version segments follow
// PEP 440 loosely: digits, dots, letters, "+" local labels, "!" epochs, "-".
const REQUIREMENT_LINE = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(\[([A-Za-z0-9._-]+(?:\s*,\s*[A-Za-z0-9._-]+)*)\])?\s*==\s*([0-9][A-Za-z0-9.+!-]*)$/;
const OTHER_SPECIFIER = /(===|~=|!=|<=|>=|<|>)/;

export interface ParsedRequirement {
  /** 1-based line number in the researcher's text. */
  line: number;
  raw: string;
  /** PEP 503 normalized name (lower case, runs of `-_.` collapsed to `-`). */
  name: string;
  extras: string[];
  version: string;
}

export interface RequirementValidation {
  requirements: ParsedRequirement[];
  errors: string[];
  /** Advisory notes (large packages) that do not block the build. */
  warnings: string[];
}

export function normalizePackageName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

export function isGpuPackage(name: string, extras: readonly string[], version = ''): boolean {
  const normalized = normalizePackageName(name);
  if (GPU_PACKAGE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  if (/(^|-)(cuda|cu1[0-9]|gpu|tensorrt|pycuda)(-|\d|$)/.test(normalized)) return true;
  if ((normalized === 'jax' || normalized === 'jaxlib') && extras.some((extra) => /cuda|gpu/i.test(extra))) return true;
  // Local version labels such as 0.4.30+cuda12 or 2.4.0+cu121 select GPU builds.
  if (/\+.*(cuda|cu1[0-9]|rocm)/i.test(version)) return true;
  return false;
}

function lineError(line: number, raw: string, reason: string): string {
  return `Line ${line} ("${raw.length > 60 ? `${raw.slice(0, 57)}...` : raw}"): ${reason}`;
}

/**
 * Validates the researcher's requirements text. Comment-only lines (`# ...`)
 * are ignored; everything else must be `name==version` or `name[extra]==version`.
 */
export function validateRequirements(text: string): RequirementValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const requirements: ParsedRequirement[] = [];
  if (text.length > ENVIRONMENT_LIMITS.requirementsMaxChars) {
    errors.push(`Requirements hold at most ${ENVIRONMENT_LIMITS.requirementsMaxChars.toLocaleString()} characters (received ${text.length.toLocaleString()})`);
    return { requirements, errors, warnings };
  }
  const seen = new Map<string, number>();
  const lines = text.split(/\r?\n/);
  let nonEmpty = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const raw = lines[index]!.trim();
    if (!raw || raw.startsWith('#')) continue;
    nonEmpty += 1;
    if (nonEmpty > ENVIRONMENT_LIMITS.requirementLinesMax) {
      errors.push(`At most ${ENVIRONMENT_LIMITS.requirementLinesMax} requirement lines are allowed`);
      break;
    }
    if (raw.startsWith('-')) {
      errors.push(lineError(lineNumber, raw, 'pip options such as -e, -r or --index-url are not supported; list packages only'));
      continue;
    }
    if (/--hash/i.test(raw)) {
      errors.push(lineError(lineNumber, raw, 'hashes are not supported; the platform pins exact versions instead'));
      continue;
    }
    if (raw.includes(';')) {
      errors.push(lineError(lineNumber, raw, 'environment markers (";") are not supported'));
      continue;
    }
    if (/:\/\/|@|git\+/i.test(raw)) {
      errors.push(lineError(lineNumber, raw, 'URLs and VCS references are not supported; pin a PyPI release as name==version'));
      continue;
    }
    if (/^[./\\~]|[/\\]/.test(raw)) {
      errors.push(lineError(lineNumber, raw, 'local paths are not supported; pin a PyPI release as name==version'));
      continue;
    }
    if (raw.includes('#')) {
      errors.push(lineError(lineNumber, raw, 'inline comments are not supported; put comments on their own line'));
      continue;
    }
    const match = REQUIREMENT_LINE.exec(raw);
    if (!match) {
      if (!raw.includes('==') && OTHER_SPECIFIER.test(raw)) {
        errors.push(lineError(lineNumber, raw, 'pin exactly one version with == (for example numpy==2.1.1); ranges are not supported'));
      } else if (!raw.includes('==')) {
        errors.push(lineError(lineNumber, raw, 'a pinned version is required (name==version, for example numpy==2.1.1)'));
      } else if (/==\s*[0-9][^\s]*\*/.test(raw)) {
        errors.push(lineError(lineNumber, raw, 'wildcard versions (==1.*) are not supported; pin one exact release'));
      } else {
        errors.push(lineError(lineNumber, raw, 'expected name==version or name[extra]==version with a PEP 503 package name'));
      }
      continue;
    }
    const name = normalizePackageName(match[1]!);
    const extras = (match[3] ?? '').split(',').map((extra) => extra.trim()).filter(Boolean);
    const version = match[4]!;
    if (isGpuPackage(name, extras, version)) {
      errors.push(lineError(lineNumber, raw, `"${match[1]}" is a GPU package; this platform runs CPU-only sandboxes and refuses GPU wheels`));
      continue;
    }
    const previous = seen.get(name);
    if (previous !== undefined) {
      errors.push(lineError(lineNumber, raw, `"${match[1]}" is already listed on line ${previous}`));
      continue;
    }
    seen.set(name, lineNumber);
    if ((LARGE_PACKAGE_NAMES as readonly string[]).includes(name)) {
      warnings.push(
        `Line ${lineNumber}: "${match[1]}" ships very large wheels; the PyPI builds exceed the `
        + `${config.RESEARCH_MAX_ENVIRONMENT_MB} MB environment size cap (torch on PyPI bundles CUDA). `
        + 'The build will fail if the installed size exceeds the cap.',
      );
    }
    requirements.push({ line: lineNumber, raw, name, extras, version });
  }
  return { requirements, errors, warnings };
}

/** Canonical requirement lines (sorted by name) sent to the executor and hashed. */
export function normalizeRequirements(requirements: readonly ParsedRequirement[]): string {
  return [...requirements]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((requirement) => `${requirement.name}${requirement.extras.length ? `[${[...requirement.extras].map((extra) => extra.toLowerCase()).sort().join(',')}]` : ''}==${requirement.version}`)
    .join('\n');
}

/** Content hash shared by every environment with the same base and packages. */
export function requirementsHash(baseId: string, normalizedRequirements: string): string {
  return createHash('sha256').update(`${baseId}\n${normalizedRequirements}`).digest('hex');
}
