import { copyFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { inject } from 'vitest';

// Runs before each test file's imports: point Prisma at a private copy of the
// template database. Tests that mock ../src/lib/prisma.js are unaffected.
const templatePath = inject('templateDatabasePath');
const filePath = join(dirname(templatePath), `${randomUUID()}.db`);
copyFileSync(templatePath, filePath);
process.env.DATABASE_URL = `file:${filePath}`;
process.env.UPLOAD_DIR ??= join(dirname(templatePath), 'uploads');
