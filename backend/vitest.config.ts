import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // One schema-synced SQLite template per run; every test file gets its own
    // copy, so integration tests never share rows or need an external server.
    globalSetup: ['test/setup/global-db.ts'],
    setupFiles: ['test/setup/file-db.ts'],
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
