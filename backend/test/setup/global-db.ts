import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    templateDatabasePath: string;
  }
}

export default function setup(project: TestProject) {
  const directory = mkdtempSync(join(tmpdir(), 'yeh-backend-test-'));
  const templatePath = join(directory, 'template.db');
  const backendRoot = resolve(import.meta.dirname, '../..');
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['prisma', 'db', 'push', '--skip-generate', '--accept-data-loss'],
    {
      cwd: backendRoot,
      env: { ...process.env, DATABASE_URL: `file:${templatePath}`, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
      stdio: 'pipe',
    },
  );
  project.provide('templateDatabasePath', templatePath);
  return () => rmSync(directory, { recursive: true, force: true });
}
